import type { Plaid } from 'plaid';
import { query, transaction } from './db';
import { BankError } from './ledger';
import { plaid } from './integrations/plaid';
import { postOutboundReturn, postOutboundSettlement } from './payments';

function eventCents(value: string | undefined) {
  if (!value || !/^\d+\.\d{2}$/.test(value)) throw new BankError('Invalid Plaid transfer amount', 422);
  const [whole, fraction] = value.split('.');
  const cents = Number(whole) * 100 + Number(fraction);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new BankError('Invalid Plaid transfer amount', 422);
  return cents;
}

export async function processPlaidTransferEvent(event: Plaid.TransferEvent, hintedPaymentId?: string) {
  try {
    await transaction(async client => {
      const state = (await client.query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state WHERE singleton=true FOR UPDATE')).rows[0];
      await client.query(`INSERT INTO webhook_events(provider,external_event_id,event_type,payload,status)
        VALUES('plaid_transfer',$1,$2,$3::jsonb,'RECEIVED')
        ON CONFLICT(provider,external_event_id) DO UPDATE SET delivery_count=webhook_events.delivery_count+1`,
      [String(event.event_id), event.event_type, JSON.stringify(event)]);
      if (event.event_id <= Number(state.after_id)) {
        await client.query("UPDATE webhook_events SET status='PROCESSED',processed_at=coalesce(processed_at,now()) WHERE provider='plaid_transfer' AND external_event_id=$1", [String(event.event_id)]);
        return;
      }

      const reference = (await client.query<{ transaction_id: string; account_id: string }>(
        'SELECT transaction_id,account_id FROM outbound_payments WHERE plaid_transfer_id=$1 OR transaction_id::text=$2',
        [event.transfer_id, hintedPaymentId ?? ''])).rows[0];
      let note: string | null = null;
      if (!reference) {
        if (event.transfer_id) throw new BankError(`Unmatched Plaid transfer ${event.transfer_id} requires investigation`, 409);
        note = 'Ignored Plaid event without a transfer ID';
      } else {
        await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [reference.account_id]);
        const payment = (await client.query<{ transaction_id: string; plaid_transfer_id: string | null; last_event_id: string }>(
          'SELECT transaction_id,plaid_transfer_id,last_event_id FROM outbound_payments WHERE transaction_id=$1 FOR UPDATE', [reference.transaction_id])).rows[0];
        const original = (await client.query<{ status: string; amount_cents: string }>('SELECT status,amount_cents FROM transactions WHERE id=$1 FOR UPDATE', [reference.transaction_id])).rows[0];
        if (payment.plaid_transfer_id && payment.plaid_transfer_id !== event.transfer_id) throw new BankError('Plaid transfer ID does not match payment', 409);
        if (!payment.plaid_transfer_id) await client.query('UPDATE outbound_payments SET plaid_transfer_id=$2 WHERE transaction_id=$1', [reference.transaction_id, event.transfer_id]);
        if (event.event_id > Number(payment.last_event_id)) {
          const relevant = ['pending', 'posted', 'settled', 'returned', 'failed', 'cancelled'].includes(event.event_type);
          if (relevant) {
            if (event.transfer_amount && eventCents(event.transfer_amount) !== Number(original.amount_cents)) throw new BankError('Plaid transfer amount mismatch', 409);
            const terminal = ['RETURNED', 'FAILED', 'CANCELED'].includes(original.status);
            const staleProgress = (event.event_type === 'pending' || event.event_type === 'posted') && original.status !== 'PENDING';
            const staleTerminal = terminal && !(original.status === 'RETURNED' && event.event_type === 'returned') &&
              !(original.status === 'FAILED' && event.event_type === 'failed') && !(original.status === 'CANCELED' && event.event_type === 'cancelled');
            if (staleProgress || staleTerminal) {
              note = `Ignored stale ${event.event_type} event after ${original.status}`;
              await client.query('UPDATE outbound_payments SET last_event_id=$2,updated_at=now() WHERE transaction_id=$1', [reference.transaction_id, event.event_id]);
            } else {
            const reason = event.failure_reason?.ach_return_code || event.failure_reason?.failure_code || event.failure_reason?.description || null;
            if (event.event_type === 'settled' && original.status === 'PENDING') {
              await postOutboundSettlement(client, reference.transaction_id, reference.account_id, Number(original.amount_cents));
            } else if (event.event_type === 'returned') {
              if (original.status === 'COMPLETED') await postOutboundReturn(client, reference.transaction_id, reference.account_id, event.transfer_id, Number(original.amount_cents));
              else if (original.status === 'PENDING') await client.query("UPDATE transactions SET status='RETURNED' WHERE id=$1", [reference.transaction_id]);
            } else if (event.event_type === 'failed' || event.event_type === 'cancelled') {
              if (original.status === 'PENDING') await client.query('UPDATE transactions SET status=$2 WHERE id=$1', [reference.transaction_id, event.event_type === 'failed' ? 'FAILED' : 'CANCELED']);
              else if (original.status === 'COMPLETED') throw new BankError('Failed or cancelled event after settlement requires investigation', 409);
            }
            await client.query(`UPDATE outbound_payments SET provider_status=$2,failure_reason=coalesce($3,failure_reason),last_event_id=$4,
              initiation_state=CASE WHEN initiation_state='UNKNOWN' THEN 'SUBMITTED' ELSE initiation_state END,updated_at=now() WHERE transaction_id=$1`,
            [reference.transaction_id, event.event_type, reason, event.event_id]);
            }
          } else {
            note = `Ignored non-payment event ${event.event_type}`;
          }
        }
      }
      await client.query("UPDATE webhook_events SET status='PROCESSED',processed_at=now(),error_message=$2 WHERE provider='plaid_transfer' AND external_event_id=$1", [String(event.event_id), note]);
      await client.query('UPDATE plaid_transfer_sync_state SET after_id=$1,updated_at=now() WHERE singleton=true', [event.event_id]);
    });
  } catch (error) {
    await query(`INSERT INTO webhook_events(provider,external_event_id,event_type,payload,status,error_message)
      VALUES('plaid_transfer',$1,$2,$3::jsonb,'FAILED',$4)
      ON CONFLICT(provider,external_event_id) DO UPDATE SET status='FAILED',delivery_count=webhook_events.delivery_count+1,error_message=EXCLUDED.error_message`,
    [String(event.event_id), event.event_type, JSON.stringify(event), error instanceof Error ? error.message.slice(0, 500) : 'Unknown event error']);
    if (event.transfer_id && error instanceof BankError && /mismatch|requires investigation/.test(error.message)) {
      const found = (await query<{ account_id: string; transaction_id: string }>('SELECT account_id,transaction_id FROM outbound_payments WHERE plaid_transfer_id=$1', [event.transfer_id])).rows[0];
      if (found) {
        const type = error.message.includes('amount') ? 'AMOUNT_MISMATCH' : 'STATUS_MISMATCH';
        await query(`INSERT INTO discrepancies(account_id,transaction_id,provider,external_id,type)
          SELECT $1,$2,'plaid',$3,$4 WHERE NOT EXISTS
          (SELECT 1 FROM discrepancies WHERE provider='plaid' AND external_id=$3 AND type=$4 AND status='OPEN')`, [found.account_id, found.transaction_id, event.transfer_id, type]);
      }
    }
    throw error;
  }
}

export async function syncPlaidTransferEvents(maxPages = 10) {
  let processed = 0;
  for (let page = 0; page < maxPages; page++) {
    const state = (await query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state WHERE singleton=true')).rows[0];
    const response = await plaid().transfer.event.sync({ after_id: Number(state.after_id), count: 100 });
    for (const event of response.transfer_events) {
      let hintedPaymentId: string | undefined;
      if (event.transfer_id) {
        const known = await query('SELECT transaction_id FROM outbound_payments WHERE plaid_transfer_id=$1', [event.transfer_id]);
        if (!known.rowCount) {
          try {
            const transfer = await plaid().transfer.get({ transfer_id: event.transfer_id });
            const candidate = transfer.transfer.metadata?.internal_payment_id;
            if (typeof candidate === 'string') hintedPaymentId = candidate;
          } catch { /* Unknown external transfer is recorded for operations review. */ }
        }
      }
      await processPlaidTransferEvent(event, hintedPaymentId);
      processed++;
    }
    if (!response.has_more) return { processed, afterId: Number((await query<{ after_id: string }>('SELECT after_id FROM plaid_transfer_sync_state WHERE singleton=true')).rows[0].after_id) };
  }
  return { processed, hasMore: true };
}
