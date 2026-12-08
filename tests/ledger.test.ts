import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import Stripe from 'stripe';

async function main() {
const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || readFileSync('.env', 'utf8').match(/^DATABASE_URL=(.*)$/m)?.[1];
if (!url) throw new Error('Set TEST_DATABASE_URL or DATABASE_URL');
// Neon pooler rejects PostgreSQL startup options. Tests use a direct connection
// so every service query can be scoped to the disposable schema.
const directUrl = new URL(url);
directUrl.hostname = directUrl.hostname.replace('-pooler.', '.');
const schema = `test_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Client({ connectionString: directUrl.toString() });
await admin.connect();
try {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`SET search_path TO ${schema}`);
  await admin.query(readFileSync('db/migrations/0001_initial_schema.sql', 'utf8'));
  await admin.query(readFileSync('db/migrations/0002_one_account_per_business.sql', 'utf8'));
  await admin.query(readFileSync('db/migrations/0003_one_virtual_card_per_account.sql', 'utf8'));
  await admin.query(readFileSync('db/migrations/0004_external_bank_accounts.sql', 'utf8'));
  process.env.DATABASE_URL = directUrl.toString();
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  const { pool, query, transaction } = await import('../src/lib/db');
  const { createAccount, createDeposit, settleDeposit, getAccountBalance, postJournal, getTransactionHistory, validateCents } = await import('../src/lib/ledger');
  const { authorizeAccount } = await import('../src/lib/auth');
  const { decideAuthorization, reconcileAuthorization, postIssuingTransaction } = await import('../src/lib/issuing-ledger');
  const { assertSandboxAccess } = await import('../src/lib/sandbox');
  const { processStripeEvent } = await import('../src/lib/stripe-webhooks');
  const { getExternalBankAccounts } = await import('../src/lib/external-bank-accounts');
  try {
    const business = (await query<{ id: string }>("INSERT INTO businesses(name) VALUES('Test business') RETURNING id")).rows[0];
    const other = (await query<{ id: string }>("INSERT INTO businesses(name) VALUES('Other business') RETURNING id")).rows[0];
    const account = await createAccount(business.id);
    assert.equal(account.status, 'ACTIVE'); assert.equal(account.currency, 'USD');
    assert.equal((await createAccount(business.id)).id, account.id);
    const otherAccount = await createAccount(other.id);
    assert.notEqual(otherAccount.id, account.id);
    await query("INSERT INTO external_bank_accounts(account_id,plaid_item_id,plaid_account_id,access_token_encrypted,institution_name,account_name,account_type,account_mask) VALUES($1,'item_test','plaid_account_test','v1:test:test:test','Sandbox Bank','Checking','checking','1234')", [account.id]);
    assert.equal((await getExternalBankAccounts(account.id)).length, 1);
    assert.equal((await getExternalBankAccounts(otherAccount.id)).length, 0);
    assert.equal(JSON.stringify(await getExternalBankAccounts(account.id)).includes('access_token_encrypted'), false);
    await assert.rejects(authorizeAccount({ id: randomUUID(), business_id: other.id, name: 'Other', email: 'other@example.com', role: 'OWNER' }, account.id));
    const zero = await getAccountBalance(account.id);
    assert.equal(Number(zero.recorded_balance_cents), 0); assert.equal(Number(zero.available_balance_cents), 0);
    const ledgerAccounts = await query<{ code: string }>('SELECT code FROM ledger_accounts WHERE account_id=$1', [account.id]);
    assert.equal(ledgerAccounts.rowCount, 3);
    assert.throws(() => validateCents(0)); assert.throws(() => validateCents(-1)); assert.throws(() => validateCents(1.5));
    const deposit = await createDeposit(account.id, 50000);
    assert.equal(deposit.status, 'PENDING'); assert.equal(deposit.provider, 'simulated');
    assert.equal((await getTransactionHistory(account.id)).length, 1);
    const pending = await getAccountBalance(account.id);
    assert.equal(Number(pending.pending_inbound_cents), 50000);
    assert.equal(Number(pending.recorded_balance_cents), 0); assert.equal(Number(pending.available_balance_cents), 0);
    const settled = await settleDeposit(deposit.id);
    assert.equal(settled.status, 'COMPLETED'); assert.ok(settled.settled_at);
    await settleDeposit(deposit.id);
    const final = await getAccountBalance(account.id);
    assert.equal(Number(final.recorded_balance_cents), 50000); assert.equal(Number(final.available_balance_cents), 50000); assert.equal(Number(final.pending_inbound_cents), 0);
    const entries = await query<{ direction: string; amount_cents: string }>('SELECT le.direction,le.amount_cents FROM ledger_entries le JOIN journal_entries j ON j.id=le.journal_id WHERE j.transaction_id=$1', [deposit.id]);
    assert.equal(entries.rowCount, 2);
    assert.equal(entries.rows.filter(e => e.direction === 'DEBIT').reduce((n,e) => n + Number(e.amount_cents),0), entries.rows.filter(e => e.direction === 'CREDIT').reduce((n,e) => n + Number(e.amount_cents),0));
    const journalCount = await query<{ count: string }>('SELECT count(*) FROM journal_entries WHERE transaction_id=$1', [deposit.id]);
    assert.equal(Number(journalCount.rows[0].count), 1);
    const failed = await createDeposit(account.id, 25000);
    await assert.rejects(transaction(async client => {
      await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [account.id]);
      await postJournal(client, account.id, failed.id, 'rollback-test', [
        { ledgerCode: 'CASH', direction: 'DEBIT', amountCents: 25000 },
        { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'CREDIT', amountCents: 25000 },
      ]);
      throw new Error('Simulated failure after posting');
    }));
    assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM journal_entries WHERE posting_key=$1', ['rollback-test'])).rows[0].count), 0);
    assert.equal((await query<{ status: string }>('SELECT status FROM transactions WHERE id=$1', [failed.id])).rows[0].status, 'PENDING');
    assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 50000);
    const card = (await query<{ id: string }>("INSERT INTO cards(account_id,stripe_card_id,stripe_cardholder_id,last_four,brand,status) VALUES($1,'ic_test_card','ich_test_holder','4242','Visa','ACTIVE') RETURNING id", [account.id])).rows[0];
    assert.ok(card.id);
    await assert.rejects(query("INSERT INTO cards(account_id,stripe_card_id,stripe_cardholder_id,status) VALUES($1,'ic_duplicate','ich_duplicate','ACTIVE')", [account.id]));
    assert.throws(() => assertSandboxAccess({ id: randomUUID(), business_id: null, name: 'Reviewer', email: 'reviewer@example.com', role: 'OPERATIONS' }, true));
    assert.throws(() => assertSandboxAccess({ id: randomUUID(), business_id: business.id, name: 'Owner', email: 'owner@example.com', role: 'OWNER' }, false));
    const localStripe = new Stripe('sk_test_local_only');
    assert.throws(() => localStripe.webhooks.constructEvent('{"id":"evt_test"}', 'invalid-signature', 'whsec_local_only'));
    const auth = { id: 'iauth_test_80', card: 'ic_test_card', amount: 0, pending_request: { amount: 8000 }, currency: 'usd', livemode: false, status: 'pending', approved: false, merchant_data: { name: 'Test Merchant' }, transactions: [] } as unknown as Stripe.Issuing.Authorization;
    assert.equal(await decideAuthorization(auth), true);
    assert.equal(await decideAuthorization(auth), true);
    assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 42000);
    const holdCount = await query<{ count: string }>('SELECT count(*) FROM authorization_holds WHERE stripe_authorization_id=$1', [auth.id]);
    assert.equal(Number(holdCount.rows[0].count), 1);
    const decline = { ...auth, id: 'iauth_test_decline', pending_request: { amount: 60000 } } as Stripe.Issuing.Authorization;
    assert.equal(await decideAuthorization(decline), false);
    const capture = { id: 'ipi_test_capture', card: 'ic_test_card', authorization: auth.id, currency: 'usd', amount: -6500, type: 'capture', livemode: false, merchant_data: { name: 'Test Merchant' } } as unknown as Stripe.Issuing.Transaction;
    const closed = { ...auth, approved: true, amount: 8000, pending_request: null, status: 'closed', transactions: [capture.id] } as unknown as Stripe.Issuing.Authorization;
    await assert.rejects(reconcileAuthorization(closed)); // capture event has not arrived
    assert.equal(Number((await getAccountBalance(account.id)).card_hold_cents), 8000);
    await postIssuingTransaction(capture, undefined, closed);
    await postIssuingTransaction(capture, undefined, closed);
    await reconcileAuthorization(closed);
    const afterCapture = await getAccountBalance(account.id);
    assert.equal(Number(afterCapture.recorded_balance_cents), 43500);
    assert.equal(Number(afterCapture.available_balance_cents), 43500);
    assert.equal(Number(afterCapture.card_hold_cents), 0);
    const refund = { ...capture, id: 'ipi_test_refund', amount: 6500, type: 'refund' } as Stripe.Issuing.Transaction;
    await postIssuingTransaction(refund);
    await postIssuingTransaction(refund);
    const afterRefund = await getAccountBalance(account.id);
    assert.equal(Number(afterRefund.recorded_balance_cents), 50000);
    assert.equal(Number(afterRefund.available_balance_cents), 50000);
    const purchases = await query<{ id: string }>("SELECT id FROM transactions WHERE provider='stripe' AND type='CARD_PURCHASE'");
    const refunds = await query<{ parent_transaction_id: string }>("SELECT parent_transaction_id FROM transactions WHERE provider='stripe' AND type='CARD_REFUND'");
    assert.equal(purchases.rowCount, 1); assert.equal(refunds.rowCount, 1);
    assert.equal(refunds.rows[0].parent_transaction_id, purchases.rows[0].id);
    const refundEvent = { id: 'evt_refund_one', type: 'issuing_transaction.created', livemode: false, data: { object: refund } } as unknown as Stripe.Event;
    await processStripeEvent(refundEvent);
    await processStripeEvent(refundEvent);
    await processStripeEvent({ ...refundEvent, id: 'evt_refund_two' } as Stripe.Event);
    const delivery = await query<{ delivery_count: number; status: string }>("SELECT delivery_count,status FROM webhook_events WHERE external_event_id=$1", [refundEvent.id]);
    assert.equal(delivery.rows[0].delivery_count, 2); assert.equal(delivery.rows[0].status, 'PROCESSED');
    assert.equal(Number((await query<{ count: string }>("SELECT count(*) FROM transactions WHERE external_id=$1", [refund.id])).rows[0].count), 1);
    assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 50000);
    const journalNets = await query<{ net: string }>("SELECT sum(CASE WHEN le.direction='DEBIT' THEN le.amount_cents ELSE -le.amount_cents END) AS net FROM ledger_entries le JOIN journal_entries j ON j.id=le.journal_id WHERE j.account_id=$1 GROUP BY j.id", [account.id]);
    assert.ok(journalNets.rows.every(row => Number(row.net) === 0));
    const reverse = { ...auth, id: 'iauth_test_reverse' } as Stripe.Issuing.Authorization;
    assert.equal(await decideAuthorization(reverse), true);
    await reconcileAuthorization({ ...reverse, approved: true, amount: 8000, pending_request: null, status: 'reversed', transactions: [] } as Stripe.Issuing.Authorization);
    assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 50000);
    const concurrent = await Promise.all([
      decideAuthorization({ ...auth, id: 'iauth_concurrent_1', pending_request: { amount: 30000 } } as Stripe.Issuing.Authorization),
      decideAuthorization({ ...auth, id: 'iauth_concurrent_2', pending_request: { amount: 30000 } } as Stripe.Issuing.Authorization),
    ]);
    assert.deepEqual(concurrent.sort(), [false, true]);
    console.log('Ledger, card, and external bank account checks passed: owner isolation, authorization, decline, reversal, partial capture, duplicate posting, refund, out-of-order event, concurrent spend, rollback');
  } finally { await pool.end(); }
} finally {
  await admin.query('SET search_path TO public');
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
}
}
main().catch(error => { console.error(error); process.exitCode = 1; });
