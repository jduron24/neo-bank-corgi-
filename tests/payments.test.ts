import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Plaid } from 'plaid';

async function main() {
  const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || readFileSync('.env', 'utf8').match(/^DATABASE_URL=(.*)$/m)?.[1];
  if (!url) throw new Error('Set TEST_DATABASE_URL or DATABASE_URL');
  const directUrl = new URL(url);
  directUrl.hostname = directUrl.hostname.replace('-pooler.', '.');
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: directUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path TO ${schema}`);
    for (let i = 1; i <= 5; i++) {
      const files = ['0001_initial_schema.sql','0002_one_account_per_business.sql','0003_one_virtual_card_per_account.sql','0004_external_bank_accounts.sql','0005_outbound_payments.sql'];
      await admin.query(readFileSync(`db/migrations/${files[i-1]}`, 'utf8'));
    }
    process.env.DATABASE_URL = directUrl.toString();
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    process.env.PLAID_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    const { pool, query } = await import('../src/lib/db');
    const { createAccount, createDeposit, settleDeposit, getAccountBalance } = await import('../src/lib/ledger');
    const { reserveOutboundPayment, initiatePlaidPayment } = await import('../src/lib/payments');
    const { encryptAccessToken } = await import('../src/lib/external-bank-accounts');
    const { verifyPlaidWebhook } = await import('../src/lib/plaid-webhook-verification');
    const { processPlaidTransferEvent } = await import('../src/lib/plaid-transfer-events');
    const { decideAuthorization } = await import('../src/lib/issuing-ledger');
    try {
      const business = (await query<{ id: string }>("INSERT INTO businesses(name) VALUES('Payment test') RETURNING id")).rows[0];
      const account = await createAccount(business.id);
      const deposit = await createDeposit(account.id, 50000);
      await settleDeposit(deposit.id);
      const bank = (await query<{ id: string }>("INSERT INTO external_bank_accounts(account_id,plaid_item_id,plaid_account_id,access_token_encrypted,institution_name,account_name,account_type,account_mask) VALUES($1,'item_test','plaid_account_test','v1:test:test:test','Sandbox Bank','Checking','checking','1234') RETURNING id", [account.id])).rows[0];
      await assert.rejects(verifyPlaidWebhook('{}', null));
      await assert.rejects(verifyPlaidWebhook('{}', `${Buffer.from(JSON.stringify({ alg: 'none', kid: 'fake' })).toString('base64url')}.${Buffer.from('{}').toString('base64url')}.signature`));
      const key = randomUUID();
      const paymentId = await reserveOutboundPayment(account.id, bank.id, 10000, 'Vendor payout', key);
      assert.equal(await reserveOutboundPayment(account.id, bank.id, 10000, 'Vendor payout', key), paymentId);
      await assert.rejects(reserveOutboundPayment(account.id, bank.id, 5000, 'Vendor payout', key));
      await assert.rejects(reserveOutboundPayment(account.id, bank.id, 50000, 'Too much', randomUUID()));
      const pending = await getAccountBalance(account.id);
      assert.equal(Number(pending.recorded_balance_cents), 50000);
      assert.equal(Number(pending.available_balance_cents), 40000);
      assert.equal(Number(pending.pending_outbound_cents), 10000);
      await query('UPDATE outbound_payments SET plaid_transfer_id=$2 WHERE transaction_id=$1', [paymentId, 'transfer_test_1']);
      const event = (id: number, type: string, transferId: string, amount = '100.00') => ({ event_id: id, event_type: type, transfer_id: transferId, transfer_amount: amount, failure_reason: type === 'returned' ? { ach_return_code: 'R01' } : null, refund_id: null }) as Plaid.TransferEvent;
      await processPlaidTransferEvent(event(1, 'pending', 'transfer_test_1'));
      await processPlaidTransferEvent(event(2, 'posted', 'transfer_test_1'));
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 40000);
      await processPlaidTransferEvent(event(3, 'settled', 'transfer_test_1'));
      await processPlaidTransferEvent(event(3, 'settled', 'transfer_test_1'));
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 40000);
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 40000);
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM journal_entries WHERE transaction_id=$1', [paymentId])).rows[0].count), 1);
      await processPlaidTransferEvent(event(4, 'returned', 'transfer_test_1'));
      await processPlaidTransferEvent(event(4, 'returned', 'transfer_test_1'));
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 50000);
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 50000);
      assert.equal(Number((await query<{ count: string }>("SELECT count(*) FROM transactions WHERE parent_transaction_id=$1 AND type='PAYMENT_RETURN'", [paymentId])).rows[0].count), 1);
      assert.equal((await query<{ delivery_count: number }>("SELECT delivery_count FROM webhook_events WHERE provider='plaid_transfer' AND external_event_id='4'")).rows[0].delivery_count, 2);

      const earlyReturnId = await reserveOutboundPayment(account.id, bank.id, 3000, 'Early return', randomUUID());
      await query('UPDATE outbound_payments SET plaid_transfer_id=$2 WHERE transaction_id=$1', [earlyReturnId, 'transfer_test_2']);
      await processPlaidTransferEvent(event(5, 'returned', 'transfer_test_2', '30.00'));
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 50000);
      assert.equal(Number((await query<{ count: string }>('SELECT count(*) FROM journal_entries WHERE transaction_id=$1', [earlyReturnId])).rows[0].count), 0);
      const failedId = await reserveOutboundPayment(account.id, bank.id, 2000, 'Failed test', randomUUID());
      await query('UPDATE outbound_payments SET plaid_transfer_id=$2 WHERE transaction_id=$1', [failedId, 'transfer_test_3']);
      await processPlaidTransferEvent(event(6, 'failed', 'transfer_test_3', '20.00'));
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 50000);
      await processPlaidTransferEvent(event(2, 'posted', 'transfer_test_1'));
      assert.equal((await query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state')).rows[0].after_id, '6');

      const rollbackId = await reserveOutboundPayment(account.id, bank.id, 5000, 'Rollback test', randomUUID());
      await query('UPDATE outbound_payments SET plaid_transfer_id=$2 WHERE transaction_id=$1', [rollbackId, 'transfer_test_4']);
      await query("CREATE FUNCTION fail_payment_entry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Test posting failure'; END; $$");
      await query('CREATE TRIGGER fail_payment_entry BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fail_payment_entry()');
      await assert.rejects(processPlaidTransferEvent(event(7, 'settled', 'transfer_test_4', '50.00')));
      assert.equal((await query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state')).rows[0].after_id, '6');
      assert.equal((await query<{ status: string }>('SELECT status FROM transactions WHERE id=$1', [rollbackId])).rows[0].status, 'PENDING');
      await query('DROP TRIGGER fail_payment_entry ON ledger_entries');
      await processPlaidTransferEvent(event(7, 'settled', 'transfer_test_4', '50.00'));
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 45000);

      await query('UPDATE external_bank_accounts SET access_token_encrypted=$2 WHERE id=$1', [bank.id, encryptAccessToken('access-sandbox-fake')]);
      const timeoutKey = randomUUID();
      const timeoutId = await reserveOutboundPayment(account.id, bank.id, 1000, 'Timeout test', timeoutKey);
      await initiatePlaidPayment(timeoutId, { transfer: { authorization: { create: async () => { throw new Error('Network timeout'); } } } } as never);
      assert.equal((await query<{ initiation_state: string }>('SELECT initiation_state FROM outbound_payments WHERE transaction_id=$1', [timeoutId])).rows[0].initiation_state, 'UNKNOWN');
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 44000);
      await initiatePlaidPayment(timeoutId, { transfer: {
        authorization: { create: async (request: { idempotency_key: string }) => { assert.equal(request.idempotency_key, timeoutKey); return { authorization: { id: 'auth_timeout', decision: 'approved' } }; } },
        create: async () => ({ transfer: { id: 'transfer_timeout', status: 'pending' } }),
      } } as never);
      assert.equal((await query<{ plaid_transfer_id: string }>('SELECT plaid_transfer_id FROM outbound_payments WHERE transaction_id=$1', [timeoutId])).rows[0].plaid_transfer_id, 'transfer_timeout');
      await processPlaidTransferEvent(event(8, 'failed', 'transfer_timeout', '10.00'));
      assert.equal(Number((await getAccountBalance(account.id)).available_balance_cents), 45000);
      await processPlaidTransferEvent(event(9, 'posted', 'transfer_test_1'));
      assert.equal((await query<{ provider_status: string }>('SELECT provider_status FROM outbound_payments WHERE transaction_id=$1', [paymentId])).rows[0].provider_status, 'returned');
      assert.equal(Number((await getAccountBalance(account.id)).recorded_balance_cents), 45000);

      const otherBusiness = (await query<{ id: string }>("INSERT INTO businesses(name) VALUES('Other payment test') RETURNING id")).rows[0];
      const otherAccount = await createAccount(otherBusiness.id);
      await settleDeposit((await createDeposit(otherAccount.id, 50000)).id);
      const otherBank = (await query<{ id: string }>("INSERT INTO external_bank_accounts(account_id,plaid_item_id,plaid_account_id,access_token_encrypted,institution_name,account_name,account_type) VALUES($1,'item_other','account_other','v1:test:test:test','Sandbox Bank','Checking','checking') RETURNING id", [otherAccount.id])).rows[0];
      await assert.rejects(reserveOutboundPayment(otherAccount.id, bank.id, 1000, 'Wrong owner', randomUUID()));
      await query("INSERT INTO cards(account_id,stripe_card_id,stripe_cardholder_id,status) VALUES($1,'ic_concurrent','ich_concurrent','ACTIVE')", [otherAccount.id]);
      const cardAuth = { id: 'iauth_concurrent_payment', card: 'ic_concurrent', amount: 0, pending_request: { amount: 45000 }, currency: 'usd', livemode: false, status: 'pending', approved: false, merchant_data: { name: 'Test' }, transactions: [] };
      const concurrent = await Promise.allSettled([reserveOutboundPayment(otherAccount.id, otherBank.id, 10000, 'Concurrent', randomUUID()), decideAuthorization(cardAuth as never)]);
      const paymentWon = concurrent[0].status === 'fulfilled';
      const cardWon = concurrent[1].status === 'fulfilled' && concurrent[1].value === true;
      assert.equal(Number(paymentWon) + Number(cardWon), 1);
      const nets = await query<{ net: string }>("SELECT sum(CASE WHEN e.direction='DEBIT' THEN e.amount_cents ELSE -e.amount_cents END) AS net FROM ledger_entries e JOIN journal_entries j ON j.id=e.journal_id GROUP BY j.id");
      assert.ok(nets.rows.every(row => Number(row.net) === 0));
      console.log('Outbound payment tests passed: reservation, idempotency, ownership, settlement, duplicate events, returns, failures, concurrency, rollback');
    } finally { await pool.end(); }
  } finally {
    await admin.query('SET search_path TO public');
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
