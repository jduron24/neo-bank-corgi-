import { requireUser } from '@/lib/auth';
import { BankError } from '@/lib/ledger';
import { errorResponse, jsonObject, requireUuid } from '@/lib/http';
import { reviewDiscrepancy } from '@/lib/reconciliation';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    if (user.role !== 'OPERATIONS') throw new BankError('Operations access required', 403);
    const { id } = await context.params;
    requireUuid(id);
    const { status, notes } = await jsonObject(request);
    if ((status !== 'INVESTIGATING' && status !== 'RESOLVED') || typeof notes !== 'string') throw new BankError('Status and review notes are required');
    return Response.json(await reviewDiscrepancy(id, user.id, status, notes));
  } catch (error) { return errorResponse(error); }
}
