import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { ExternalRecord } from '../src/lib/reconciliation';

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
    const { pool, query, transaction } = await import('../src/lib/db');
    const { createAccount, createDeposit, settleDeposit, getAccountBalance, postJournal } = await import('../src/lib/ledger');
    const { runReconciliation, postReconciliationCorrection, reviewDiscrepancy } = await import('../src/lib/reconciliation');
    try {
      const user = (await query<{ id: string }>("INSERT INTO users(name,email,password_hash,role) VALUES('Reviewer','reconcile@example.com','test','OPERATIONS') RETURNING id")).rows[0];
      const business = (await query<{ id: string }>("INSERT INTO businesses(name) VALUES('Reconciliation test') RETURNING id")).rows[0];
      const account = await createAccount(business.id);
      await settleDeposit((await createDeposit(account.id, 50000)).id);
      const missingInternal: ExternalRecord = { provider: 'stripe', accountId: account.id, externalId: 'ipi_external_only', kind: 'CARD_PURCHASE', amountCents: 6500, status: 'COMPLETED' };
      const first = await runReconciliation(user.id, async () => [missingInternal]);
      assert.equal(first.discrepancyRecords, 1);
      const caseRow = (await query<{ id: string }>("SELECT id FROM discrepancies WHERE external_id='ipi_external_only' AND type='MISSING_INTERNAL_TRANSACTION'")).rows[0];
      await runReconciliation(user.id, async () => [missingInternal]);
      assert.equal(Number((await query<{ count: string }>("SELECT count(*) FROM discrepancies WHERE external_id='ipi_external_only'")).rows[0].count), 1);
      await reviewDiscrepancy(caseRow.id, user.id, 'INVESTIGATING', 'Reviewing the Stripe capture');
      assert.equal((await query<{ status: string }>('SELECT status FROM discrepancies WHERE id=$1', [caseRow.id])).rows[0].status, 'INVESTIGATING');

      await query("CREATE FUNCTION fail_reconciliation_entry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Test posting failure'; END; $$");
      await query('CREATE TRIGGER fail_reconciliation_entry BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fail_reconciliation_entry()');
      await assert.rejects(postReconciliationCorrection(caseRow.id, user.id, 'DECREASE', 6500, 'Correct verified Stripe capture'));
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 50000);
      assert.equal((await query<{ correction_transaction_id: string | null }>('SELECT correction_transaction_id FROM discrepancies WHERE id=$1', [caseRow.id])).rows[0].correction_transaction_id, null);
      await query('DROP TRIGGER fail_reconciliation_entry ON ledger_entries');
      const correction = await postReconciliationCorrection(caseRow.id, user.id, 'DECREASE', 6500, 'Correct verified Stripe capture');
      assert.equal(correction.alreadyPosted, false);
      assert.equal((await postReconciliationCorrection(caseRow.id, user.id, 'DECREASE', 6500, 'Correct verified Stripe capture')).alreadyPosted, true);
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 43500);
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM journal_entries WHERE transaction_id=$1', [correction.transactionId])).rows[0].count), 1);
      await assert.rejects(reviewDiscrepancy(caseRow.id, user.id, 'INVESTIGATING', 'Try reopening correction'));

      const purchase = (await query<{ id: string }>("INSERT INTO transactions(account_id,type,status,amount_cents,provider,external_id,description,settled_at) VALUES($1,'CARD_PURCHASE','COMPLETED',2000,'stripe','ipi_internal_only','Test merchant',now()) RETURNING id", [account.id])).rows[0];
      await transaction(async client => postJournal(client, account.id, purchase.id, 'test:purchase', [
        { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'DEBIT', amountCents: 2000 }, { ledgerCode: 'CASH', direction: 'CREDIT', amountCents: 2000 },
      ]));
      const missingExternal = await runReconciliation(user.id, async () => [missingInternal]);
      assert.ok(missingExternal.discrepancyRecords >= 2);
      assert.equal(Number((await query<{ count: string }>("SELECT count(*) FROM discrepancies WHERE external_id='ipi_internal_only' AND type='MISSING_EXTERNAL_TRANSACTION'")).rows[0].count), 1);
      const mismatch = await runReconciliation(user.id, async () => [missingInternal, { provider: 'stripe', accountId: account.id, externalId: 'ipi_internal_only', kind: 'CARD_PURCHASE', amountCents: 2100, status: 'COMPLETED' }]);
      assert.equal(mismatch.discrepancyRecords, 2);
      assert.equal(Number((await query<{ count: string }>("SELECT count(*) FROM discrepancies WHERE external_id='ipi_internal_only' AND type='AMOUNT_MISMATCH'")).rows[0].count), 1);
      const nets = await query<{ net: string }>("SELECT sum(CASE WHEN e.direction='DEBIT' THEN e.amount_cents ELSE -e.amount_cents END) AS net FROM ledger_entries e GROUP BY e.journal_id");
      assert.ok(nets.rows.every(row => Number(row.net) === 0));
      console.log('Reconciliation tests passed: missing records, amount mismatch, review, idempotent correction, rollback, balanced journals');
    } finally { await pool.end(); }
  } finally {
    await admin.query('SET search_path TO public');
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
