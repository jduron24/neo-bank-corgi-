import { requireUser } from '@/lib/auth';
import { errorResponse, jsonObject, requireUuid } from '@/lib/http';
import { BankError } from '@/lib/ledger';
import { getPayment } from '@/lib/payments';
import { syncPlaidTransferEvents } from '@/lib/plaid-transfer-events';
import { plaid } from '@/lib/integrations/plaid';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if ((await requireUser()).role !== 'OPERATIONS' || process.env.PLAID_SANDBOX_ENABLED !== 'true' || process.env.PLAID_ENV !== 'sandbox') throw new BankError('Sandbox operations access required', 403);
    const { id } = await context.params;
    requireUuid(id);
    const { eventType } = await jsonObject(request);
    if (eventType !== 'posted' && eventType !== 'settled' && eventType !== 'returned' && eventType !== 'failed') throw new BankError('Unsupported sandbox event type');
    const payment = await getPayment(id);
    if (!payment.plaid_transfer_id) throw new BankError('Plaid transfer has not been created', 409);
    await plaid().sandbox.simulateTransfer({ transfer_id: payment.plaid_transfer_id, event_type: eventType });
    return Response.json({ simulated: eventType, paymentId: id, sync: await syncPlaidTransferEvents() });
  } catch (error) { return errorResponse(error); }
}
