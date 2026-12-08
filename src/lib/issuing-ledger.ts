import type Stripe from 'stripe';
import type { PoolClient } from 'pg';
import { query, transaction } from './db';
import { BankError, postJournal, validateCents } from './ledger';
import { stripe } from './integrations/stripe';

type Card = { id: string; account_id: string; status: string };
type Hold = { id: string; account_id: string; card_id: string; status: string; authorized_amount_cents: string; captured_amount_cents: string; remaining_hold_cents: string };
const idOf = (value: string | { id: string } | null | undefined) => typeof value === 'string' ? value : value?.id;
function amount(value: number) { const absolute = Math.abs(value); validateCents(absolute); return absolute; }
function authAmount(auth: Stripe.Issuing.Authorization) {
  // Stripe's real-time request has top-level amount=0 until a decision is made.
  return amount(auth.pending_request?.amount ?? auth.amount);
}
async function cardFor(client: PoolClient, stripeCardId: string) {
  return (await client.query<Card>('SELECT id,account_id,status FROM cards WHERE stripe_card_id=$1', [stripeCardId])).rows[0];
}
async function accountLock(client: PoolClient, accountId: string) {
  const result = await client.query<{ status: string }>('SELECT status FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
  if (!result.rows[0]) throw new BankError('Account not found', 404);
  return result.rows[0];
}

export async function decideAuthorization(auth: Stripe.Issuing.Authorization): Promise<boolean> {
  const stripeCardId = idOf(auth.card);
  if (!stripeCardId || auth.currency !== 'usd' || auth.livemode) return false;
  const requested = authAmount(auth);
  return transaction(async client => {
    const card = await cardFor(client, stripeCardId);
    if (!card) return false;
    const account = await accountLock(client, card.account_id);
    const previous = await client.query<Hold>('SELECT * FROM authorization_holds WHERE stripe_authorization_id=$1 FOR UPDATE', [auth.id]);
    if (previous.rows[0]) return previous.rows[0].status === 'ACTIVE' || previous.rows[0].status === 'CAPTURED';
    const balance = await client.query<{ available_balance_cents: string }>('SELECT available_balance_cents FROM account_balances WHERE account_id=$1', [card.account_id]);
    const approved = card.status === 'ACTIVE' && account.status === 'ACTIVE' && Number(balance.rows[0].available_balance_cents) >= requested;
    await client.query('INSERT INTO authorization_holds(account_id,card_id,stripe_authorization_id,authorized_amount_cents,remaining_hold_cents,merchant_name,status) VALUES($1,$2,$3,$4,$5,$6,$7)', [card.account_id, card.id, auth.id, requested, approved ? requested : 0, auth.merchant_data?.name ?? null, approved ? 'ACTIVE' : 'DECLINED']);
    return approved;
  });
}

export async function reconcileAuthorization(auth: Stripe.Issuing.Authorization, eventClient?: PoolClient) {
  const stripeCardId = idOf(auth.card);
  if (!stripeCardId || auth.currency !== 'usd') throw new BankError('Unsupported authorization', 422);
  const work = async (client: PoolClient) => {
    const card = await cardFor(client, stripeCardId);
    if (!card) throw new BankError('Unknown Stripe card', 422);
    await accountLock(client, card.account_id);
    const result = await client.query<Hold>('SELECT * FROM authorization_holds WHERE stripe_authorization_id=$1 FOR UPDATE', [auth.id]);
    let hold = result.rows[0];
    if (!hold && auth.approved && auth.status === 'pending') {
      const requested = authAmount(auth);
      const balance = await client.query<{ available_balance_cents: string }>('SELECT available_balance_cents FROM account_balances WHERE account_id=$1', [card.account_id]);
      if (Number(balance.rows[0].available_balance_cents) < requested) throw new BankError('Unmatched Stripe approval exceeds available balance', 409);
      hold = (await client.query<Hold>("INSERT INTO authorization_holds(account_id,card_id,stripe_authorization_id,authorized_amount_cents,remaining_hold_cents,status) VALUES($1,$2,$3,$4,$4,'ACTIVE') RETURNING *", [card.account_id, card.id, auth.id, requested])).rows[0];
    }
    if (!hold) return;
    if (!auth.approved || auth.status === 'reversed') {
      if (Number(hold.captured_amount_cents) === 0 && (!auth.transactions || auth.transactions.length === 0)) await client.query("UPDATE authorization_holds SET remaining_hold_cents=0,status='RELEASED',closed_at=now() WHERE id=$1 AND status='ACTIVE'", [hold.id]);
      return;
    }
    if (auth.status === 'closed' && hold.status === 'ACTIVE') {
      const ids = (auth.transactions ?? []).map(idOf).filter(Boolean) as string[];
      const posted = await client.query<{ external_id: string }>("SELECT external_id FROM transactions WHERE account_id=$1 AND provider='stripe' AND external_id=ANY($2)", [card.account_id, ids]);
      // A closed authorization may arrive before its capture event. Keep its
      // reservation until all capture transactions have posted.
      if (ids.length && posted.rowCount !== ids.length) throw new BankError('Capture event has not arrived yet', 409);
      await client.query("UPDATE authorization_holds SET remaining_hold_cents=0,status='CAPTURED',closed_at=now() WHERE id=$1", [hold.id]);
    }
  };
  if (eventClient) await work(eventClient); else await transaction(work);
}

export async function postIssuingTransaction(item: Stripe.Issuing.Transaction, eventClient?: PoolClient, authorizationOverride?: Stripe.Issuing.Authorization) {
  if (item.currency !== 'usd' || (item.type !== 'capture' && item.type !== 'refund')) return;
  if ((await query('SELECT id FROM transactions WHERE provider=$1 AND external_id=$2', ['stripe', item.id])).rowCount) return;
  const stripeCardId = idOf(item.card);
  const stripeAuthId = idOf(item.authorization);
  if (!stripeCardId || !stripeAuthId) throw new BankError('Stripe transaction lacks card or authorization', 422);
  const cents = amount(item.amount);
  if ((item.type === 'capture' && item.amount >= 0) || (item.type === 'refund' && item.amount <= 0)) throw new BankError('Unexpected Stripe transaction sign', 422);
  // External read is outside the database transaction. Any failure leaves the
  // event retryable and no financial posting occurs.
  const authorization = item.type === 'capture' ? authorizationOverride ?? await stripe().issuing.authorizations.retrieve(stripeAuthId) : null;
  const work = async (client: PoolClient) => {
    const card = await cardFor(client, stripeCardId);
    if (!card) throw new BankError('Unknown Stripe card', 422);
    await accountLock(client, card.account_id);
    const duplicate = await client.query('SELECT id FROM transactions WHERE provider=$1 AND external_id=$2', ['stripe', item.id]);
    if (duplicate.rowCount) return;
    const hold = (await client.query<Hold>('SELECT * FROM authorization_holds WHERE stripe_authorization_id=$1 AND account_id=$2 FOR UPDATE', [stripeAuthId, card.account_id])).rows[0];
    if (!hold) throw new BankError('Authorization hold has not arrived yet', 409);
    if (item.type === 'capture') {
      if (!authorization || authorization.livemode || authorization.currency !== 'usd') throw new BankError('Invalid Stripe authorization', 422);
      const previousCaptured = Number(hold.captured_amount_cents);
      if (previousCaptured + cents > Number(hold.authorized_amount_cents)) throw new BankError('Capture exceeds authorization', 409);
      const tx = (await client.query<{ id: string }>("INSERT INTO transactions(account_id,card_id,authorization_id,type,status,amount_cents,provider,external_id,description,settled_at) VALUES($1,$2,$3,'CARD_PURCHASE','COMPLETED',$4,'stripe',$5,$6,now()) RETURNING id", [card.account_id, card.id, hold.id, cents, item.id, item.merchant_data?.name ?? 'Card purchase'])).rows[0];
      await postJournal(client, card.account_id, tx.id, `stripe:transaction:${item.id}:capture`, [
        { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'DEBIT', amountCents: cents },
        { ledgerCode: 'CASH', direction: 'CREDIT', amountCents: cents },
      ]);
      const closed = authorization.status === 'closed' || authorization.status === 'reversed';
      const remaining = closed ? 0 : Number(hold.authorized_amount_cents) - previousCaptured - cents;
      await client.query('UPDATE authorization_holds SET captured_amount_cents=$2,remaining_hold_cents=$3,status=$4,closed_at=CASE WHEN $3::bigint=0 THEN now() ELSE NULL END WHERE id=$1', [hold.id, previousCaptured + cents, remaining, closed || remaining === 0 ? 'CAPTURED' : 'ACTIVE']);
    } else {
      const purchases = await client.query<{ id: string; amount_cents: string }>("SELECT id,amount_cents FROM transactions WHERE account_id=$1 AND authorization_id=$2 AND type='CARD_PURCHASE' AND status='COMPLETED'", [card.account_id, hold.id]);
      if (purchases.rowCount !== 1) throw new BankError('Refund cannot be matched unambiguously to a purchase', 409);
      const refunded = await client.query<{ amount: string }>("SELECT coalesce(sum(amount_cents),0) AS amount FROM transactions WHERE parent_transaction_id=$1 AND type='CARD_REFUND'", [purchases.rows[0].id]);
      if (Number(refunded.rows[0].amount) + cents > Number(purchases.rows[0].amount_cents)) throw new BankError('Refund exceeds purchase', 409);
      const tx = (await client.query<{ id: string }>("INSERT INTO transactions(account_id,card_id,authorization_id,parent_transaction_id,type,status,amount_cents,provider,external_id,description,settled_at) VALUES($1,$2,$3,$4,'CARD_REFUND','COMPLETED',$5,'stripe',$6,'Merchant refund',now()) RETURNING id", [card.account_id, card.id, hold.id, purchases.rows[0].id, cents, item.id])).rows[0];
      await postJournal(client, card.account_id, tx.id, `stripe:transaction:${item.id}:refund`, [
        { ledgerCode: 'CASH', direction: 'DEBIT', amountCents: cents },
        { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'CREDIT', amountCents: cents },
      ]);
    }
  };
  if (eventClient) await work(eventClient); else await transaction(work);
}

export async function syncCard(card: Stripe.Issuing.Card, client?: PoolClient) {
  if (card.livemode) throw new BankError('Live card rejected', 422);
  const values = [card.id, card.status === 'active' ? 'ACTIVE' : card.status === 'canceled' ? 'CANCELED' : 'INACTIVE', card.last4, card.brand];
  if (client) await client.query('UPDATE cards SET status=$2,last_four=$3,brand=$4 WHERE stripe_card_id=$1', values);
  else await query('UPDATE cards SET status=$2,last_four=$3,brand=$4 WHERE stripe_card_id=$1', values);
}
