import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { query, transaction } from './db';
import { BankError } from './ledger';
import { plaid } from './integrations/plaid';

export type ExternalBankAccount = {
  id: string; provider: 'plaid'; institution_name: string; account_name: string;
  account_type: 'checking' | 'savings'; account_mask: string | null;
  status: string; created_at: Date; updated_at: Date;
};

const publicColumns = 'id,provider,institution_name,account_name,account_type,account_mask,status,created_at,updated_at';

function tokenKey() {
  const rawKey = process.env.PLAID_TOKEN_ENCRYPTION_KEY;
  if (!rawKey || !/^[0-9a-f]{64}$/i.test(rawKey)) throw new BankError('Plaid token encryption key is not configured', 503);
  return Buffer.from(rawKey, 'hex');
}

export function encryptAccessToken(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptAccessToken(value: string) {
  const [version, encodedIv, encodedTag, encodedCiphertext] = value.split(':');
  if (version !== 'v1' || !encodedIv || !encodedTag || !encodedCiphertext) throw new BankError('Invalid stored Plaid token', 500);
  const decipher = createDecipheriv('aes-256-gcm', tokenKey(), Buffer.from(encodedIv, 'base64url'));
  decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encodedCiphertext, 'base64url')), decipher.final()]).toString('utf8');
}

export async function getExternalBankAccounts(accountId: string): Promise<ExternalBankAccount[]> {
  return (await query<ExternalBankAccount>(`SELECT ${publicColumns} FROM external_bank_accounts WHERE account_id=$1 ORDER BY created_at DESC`, [accountId])).rows;
}

export async function createPlaidLinkToken(userId: string) {
  tokenKey();
  const response = await plaid().link.createToken({
    client_name: 'Corgi Bank', language: 'en', country_codes: ['US'],
    products: ['transfer'], user: { client_user_id: userId },
    account_filters: { depository: { account_subtypes: ['checking', 'savings'] } },
  });
  return { linkToken: response.link_token, expiration: response.expiration };
}

export async function exchangeAndConnectBankAccount(accountId: string, publicToken: string, plaidAccountId?: string): Promise<ExternalBankAccount> {
  if (!/^public-sandbox-[A-Za-z0-9-]+$/.test(publicToken) || publicToken.length > 256) throw new BankError('Invalid Plaid sandbox public token');
  if (plaidAccountId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(plaidAccountId)) throw new BankError('Invalid Plaid account ID');
  tokenKey();

  // The public token is one-use. Plaid reads finish before the database
  // transaction; neither the public nor access token reaches the UI response.
  const connection = await plaid().item.exchangePublicToken({ public_token: publicToken });
  const accessToken = connection.access_token;
  const [accounts, item] = await Promise.all([
    plaid().accounts.get({ access_token: accessToken }),
    plaid().item.get({ access_token: accessToken }),
  ]);
  const selected = accounts.accounts.find(a => (plaidAccountId === undefined || a.account_id === plaidAccountId) && a.type === 'depository' && (a.subtype === 'checking' || a.subtype === 'savings'));
  if (!selected || selected.type !== 'depository' || (selected.subtype !== 'checking' && selected.subtype !== 'savings')) {
    throw new BankError('Select an eligible checking or savings account', 422);
  }
  const institutionId = item.item.institution_id;
  if (!institutionId) throw new BankError('Plaid Item has no institution', 422);
  const institution = await plaid().institutions.getById({ institution_id: institutionId, country_codes: ['US'] });
  const encrypted = encryptAccessToken(accessToken);

  return transaction(async client => {
    const account = await client.query('SELECT id FROM accounts WHERE id=$1 AND status=$2 FOR UPDATE', [accountId, 'ACTIVE']);
    if (!account.rowCount) throw new BankError('Active internal account required', 409);
    const existing = await client.query<{ account_id: string }>('SELECT account_id FROM external_bank_accounts WHERE provider=$1 AND plaid_item_id=$2 AND plaid_account_id=$3 FOR UPDATE', ['plaid', connection.item_id, selected.account_id]);
    if (existing.rows[0] && existing.rows[0].account_id !== accountId) throw new BankError('Bank account already linked to another business', 409);
    const result = await client.query<ExternalBankAccount>(`INSERT INTO external_bank_accounts
      (account_id,provider,plaid_item_id,plaid_account_id,access_token_encrypted,institution_name,account_name,account_type,account_mask)
      VALUES($1,'plaid',$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(provider,plaid_item_id,plaid_account_id) DO UPDATE SET
        access_token_encrypted=EXCLUDED.access_token_encrypted,
        institution_name=EXCLUDED.institution_name,account_name=EXCLUDED.account_name,
        account_type=EXCLUDED.account_type,account_mask=EXCLUDED.account_mask,
        status='ACTIVE',updated_at=now()
      RETURNING ${publicColumns}`,
    [accountId, connection.item_id, selected.account_id, encrypted, institution.institution.name, selected.name, selected.subtype, selected.mask]);
    return result.rows[0];
  });
}
