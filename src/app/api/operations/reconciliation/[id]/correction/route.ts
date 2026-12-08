import { requireUser } from '@/lib/auth';
import { BankError } from '@/lib/ledger';
import { errorResponse, jsonObject, requireUuid } from '@/lib/http';
import { postReconciliationCorrection } from '@/lib/reconciliation';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    if (user.role !== 'OPERATIONS') throw new BankError('Operations access required', 403);
    const { id } = await context.params;
    requireUuid(id);
    const { direction, amountCents, notes, acknowledged } = await jsonObject(request);
    if ((direction !== 'INCREASE' && direction !== 'DECREASE') || typeof notes !== 'string' || acknowledged !== true) throw new BankError('Correction direction, review acknowledgment, and notes are required');
    return Response.json(await postReconciliationCorrection(id, user.id, direction, amountCents as number, notes));
  } catch (error) { return errorResponse(error); }
}
