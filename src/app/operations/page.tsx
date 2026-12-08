import { currentUser } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { query } from '@/lib/db';
import Operations from './review';
import { Suspense } from 'react';
import { OperationsSkeleton } from '../loading-screens';
export const instant = false;
export default function OperationsPage() {
  return <Suspense fallback={<OperationsSkeleton />}><OperationsContent /></Suspense>;
}

async function OperationsContent() {
  const user = await currentUser();
  if (!user || user.role !== 'OPERATIONS') redirect('/');
  const accounts = (await query(`SELECT a.id,b.name AS business_name,a.name,a.status,a.currency,a.created_at,ab.recorded_balance_cents,ab.pending_inbound_cents FROM accounts a JOIN businesses b ON b.id=a.business_id JOIN account_balances ab ON ab.account_id=a.id ORDER BY a.created_at DESC`)).rows;
  const transactions = (await query(`SELECT t.*,h.stripe_authorization_id FROM transactions t LEFT JOIN authorization_holds h ON h.id=t.authorization_id ORDER BY t.created_at DESC`)).rows;
  const entries = (await query(`SELECT j.id AS journal_id,j.transaction_id,j.posting_key,j.created_at,le.direction,le.amount_cents,la.code FROM journal_entries j JOIN ledger_entries le ON le.journal_id=j.id JOIN ledger_accounts la ON la.id=le.ledger_account_id ORDER BY j.created_at DESC,le.direction`)).rows;
  const holds = (await query(`SELECT h.id,h.account_id,h.stripe_authorization_id,h.status,h.authorized_amount_cents,h.remaining_hold_cents,h.captured_amount_cents,h.created_at,h.closed_at FROM authorization_holds h ORDER BY h.created_at DESC LIMIT 100`)).rows;
  const events = (await query(`SELECT external_event_id,event_type,status,delivery_count,error_message,received_at,processed_at,payload->'data'->'object'->>'id' AS external_object_id FROM webhook_events WHERE provider='stripe' ORDER BY received_at DESC LIMIT 100`)).rows;
  const payments = (await query(`SELECT p.transaction_id AS id,p.plaid_transfer_id,p.plaid_authorization_id,p.provider_status,p.initiation_state,p.failure_reason,p.last_event_id,
    t.status,t.amount_cents,t.description,t.created_at,t.settled_at,b.institution_name,b.account_name,b.account_mask
    FROM outbound_payments p JOIN transactions t ON t.id=p.transaction_id JOIN external_bank_accounts b ON b.id=p.recipient_bank_account_id ORDER BY t.created_at DESC LIMIT 100`)).rows;
  const plaidEvents = (await query(`SELECT external_event_id,event_type,status,delivery_count,error_message,received_at,processed_at,
    payload->>'transfer_id' AS transfer_id,payload->'failure_reason'->>'ach_return_code' AS return_code
    FROM webhook_events WHERE provider='plaid_transfer' ORDER BY external_event_id::bigint DESC LIMIT 100`)).rows;
  const cursor = (await query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state WHERE singleton=true')).rows[0];
  return <Operations accounts={accounts} transactions={transactions} entries={entries} holds={holds} events={events} payments={payments} plaidEvents={plaidEvents} cursor={cursor?.after_id ?? '0'} />;
}
