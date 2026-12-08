import type { PoolClient } from 'pg';
import { query, transaction } from './db';
import { BankError, postJournal, validateCents } from './ledger';
import { plaid } from './integrations/plaid';
import { stripe } from './integrations/stripe';

export type ExternalRecord = {
  provider: 'stripe' | 'plaid'; accountId: string; externalId: string;
  kind: string; amountCents: number; status: string;
};
type InternalRecord = { id: string; account_id: string; provider: string; external_id: string; kind: string; amount_cents: string; status: string };
type Comparison = { provider: 'stripe' | 'plaid'; externalId: string; accountId: string; transactionId: string | null; kind: string; externalAmount: number | null; externalStatus: string | null; internalAmount: number | null; internalStatus: string | null; result: 'MATCHED' | 'MISSING_INTERNAL_TRANSACTION' | 'MISSING_EXTERNAL_TRANSACTION' | 'AMOUNT_MISMATCH' | 'STATUS_MISMATCH' };

function plaidCents(amount: string) {
  if (!/^\d+\.\d{2}$/.test(amount)) throw new BankError('Invalid Plaid transfer amount', 422);
  const [whole, fraction] = amount.split('.');
  const cents = Number(whole) * 100 + Number(fraction);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new BankError('Invalid Plaid transfer amount', 422);
  return cents;
}

export async function collectExternalRecords(): Promise<ExternalRecord[]> {
  const cards = (await query<{ stripe_card_id: string; account_id: string }>('SELECT stripe_card_id,account_id FROM cards')).rows;
  const banks = (await query<{ plaid_account_id: string; account_id: string }>('SELECT plaid_account_id,account_id FROM external_bank_accounts')).rows;
  const records: ExternalRecord[] = [];
  for (const card of cards) {
    const items = await stripe().issuing.transactions.list({ card: card.stripe_card_id, limit: 100 }).autoPagingToArray({ limit: 501 });
    if (items.length > 500) throw new BankError('Stripe comparison exceeds 500 records; narrow the review window', 409);
    for (const item of items) {
      if (item.livemode || item.currency !== 'usd') throw new BankError('Unexpected Stripe transaction mode or currency', 422);
      if (item.type !== 'capture' && item.type !== 'refund') continue;
      records.push({ provider: 'stripe', accountId: card.account_id, externalId: item.id,
        kind: item.type === 'capture' ? 'CARD_PURCHASE' : 'CARD_REFUND', amountCents: Math.abs(item.amount), status: 'COMPLETED' });
    }
  }
  const bankByPlaidId = new Map(banks.map(bank => [bank.plaid_account_id, bank.account_id]));
  if (bankByPlaidId.size !== banks.length) throw new BankError('Plaid account ID maps to multiple internal accounts', 409);
  if (!banks.length) return records;
  for (let offset = 0; offset <= 500; offset += 25) {
    const page = await plaid().transfer.list({ count: 25, offset });
    if (offset === 500 && page.data.length) throw new BankError('Plaid comparison exceeds 500 records; narrow the review window', 409);
    for (const item of page.data) {
      const accountId = item.account_id && bankByPlaidId.get(item.account_id);
      if (!accountId) continue;
      if (item.iso_currency_code !== 'USD' || item.type !== 'credit') throw new BankError('Unexpected Plaid transfer type or currency', 422);
      records.push({ provider: 'plaid', accountId, externalId: item.id, kind: 'OUTBOUND_PAYMENT', amountCents: plaidCents(item.amount), status: item.status });
    }
    if (page.data.length < 25) break;
  }
  return records;
}

async function internalRecords(client: PoolClient): Promise<InternalRecord[]> {
  const cards = await client.query<InternalRecord>(`SELECT id,account_id,provider,external_id,type AS kind,amount_cents,status
    FROM transactions WHERE provider='stripe' AND type IN ('CARD_PURCHASE','CARD_REFUND')`);
  const payments = await client.query<InternalRecord>(`SELECT t.id,t.account_id,'plaid' AS provider,p.plaid_transfer_id AS external_id,
    t.type AS kind,t.amount_cents,t.status FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id
    WHERE p.plaid_transfer_id IS NOT NULL`);
  return [...cards.rows, ...payments.rows];
}

function compare(external: ExternalRecord[], internal: InternalRecord[]): Comparison[] {
  const byExternal = new Map(external.map(item => [`${item.provider}:${item.externalId}`, item]));
  const byInternal = new Map(internal.map(item => [`${item.provider}:${item.external_id}`, item]));
  const results: Comparison[] = [];
  for (const item of external) {
    const match = byInternal.get(`${item.provider}:${item.externalId}`);
    const expected = item.provider === 'plaid' ? ({ pending: 'PENDING', posted: 'PENDING', settled: 'COMPLETED', returned: 'RETURNED', failed: 'FAILED', cancelled: 'CANCELED' } as Record<string, string>)[item.status] : 'COMPLETED';
    const result = !match ? 'MISSING_INTERNAL_TRANSACTION' : match.account_id !== item.accountId || match.kind !== item.kind ? 'STATUS_MISMATCH' : Number(match.amount_cents) !== item.amountCents ? 'AMOUNT_MISMATCH' : expected && match.status !== expected ? 'STATUS_MISMATCH' : 'MATCHED';
    results.push({ provider: item.provider, externalId: item.externalId, accountId: item.accountId, transactionId: match?.account_id === item.accountId ? match.id : null, kind: item.kind,
      externalAmount: item.amountCents, externalStatus: item.status, internalAmount: match ? Number(match.amount_cents) : null, internalStatus: match?.status ?? null, result });
  }
  for (const item of internal) {
    if (byExternal.has(`${item.provider}:${item.external_id}`)) continue;
    results.push({ provider: item.provider as 'stripe' | 'plaid', externalId: item.external_id, accountId: item.account_id, transactionId: item.id, kind: item.kind,
      externalAmount: null, externalStatus: null, internalAmount: Number(item.amount_cents), internalStatus: item.status, result: 'MISSING_EXTERNAL_TRANSACTION' });
  }
  return results;
}

export async function runReconciliation(reviewerId: string, collect: () => Promise<ExternalRecord[]> = collectExternalRecords) {
  const run = (await query<{ id: string }>('INSERT INTO reconciliation_runs(initiated_by) VALUES($1) RETURNING id', [reviewerId])).rows[0];
  try {
    const external = await collect();
    if (new Set(external.map(item => `${item.provider}:${item.externalId}`)).size !== external.length) throw new BankError('Provider returned duplicate record IDs', 422);
    if (external.some(item => !Number.isSafeInteger(item.amountCents) || item.amountCents <= 0)) throw new BankError('Provider returned an invalid amount', 422);
    return await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(841639027)');
      const comparisons = compare(external, await internalRecords(client));
      let discrepancies = 0;
      for (const item of comparisons) {
        await client.query(`INSERT INTO reconciliation_records(run_id,provider,external_id,account_id,transaction_id,record_type,external_amount_cents,external_status,internal_amount_cents,internal_status,result)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [run.id, item.provider, item.externalId, item.accountId, item.transactionId, item.kind, item.externalAmount, item.externalStatus, item.internalAmount, item.internalStatus, item.result]);
        if (item.result === 'MATCHED') continue;
        discrepancies++;
        await client.query(`INSERT INTO discrepancies(account_id,transaction_id,provider,external_id,type,internal_amount_cents,external_amount_cents,reconciliation_run_id)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE NOT EXISTS
          (SELECT 1 FROM discrepancies WHERE provider=$3 AND external_id=$4 AND type=$5 AND (status='OPEN' OR status='INVESTIGATING' OR correction_transaction_id IS NOT NULL))`,
          [item.accountId, item.transactionId, item.provider, item.externalId, item.result, item.internalAmount, item.externalAmount, run.id]);
      }
      const totals = { stripeRecords: external.filter(item => item.provider === 'stripe').length, plaidRecords: external.filter(item => item.provider === 'plaid').length,
        matchedRecords: comparisons.length - discrepancies, discrepancyRecords: discrepancies };
      await client.query(`UPDATE reconciliation_runs SET status='COMPLETED',stripe_records=$2,plaid_records=$3,matched_records=$4,discrepancy_records=$5,completed_at=now() WHERE id=$1`,
        [run.id, totals.stripeRecords, totals.plaidRecords, totals.matchedRecords, totals.discrepancyRecords]);
      return { id: run.id, ...totals };
    });
  } catch (error) {
    console.error('Reconciliation failed', error instanceof Error ? error.message : 'Unknown error');
    await query("UPDATE reconciliation_runs SET status='FAILED',error_message='Provider comparison failed; check server logs',completed_at=now() WHERE id=$1", [run.id]);
    throw error;
  }
}

export async function getReconciliationView() {
  const runs = (await query('SELECT r.*,u.name AS reviewer_name FROM reconciliation_runs r JOIN users u ON u.id=r.initiated_by ORDER BY r.started_at DESC LIMIT 20')).rows;
  const discrepancies = (await query(`SELECT d.*,u.name AS reviewer_name,c.type AS correction_type,c.amount_cents AS correction_amount_cents,
    rr.record_type,rr.external_status,rr.internal_status,rr.checked_at
    FROM discrepancies d LEFT JOIN users u ON u.id=d.resolved_by LEFT JOIN transactions c ON c.id=d.correction_transaction_id
    LEFT JOIN LATERAL (SELECT record_type,external_status,internal_status,checked_at FROM reconciliation_records
      WHERE provider=d.provider AND external_id=d.external_id ORDER BY checked_at DESC LIMIT 1) rr ON true
    ORDER BY CASE d.status WHEN 'OPEN' THEN 0 WHEN 'INVESTIGATING' THEN 1 ELSE 2 END,d.created_at DESC LIMIT 100`)).rows;
  const entries = (await query(`SELECT j.transaction_id,j.posting_key,la.code,le.direction,le.amount_cents
    FROM journal_entries j JOIN ledger_entries le ON le.journal_id=j.id JOIN ledger_accounts la ON la.id=le.ledger_account_id
    WHERE j.transaction_id IN (SELECT transaction_id FROM discrepancies WHERE transaction_id IS NOT NULL
      UNION SELECT correction_transaction_id FROM discrepancies WHERE correction_transaction_id IS NOT NULL)
    ORDER BY j.created_at DESC,le.direction LIMIT 400`)).rows;
  return { runs, discrepancies, entries };
}

export async function reviewDiscrepancy(id: string, reviewerId: string, status: 'INVESTIGATING' | 'RESOLVED', notes: string) {
  if (notes.trim().length < 8 || notes.length > 1000) throw new BankError('Review notes must be 8–1000 characters');
  const result = await query(`UPDATE discrepancies SET status=$2,resolution_notes=$3,resolved_by=$4,
    resolved_at=CASE WHEN $2='RESOLVED' THEN now() ELSE NULL END WHERE id=$1 AND correction_transaction_id IS NULL RETURNING id,status`, [id, status, notes.trim(), reviewerId]);
  if (!result.rowCount) throw new BankError('Discrepancy not found', 404);
  return result.rows[0];
}

export async function postReconciliationCorrection(id: string, reviewerId: string, direction: 'INCREASE' | 'DECREASE', amountCents: number, notes: string) {
  validateCents(amountCents);
  if (direction !== 'INCREASE' && direction !== 'DECREASE') throw new BankError('Correction direction is required');
  if (notes.trim().length < 8 || notes.length > 1000) throw new BankError('Correction notes must be 8–1000 characters');
  return transaction(async client => {
    const reference = (await client.query<{ account_id: string }>('SELECT account_id FROM discrepancies WHERE id=$1', [id])).rows[0];
    if (!reference) throw new BankError('Discrepancy not found', 404);
    const account = (await client.query<{ status: string }>('SELECT status FROM accounts WHERE id=$1 FOR UPDATE', [reference.account_id])).rows[0];
    if (account?.status !== 'ACTIVE') throw new BankError('Active account required', 409);
    const discrepancy = (await client.query<{ correction_transaction_id: string | null; type: string }>('SELECT correction_transaction_id,type FROM discrepancies WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (discrepancy.correction_transaction_id) return { transactionId: discrepancy.correction_transaction_id, alreadyPosted: true };
    if (discrepancy.type === 'STATUS_MISMATCH') throw new BankError('Resolve status differences through provider event sync or review notes', 409);
    if (direction === 'DECREASE') {
      const balance = (await client.query<{ available_balance_cents: string }>('SELECT available_balance_cents FROM account_balances WHERE account_id=$1', [reference.account_id])).rows[0];
      if (Number(balance.available_balance_cents) < amountCents) throw new BankError('Correction exceeds available funds', 409);
    }
    const created = (await client.query<{ id: string }>(`INSERT INTO transactions(account_id,type,status,amount_cents,provider,external_id,description,settled_at)
      VALUES($1,'ADJUSTMENT','COMPLETED',$2,'reconciliation',$3,$4,now()) RETURNING id`, [reference.account_id, amountCents, id, notes.trim()])).rows[0];
    await postJournal(client, reference.account_id, created.id, `reconciliation:${id}:correction`, direction === 'INCREASE' ? [
      { ledgerCode: 'CASH', direction: 'DEBIT', amountCents }, { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'CREDIT', amountCents },
    ] : [
      { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'DEBIT', amountCents }, { ledgerCode: 'CASH', direction: 'CREDIT', amountCents },
    ]);
    await client.query("UPDATE discrepancies SET status='RESOLVED',resolution_notes=$2,resolved_by=$3,resolved_at=now(),correction_transaction_id=$4 WHERE id=$1", [id, notes.trim(), reviewerId, created.id]);
    return { transactionId: created.id, alreadyPosted: false };
  });
}
