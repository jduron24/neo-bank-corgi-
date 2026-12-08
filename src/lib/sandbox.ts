import { requireOwner, requireUser, type User } from './auth';
import { query } from './db';
import { BankError, getAccountForBusiness } from './ledger';
import { getCard } from './cards';

export function assertSandboxAccess(user: User, enabled: boolean) {
  if (!enabled) throw new BankError('Stripe sandbox controls are disabled', 403);
  return requireOwner(user);
}
export async function sandboxAccount() {
  const businessId = assertSandboxAccess(await requireUser(), process.env.STRIPE_SANDBOX_ENABLED === 'true');
  const account = await getAccountForBusiness(businessId);
  if (!account) throw new BankError('Account not found', 404);
  return account;
}
export async function sandboxCard() {
  const account = await sandboxAccount();
  const card = await getCard(account.id);
  if (!card || card.status !== 'ACTIVE') throw new BankError('Active virtual card required', 409);
  return card;
}
export async function ownedAuthorization(authorizationId: string) {
  const account = await sandboxAccount();
  const hold = (await query<{ stripe_authorization_id: string; status: string; authorized_amount_cents: string; captured_amount_cents: string }>('SELECT stripe_authorization_id,status,authorized_amount_cents,captured_amount_cents FROM authorization_holds WHERE account_id=$1 AND stripe_authorization_id=$2', [account.id, authorizationId])).rows[0];
  if (!hold) throw new BankError('Authorization not found', 404);
  return hold;
}
export async function ownedPurchase(transactionId: string) {
  const account = await sandboxAccount();
  const purchase = (await query<{ external_id: string; amount_cents: string }>("SELECT external_id,amount_cents FROM transactions WHERE account_id=$1 AND id=$2 AND type='CARD_PURCHASE' AND status='COMPLETED'", [account.id, transactionId])).rows[0];
  if (!purchase) throw new BankError('Purchase not found', 404);
  return purchase;
}
