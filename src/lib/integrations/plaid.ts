import { PlaidClient, PlaidEnvironment } from 'plaid';
import { BankError } from '../ledger';

let client: PlaidClient | undefined;

export function plaid() {
  if (process.env.PLAID_SANDBOX_ENABLED !== 'true' || process.env.PLAID_ENV !== 'sandbox') {
    throw new BankError('Plaid sandbox is not configured', 503);
  }
  const clientId = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!clientId || !secret) throw new BankError('Plaid sandbox credentials are missing', 503);
  return client ??= new PlaidClient({ environment: PlaidEnvironment.Sandbox, clientId, secret, timeoutInSeconds: 15 });
}
