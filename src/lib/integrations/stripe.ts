import Stripe from 'stripe';
import { BankError } from '../ledger';

let instance: Stripe | undefined;
export function stripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (process.env.STRIPE_SANDBOX_ENABLED !== 'true' || !key?.startsWith('sk_test_')) throw new BankError('Stripe sandbox is not configured', 503);
  return instance ??= new Stripe(key, { maxNetworkRetries: 1, timeout: 8000 });
}
export function webhookSecret() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret?.startsWith('whsec_')) throw new BankError('Stripe webhook secret is not configured', 503);
  return secret;
}
