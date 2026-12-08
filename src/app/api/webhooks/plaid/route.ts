import { BankError } from '@/lib/ledger';
import { verifyPlaidWebhook } from '@/lib/plaid-webhook-verification';
import { syncPlaidTransferEvents } from '@/lib/plaid-transfer-events';

export async function POST(request: Request) {
  let body: string;
  try {
    body = await request.text();
    if (body.length > 1_000_000) throw new BankError('Webhook body too large', 413);
    await verifyPlaidWebhook(body, request.headers.get('plaid-verification'));
  } catch (error) {
    return Response.json({ error: error instanceof BankError ? error.message : 'Plaid verification failed' }, { status: error instanceof BankError ? error.status : 503 });
  }
  let payload: { webhook_type?: string; webhook_code?: string };
  try { payload = JSON.parse(body); } catch { return Response.json({ error: 'Invalid Plaid webhook JSON' }, { status: 400 }); }
  if (payload.webhook_type !== 'TRANSFER' || payload.webhook_code !== 'TRANSFER_EVENTS_UPDATE') return Response.json({ received: true });
  try { return Response.json({ received: true, ...(await syncPlaidTransferEvents()) }); }
  catch (error) {
    console.error('Plaid event sync failed', error instanceof Error ? error.message : 'Unknown error');
    return Response.json({ error: 'Plaid event sync failed; retry' }, { status: 503 });
  }
}
