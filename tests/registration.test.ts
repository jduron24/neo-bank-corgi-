import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

async function main() {
  const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || readFileSync('.env', 'utf8').match(/^DATABASE_URL=(.*)$/m)?.[1];
  if (!url) throw new Error('Set TEST_DATABASE_URL or DATABASE_URL');
  const direct = new URL(url);
  direct.hostname = direct.hostname.replace('-pooler.', '.');
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: direct.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema}`);
    for (const name of ['0001_initial_schema.sql','0002_one_account_per_business.sql','0003_one_virtual_card_per_account.sql','0004_external_bank_accounts.sql','0005_outbound_payments.sql','0006_reconciliation.sql']) {
      await admin.query(readFileSync(`db/migrations/${name}`, 'utf8'));
    }
    process.env.DATABASE_URL = direct.toString();
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    const { pool, query } = await import('../src/lib/db');
    const { createOwnerBusiness, verifyPassword } = await import('../src/lib/auth');
    const { createAccount, getAccountBalance } = await import('../src/lib/ledger');
    try {
      await assert.rejects(createOwnerBusiness('Demo LLC', 'Owner', 'owner@example.com', 'short'));
      await assert.rejects(createOwnerBusiness('Demo LLC', 'Owner', 'invalid-email', 'longer than twelve'));
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM businesses')).rows[0].count), 0);
      const user = await createOwnerBusiness('Demo LLC', 'Demo Owner', ' Owner@Example.com ', 'unique-demo-password-123');
      assert.equal(user.role, 'OWNER');
      assert.equal(user.email, 'owner@example.com');
      const stored = (await query<{ password_hash: string; business_id: string }>('SELECT password_hash,business_id FROM users WHERE id=$1', [user.id])).rows[0];
      assert.equal(stored.business_id, user.business_id);
      assert.ok(verifyPassword('unique-demo-password-123', stored.password_hash));
      assert.equal(verifyPassword('wrong-password', stored.password_hash), false);
      await assert.rejects(createOwnerBusiness('Duplicate LLC', 'Another Owner', 'OWNER@example.com', 'different-demo-password-123'), /already exists/);
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM businesses')).rows[0].count), 1);
      const account = await createAccount(user.business_id!);
      assert.equal(account.status, 'ACTIVE');
      assert.equal(account.currency, 'USD');
      assert.equal((await createAccount(user.business_id!)).id, account.id);
      const balance = await getAccountBalance(account.id);
      assert.equal(Number(balance.recorded_balance_cents), 0);
      assert.equal(Number(balance.available_balance_cents), 0);
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM ledger_accounts WHERE account_id=$1', [account.id])).rows[0].count), 3);
      console.log('Registration tests passed: validation, owner role, password hash, duplicate rollback, zero-balance account');
    } finally { await pool.end(); }
  } finally {
    await admin.query('SET search_path TO public');
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
