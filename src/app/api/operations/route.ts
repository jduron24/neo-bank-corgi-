import { requireUser } from '@/lib/auth';
import { query } from '@/lib/db';
import { errorResponse } from '@/lib/http';
import { BankError } from '@/lib/ledger';
import { connection } from 'next/server';
export async function GET() {
  await connection();
  try {
    if ((await requireUser()).role !== 'OPERATIONS') throw new BankError('Operations access required', 403);
    const accounts = (await query(`SELECT a.id,a.business_id,b.name AS business_name,a.name,a.currency,a.status,a.created_at,ab.recorded_balance_cents,ab.available_balance_cents,ab.pending_inbound_cents FROM accounts a JOIN businesses b ON b.id=a.business_id JOIN account_balances ab ON ab.account_id=a.id ORDER BY a.created_at DESC`)).rows;
    const transactions = (await query(`SELECT t.*,a.business_id,h.stripe_authorization_id FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN authorization_holds h ON h.id=t.authorization_id ORDER BY t.created_at DESC`)).rows;
    const journals = (await query(`SELECT j.id,j.account_id,j.transaction_id,j.posting_key,j.created_at,le.id AS entry_id,le.direction,le.amount_cents,la.code AS ledger_code FROM journal_entries j JOIN ledger_entries le ON le.journal_id=j.id JOIN ledger_accounts la ON la.id=le.ledger_account_id ORDER BY j.created_at DESC,le.direction`)).rows;
    const holds = (await query(`SELECT * FROM authorization_holds ORDER BY created_at DESC`)).rows;
    const events = (await query(`SELECT external_event_id,event_type,status,delivery_count,error_message,received_at,processed_at,payload->'data'->'object'->>'id' AS external_object_id FROM webhook_events WHERE provider='stripe' ORDER BY received_at DESC`)).rows;
    const payments = (await query(`SELECT p.transaction_id AS id,p.plaid_transfer_id,p.plaid_authorization_id,p.provider_status,p.initiation_state,p.failure_reason,p.last_event_id,
      t.status,t.amount_cents,t.description,t.created_at,t.settled_at,b.institution_name,b.account_name,b.account_mask
      FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id JOIN external_bank_accounts b ON b.id=p.recipient_bank_account_id ORDER BY t.created_at DESC`)).rows;
    const plaidEvents = (await query(`SELECT external_event_id,event_type,status,delivery_count,error_message,received_at,processed_at,
      payload->>'transfer_id' AS transfer_id,payload->'failure_reason'->>'ach_return_code' AS return_code
      FROM webhook_events WHERE provider='plaid_transfer' ORDER BY external_event_id::bigint DESC`)).rows;
    const cursor = (await query('SELECT after_id,updated_at FROM plaid_transfer_sync_state WHERE singleton=true')).rows[0];
    const discrepancies = (await query("SELECT account_id,transaction_id,external_id,type,status,created_at FROM discrepancies WHERE provider='plaid' ORDER BY created_at DESC")).rows;
    return Response.json({ accounts, transactions, journals, holds, events, payments, plaidEvents, cursor, discrepancies });
  } catch (error) { return errorResponse(error); }
}
