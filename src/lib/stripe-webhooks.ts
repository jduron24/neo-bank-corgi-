import type Stripe from 'stripe';
import { query, transaction } from './db';
import { BankError } from './ledger';
import { decideAuthorization, postIssuingTransaction, reconcileAuthorization, syncCard } from './issuing-ledger';

export async function storeDelivery(event: Stripe.Event) {
  await query(`INSERT INTO webhook_events(provider,external_event_id,event_type,payload,status) VALUES('stripe',$1,$2,$3::jsonb,'RECEIVED')
    ON CONFLICT(provider,external_event_id) DO UPDATE SET delivery_count=webhook_events.delivery_count+1`, [event.id, event.type, JSON.stringify(event)]);
}
async function failDelivery(id: string, error: unknown) {
  await query("UPDATE webhook_events SET status='FAILED',error_message=$2 WHERE provider='stripe' AND external_event_id=$1 AND status<>'PROCESSED'", [id, error instanceof Error ? error.message.slice(0, 1000) : 'Unknown error']);
}
export async function processStripeEvent(event: Stripe.Event): Promise<{ approved?: boolean }> {
  await storeDelivery(event);
  if (event.type === 'issuing_authorization.request') {
    try {
      const approved = await decideAuthorization(event.data.object as Stripe.Issuing.Authorization);
      await query("UPDATE webhook_events SET status='PROCESSED',processed_at=now(),error_message=NULL WHERE provider='stripe' AND external_event_id=$1", [event.id]);
      return { approved };
    } catch (error) {
      await failDelivery(event.id, error);
      // Fail closed. Stripe requires a synchronous decision, and the account
      // must never be authorized if a database reservation did not commit.
      return { approved: false };
    }
  }
  try {
    await transaction(async client => {
      const delivery = await client.query<{ status: string }>("SELECT status FROM webhook_events WHERE provider='stripe' AND external_event_id=$1 FOR UPDATE", [event.id]);
      if (delivery.rows[0]?.status === 'PROCESSED') return;
      switch (event.type) {
        case 'issuing_authorization.created':
        case 'issuing_authorization.updated':
          await reconcileAuthorization(event.data.object as Stripe.Issuing.Authorization, client); break;
        case 'issuing_transaction.created':
          await postIssuingTransaction(event.data.object as Stripe.Issuing.Transaction, client); break;
        case 'issuing_card.updated':
          await syncCard(event.data.object as Stripe.Issuing.Card, client); break;
      }
      await client.query("UPDATE webhook_events SET status='PROCESSED',processed_at=now(),error_message=NULL WHERE provider='stripe' AND external_event_id=$1", [event.id]);
    });
    return {};
  } catch (error) {
    await failDelivery(event.id, error);
    throw error;
  }
}
export function verifyEventMode(event: Stripe.Event) {
  if (event.livemode || (event.data.object as { livemode?: boolean }).livemode) throw new BankError('Live-mode event rejected', 400);
}
