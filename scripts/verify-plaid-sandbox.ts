// Run once with `node --env-file=.env --import tsx scripts/verify-plaid-sandbox.ts`.
// Creates a fictional Plaid sandbox Item and persists one external account in Neon.
import assert from 'node:assert/strict';
import { query, pool } from '../src/lib/db';
import { getAccountBalance } from '../src/lib/ledger';
import { plaid } from '../src/lib/integrations/plaid';
import { decryptAccessToken, exchangeAndConnectBankAccount, getExternalBankAccounts } from '../src/lib/external-bank-accounts';

async function main() {
  const ownerAccount = (await query<{ id: string }>("SELECT a.id FROM accounts a JOIN users u ON u.business_id=a.business_id WHERE u.role='OWNER' AND a.status='ACTIVE' ORDER BY a.created_at LIMIT 1")).rows[0];
  if (!ownerAccount) throw new Error('An active owner account is required');
  const before = await getAccountBalance(ownerAccount.id);
  const link = await plaid().link.createToken({ client_name: 'Corgi Bank', language: 'en', country_codes: ['US'], products: ['transfer'], user: { client_user_id: `corgi-phase5a-${ownerAccount.id}` } });
  assert.ok(link.link_token);
  const item = await plaid().sandbox.createPublicToken({ institution_id: 'ins_109508', initial_products: ['transfer'] });
  const connected = await exchangeAndConnectBankAccount(ownerAccount.id, item.public_token);
  const stored = await getExternalBankAccounts(ownerAccount.id);
  const encrypted = (await query<{ access_token_encrypted: string; plaid_account_id: string }>('SELECT access_token_encrypted,plaid_account_id FROM external_bank_accounts WHERE id=$1', [connected.id])).rows[0];
  const after = await getAccountBalance(ownerAccount.id);
  assert.ok(stored.some(a => a.id === connected.id));
  assert.ok(encrypted.access_token_encrypted.startsWith('v1:'));
  const plaidAccounts = await plaid().accounts.get({ access_token: decryptAccessToken(encrypted.access_token_encrypted) });
  assert.ok(plaidAccounts.accounts.some(account => account.account_id === encrypted.plaid_account_id));
  assert.equal(JSON.stringify(connected).includes('access-sandbox-'), false);
  assert.equal(before.recorded_balance_cents, after.recorded_balance_cents);
  assert.equal(before.available_balance_cents, after.available_balance_cents);
  console.log(JSON.stringify({ linkTokenCreated: true, accountId: connected.id, institution: connected.institution_name, accountName: connected.account_name, mask: connected.account_mask, status: connected.status, balancesUnchanged: true, tokenEncrypted: true }));
}

main().catch(error => { console.error(error instanceof Error ? error.message : 'Plaid verification failed'); process.exitCode = 1; }).finally(() => pool.end());
