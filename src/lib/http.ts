import { BankError } from './ledger';
import Stripe from 'stripe';
import { PlaidError } from 'plaid';
export function errorResponse(error: unknown) {
  if (error instanceof BankError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof Stripe.errors.StripeError) return Response.json({ error: `Stripe sandbox: ${error.message}` }, { status: 502 });
  if (error instanceof PlaidError) return Response.json({ error: 'Plaid sandbox request failed' }, { status: 502 });
  console.error(error);
  return Response.json({ error: 'Internal server error' }, { status: 500 });
}
export async function jsonObject(request: Request): Promise<Record<string, unknown>> {
  let value: unknown;
  try { value = await request.json(); } catch { throw new BankError('Valid JSON is required'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BankError('JSON object is required');
  return value as Record<string, unknown>;
}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function requireUuid(value: string) { if (!uuidPattern.test(value)) throw new BankError('Invalid identifier'); }
