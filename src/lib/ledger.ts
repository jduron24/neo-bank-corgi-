import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query, transaction } from './db';

export type Account = { id: string; business_id: string; name: string; currency: string; status: string; created_at: Date };
export type BankTransaction = { id: string; account_id: string; parent_transaction_id: string | null; type: string; status: string; amount_cents: string; currency: string; description: string | null; provider: string; external_id: string; created_at: Date; settled_at: Date | null };
export type Balance = { account_id: string; currency: string; recorded_balance_cents: string; available_balance_cents: string; pending_inbound_cents: string; card_hold_cents: string; pending_outbound_cents: string };

export class BankError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function createAccount(businessId: string): Promise<Account> {
  return transaction(async client => {
    const business = await client.query('SELECT id FROM businesses WHERE id=$1 AND status=$2 FOR UPDATE', [businessId, 'ACTIVE']);
    if (!business.rowCount) throw new BankError('Active business not found', 404);
    const existing = await client.query<Account>('SELECT * FROM accounts WHERE business_id=$1', [businessId]);
    if (existing.rows[0]) return existing.rows[0];
    const created = await client.query<Account>("INSERT INTO accounts(business_id,name,currency,status) VALUES($1,'Business checking','USD','ACTIVE') RETURNING *", [businessId]);
    return created.rows[0];
  });
}

export async function getAccountForBusiness(businessId: string) {
  return (await query<Account>('SELECT * FROM accounts WHERE business_id=$1', [businessId])).rows[0] ?? null;
}

export async function getAccountBalance(accountId: string): Promise<Balance> {
  const balance = (await query<Balance>('SELECT * FROM account_balances WHERE account_id=$1', [accountId])).rows[0];
  if (!balance) throw new BankError('Account not found', 404);
  return balance;
}

export function validateCents(amount: unknown): asserts amount is number {
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) throw new BankError('Amount must be a positive integer number of cents');
}

export async function createDeposit(accountId: string, amountCents: number): Promise<BankTransaction> {
  validateCents(amountCents);
  return transaction(async client => {
    const account = await client.query<Account>('SELECT * FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    if (!account.rows[0] || account.rows[0].status !== 'ACTIVE') throw new BankError('Active account not found', 404);
    const result = await client.query<BankTransaction>("INSERT INTO transactions(account_id,type,status,amount_cents,currency,provider,external_id,description) VALUES($1,'DEPOSIT','PENDING',$2,'USD','simulated',$3,'Incoming deposit') RETURNING *", [accountId, amountCents, randomUUID()]);
    return result.rows[0];
  });
}

export type Posting = { ledgerCode: 'CASH' | 'CUSTOMER_DEPOSITS' | 'PENDING_CUSTOMER_FUNDS'; direction: 'DEBIT' | 'CREDIT'; amountCents: number };
export async function postJournal(client: PoolClient, accountId: string, transactionId: string, postingKey: string, postings: Posting[]) {
  const account = await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
  if (!account.rowCount) throw new BankError('Account not found', 404);
  if (postings.length < 2 || postings.some(p => !Number.isSafeInteger(p.amountCents) || p.amountCents <= 0)) throw new BankError('Invalid journal entries');
  const debit = postings.filter(p => p.direction === 'DEBIT').reduce((n, p) => n + p.amountCents, 0);
  const credit = postings.filter(p => p.direction === 'CREDIT').reduce((n, p) => n + p.amountCents, 0);
  if (!Number.isSafeInteger(debit) || debit !== credit || debit === 0) throw new BankError('Journal debits and credits must match');
  const existing = await client.query<{ id: string }>('SELECT id FROM journal_entries WHERE posting_key=$1', [postingKey]);
  if (existing.rows[0]) return existing.rows[0].id;
  const accounts = await client.query<{ id: string; code: string }>('SELECT id,code FROM ledger_accounts WHERE account_id=$1', [accountId]);
  const codes = new Map(accounts.rows.map(a => [a.code, a.id]));
  if (postings.some(p => !codes.has(p.ledgerCode))) throw new BankError('Required ledger account missing');
  const journal = await client.query<{ id: string }>('INSERT INTO journal_entries(account_id,transaction_id,posting_key) VALUES($1,$2,$3) RETURNING id', [accountId, transactionId, postingKey]);
  for (const posting of postings) {
    await client.query('INSERT INTO ledger_entries(account_id,journal_id,ledger_account_id,direction,amount_cents) VALUES($1,$2,$3,$4,$5)', [accountId, journal.rows[0].id, codes.get(posting.ledgerCode), posting.direction, posting.amountCents]);
  }
  return journal.rows[0].id;
}

export async function settleDeposit(transactionId: string): Promise<BankTransaction> {
  return transaction(async client => {
    // Read the account id first, then acquire locks in account -> transaction order.
    const reference = await client.query<BankTransaction>('SELECT * FROM transactions WHERE id=$1 AND type=$2', [transactionId, 'DEPOSIT']);
    if (!reference.rows[0]) throw new BankError('Deposit not found', 404);
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [reference.rows[0].account_id]);
    const locked = await client.query<BankTransaction>('SELECT * FROM transactions WHERE id=$1 FOR UPDATE', [transactionId]);
    const deposit = locked.rows[0];
    if (deposit.status === 'COMPLETED') return deposit;
    if (deposit.status !== 'PENDING') throw new BankError('Deposit cannot be settled in its current state', 409);
    const amount = Number(deposit.amount_cents);
    await postJournal(client, deposit.account_id, deposit.id, `simulated:deposit:${deposit.id}:settlement`, [
      { ledgerCode: 'CASH', direction: 'DEBIT', amountCents: amount },
      { ledgerCode: 'CUSTOMER_DEPOSITS', direction: 'CREDIT', amountCents: amount },
    ]);
    const updated = await client.query<BankTransaction>("UPDATE transactions SET status='COMPLETED',settled_at=now() WHERE id=$1 RETURNING *", [transactionId]);
    return updated.rows[0];
  });
}

export async function getTransactionHistory(accountId: string) {
  return (await query<BankTransaction>('SELECT * FROM transactions WHERE account_id=$1 ORDER BY created_at DESC,id DESC', [accountId])).rows;
}
