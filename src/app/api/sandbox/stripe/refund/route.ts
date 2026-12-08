import { ownedPurchase } from '@/lib/sandbox';
import { stripe } from '@/lib/integrations/stripe';
import { errorResponse, jsonObject, requireUuid } from '@/lib/http';
import { BankError, validateCents } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const { purchaseId, amountCents } = await jsonObject(request);
    if (typeof purchaseId !== 'string') throw new BankError('Purchase ID required');
    requireUuid(purchaseId); validateCents(amountCents);
    const purchase = await ownedPurchase(purchaseId);
    if (amountCents > Number(purchase.amount_cents)) throw new BankError('Refund exceeds purchase', 409);
    const original = await stripe().testHelpers.issuing.transactions.refund(purchase.external_id, { refund_amount: amountCents });
    return Response.json({ originalTransactionId: original.id, status: 'requested' });
  } catch (error) { return errorResponse(error); }
}
