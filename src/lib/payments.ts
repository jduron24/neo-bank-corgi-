import type { PoolClient } from 'pg';
import { PlaidError, type PlaidClient } from 'plaid';
import { query, transaction } from './db';
import { BankError, postJournal, validateCents } from './ledger';
import { decryptAccessToken } from './external-bank-accounts';
import { plaid } from './integrations/plaid';
import { uuidPattern } from './http';

export type Payment = {
  id: string; account_id: string; recipient_bank_account_id: string; amount_cents: string;
  description: string; status: string; provider_status: string; initiation_state: string;
  plaid_authorization_id: string | null; plaid_transfer_id: string | null;
  failure_reason: string | null; idempotency_key: string; created_at: Date; settled_at: Date | null;
  institution_name: string; account_name: string; account_mask: string | null;
};

const paymentColumns = `t.id,t.account_id,p.recipient_bank_account_id,t.amount_cents,t.description,t.status,
  p.provider_status,p.initiation_state,p.plaid_authorization_id,p.plaid_transfer_id,p.failure_reason,
  p.idempotency_key,t.created_at,t.settled_at,b.institution_name,b.account_name,b.account_mask`;

export async function getPaymentHistory(accountId: string): Promise<Payment[]> {
  return (await query<Payment>(`SELECT ${paymentColumns} FROM outbound_payments p
    JOIN transactions t ON t.id=p.transaction_id JOIN external_bank_accounts b ON b.id=p.recipient_bank_account_id
    WHERE p.account_id=$1 ORDER BY t.created_at DESC,t.id DESC`, [accountId])).rows;
}

export async function getPayment(transactionId: string): Promise<Payment> {
  const row = (await query<Payment>(`SELECT ${paymentColumns} FROM outbound_payments p
    JOIN transactions t ON t.id=p.transaction_id JOIN external_bank_accounts b ON b.id=p.recipient_bank_account_id
    WHERE p.transaction_id=$1`, [transactionId])).rows[0];
  if (!row) throw new BankError('Payment not found', 404);
  return row;
}

function amountDollars(cents: number) { return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`; }

function definitePlaidFailure(error: unknown) {
  return error instanceof PlaidError && !!error.statusCode && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 429;
}

async function failInitiation(paymentId: string, reason: string) {
  await transaction(async client => {
    const ref = (await client.query<{ account_id: string }>('SELECT account_id FROM outbound_payments WHERE transaction_id=$1', [paymentId])).rows[0];
    if (!ref) return;
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [ref.account_id]);
    const current = (await client.query<{ status: string }>('SELECT status FROM transactions WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
    if (current?.status !== 'PENDING') return;
    await client.query("UPDATE transactions SET status='FAILED' WHERE id=$1", [paymentId]);
    await client.query("UPDATE outbound_payments SET initiation_state='DECLINED',provider_status='failed',failure_reason=$2,attempt_started_at=NULL,updated_at=now() WHERE transaction_id=$1", [paymentId, reason.slice(0, 500)]);
  });
}

async function unknownInitiation(paymentId: string, reason: string) {
  await query("UPDATE outbound_payments SET initiation_state='UNKNOWN',failure_reason=$2,attempt_started_at=NULL,updated_at=now() WHERE transaction_id=$1 AND initiation_state<>'SUBMITTED'", [paymentId, reason.slice(0, 500)]);
}

export async function reserveOutboundPayment(accountId: string, recipientId: string, amountCents: number, description: string, idempotencyKey: string): Promise<string> {
  validateCents(amountCents);
  if (!uuidPattern.test(recipientId) || !uuidPattern.test(idempotencyKey)) throw new BankError('Valid recipient and idempotency key are required');
  if (typeof description !== 'string' || !/^[\x20-\x7e]{1,15}$/.test(description.trim())) throw new BankError('Description must be 1–15 printable characters');
  description = description.trim();
  return transaction(async client => {
    const account = (await client.query<{ status: string }>('SELECT status FROM accounts WHERE id=$1 FOR UPDATE', [accountId])).rows[0];
    if (account?.status !== 'ACTIVE') throw new BankError('Active account required', 409);
    const existing = (await client.query<{ transaction_id: string; recipient_bank_account_id: string; amount_cents: string; description: string }>(
      `SELECT p.transaction_id,p.recipient_bank_account_id,t.amount_cents,t.description FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id WHERE p.account_id=$1 AND p.idempotency_key=$2`, [accountId, idempotencyKey])).rows[0];
    if (existing) {
      if (existing.recipient_bank_account_id !== recipientId || Number(existing.amount_cents) !== amountCents || existing.description !== description) throw new BankError('Idempotency key already used for a different payment', 409);
      return existing.transaction_id;
    }
    const recipient = (await client.query<{ id: string }>("SELECT id FROM external_bank_accounts WHERE id=$1 AND account_id=$2 AND status='ACTIVE'", [recipientId, accountId])).rows[0];
    if (!recipient) throw new BankError('Recipient bank account not found', 404);
    const balance = (await client.query<{ available_balance_cents: string }>('SELECT available_balance_cents FROM account_balances WHERE account_id=$1', [accountId])).rows[0];
    if (Number(balance.available_balance_cents) < amountCents) throw new BankError('Insufficient available funds', 409);
    const created = (await client.query<{ id: string }>("INSERT INTO transactions(account_id,type,status,amount_cents,provider,external_id,description) VALUES($1,'OUTBOUND_PAYMENT','PENDING',$2,'plaid',$3,$4) RETURNING id", [accountId, amountCents, `payment:${idempotencyKey}`, description])).rows[0];
    await client.query('INSERT INTO outbound_payments(transaction_id,account_id,recipient_bank_account_id,idempotency_key) VALUES($1,$2,$3,$4)', [created.id, accountId, recipientId, idempotencyKey]);
    return created.id;
  });
}

export async function createOutboundPayment(accountId: string, recipientId: string, amountCents: number, description: string, idempotencyKey: string): Promise<Payment> {
  const paymentId = await reserveOutboundPayment(accountId, recipientId, amountCents, description, idempotencyKey);
  await initiatePlaidPayment(paymentId);
  return getPayment(paymentId);
}

export async function initiatePlaidPayment(paymentId: string, provider: Pick<PlaidClient, 'transfer'> = plaid()) {
  const claimed = await transaction(async client => {
    const ref = (await client.query<{ account_id: string }>('SELECT account_id FROM outbound_payments WHERE transaction_id=$1', [paymentId])).rows[0];
    if (!ref) throw new BankError('Payment not found', 404);
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [ref.account_id]);
    const row = (await client.query<{ initiation_state: string; attempt_started_at: Date | null; status: string }>(
      'SELECT p.initiation_state,p.attempt_started_at,t.status FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id WHERE p.transaction_id=$1 FOR UPDATE OF p,t', [paymentId])).rows[0];
    if (row.status !== 'PENDING' || row.initiation_state === 'SUBMITTED') return false;
    if (row.attempt_started_at && Date.now() - row.attempt_started_at.getTime() < 30_000) return false;
    await client.query("UPDATE outbound_payments SET initiation_state='AUTHORIZING',attempt_started_at=now(),updated_at=now() WHERE transaction_id=$1", [paymentId]);
    return true;
  });
  if (!claimed) return;

  const details = (await query<{ plaid_authorization_id: string | null; idempotency_key: string; amount_cents: string; description: string; plaid_account_id: string; access_token_encrypted: string; owner_name: string }>(
    `SELECT p.plaid_authorization_id,p.idempotency_key,t.amount_cents,t.description,b.plaid_account_id,b.access_token_encrypted,
      (SELECT name FROM users WHERE business_id=a.business_id AND role='OWNER' ORDER BY created_at LIMIT 1) AS owner_name
     FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id JOIN accounts a ON a.id=p.account_id
     JOIN external_bank_accounts b ON b.id=p.recipient_bank_account_id WHERE p.transaction_id=$1`, [paymentId])).rows[0];
  const accessToken = decryptAccessToken(details.access_token_encrypted);
  let authorizationId = details.plaid_authorization_id;
  if (!authorizationId) {
    try {
      const response = await provider.transfer.authorization.create({
        access_token: accessToken, account_id: details.plaid_account_id, type: 'credit', network: 'ach', ach_class: 'ppd',
        amount: amountDollars(Number(details.amount_cents)), user: { legal_name: details.owner_name || 'Corgi Demo Owner' },
        idempotency_key: details.idempotency_key, user_present: true,
      });
      authorizationId = response.authorization.id;
      await query('UPDATE outbound_payments SET plaid_authorization_id=$2,updated_at=now() WHERE transaction_id=$1', [paymentId, authorizationId]);
      if (response.authorization.decision !== 'approved') {
        await failInitiation(paymentId, response.authorization.decision_rationale?.description || 'Plaid authorization declined');
        return;
      }
      await query("UPDATE outbound_payments SET initiation_state='AUTHORIZED',attempt_started_at=now(),updated_at=now() WHERE transaction_id=$1", [paymentId]);
    } catch (error) {
      if (definitePlaidFailure(error)) await failInitiation(paymentId, 'Plaid authorization rejected the payment');
      else await unknownInitiation(paymentId, 'Authorization response uncertain; retry with the same idempotency key');
      return;
    }
  }

  try {
    await query("UPDATE outbound_payments SET initiation_state='SUBMITTING',updated_at=now() WHERE transaction_id=$1", [paymentId]);
    const result = await provider.transfer.create({
      access_token: accessToken, account_id: details.plaid_account_id, authorization_id: authorizationId,
      description: details.description, metadata: { internal_payment_id: paymentId },
    });
    await query("UPDATE outbound_payments SET plaid_transfer_id=$2,provider_status=$3,initiation_state='SUBMITTED',attempt_started_at=NULL,failure_reason=NULL,updated_at=now() WHERE transaction_id=$1", [paymentId, result.transfer.id, result.transfer.status]);
  } catch (error) {
    try {
      const recovered = await provider.transfer.get({ authorization_id: authorizationId });
      await query("UPDATE outbound_payments SET plaid_transfer_id=$2,provider_status=$3,initiation_state='SUBMITTED',attempt_started_at=NULL,failure_reason=NULL,updated_at=now() WHERE transaction_id=$1", [paymentId, recovered.transfer.id, recovered.transfer.status]);
    } catch {
      if (definitePlaidFailure(error)) await failInitiation(paymentId, 'Plaid rejected transfer creation');
      else await unknownInitiation(paymentId, 'Transfer outcome uncertain; reservation retained for reconciliation');
    }
  }
}

export async function postOutboundSettlement(client: PoolClient, paymentId: string, accountId: string, cents: number) {
  await postJournal(client, accountId, paymentId, `plaid:payment:${paymentId}:settlement`, [
    { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'DEBIT', amountCents: cents },
    { ledgerCode: 'CASH', direction: 'CREDIT', amountCents: cents },
  ]);
  await client.query("UPDATE transactions SET status='COMPLETED',settled_at=now() WHERE id=$1", [paymentId]);
}

export async function postOutboundReturn(client: PoolClient, paymentId: string, accountId: string, transferId: string, cents: number) {
  const created = (await client.query<{ id: string }>("INSERT INTO transactions(account_id,parent_transaction_id,type,status,amount_cents,provider,external_id,description,settled_at) VALUES($1,$2,'PAYMENT_RETURN','COMPLETED',$3,'plaid',$4,'Returned outbound payment',now()) ON CONFLICT(provider,external_id) DO NOTHING RETURNING id", [accountId, paymentId, cents, `return:${transferId}`])).rows[0];
  if (created) await postJournal(client, accountId, created.id, `plaid:payment:${paymentId}:return`, [
    { ledgerCode: 'CASH', direction: 'DEBIT', amountCents: cents },
    { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'CREDIT', amountCents: cents },
  ]);
  await client.query("UPDATE transactions SET status='RETURNED' WHERE id=$1", [paymentId]);
}
