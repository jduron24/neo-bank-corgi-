import { requireUser } from '@/lib/auth';
import { errorResponse } from '@/lib/http';
import { BankError } from '@/lib/ledger';
import { syncPlaidTransferEvents } from '@/lib/plaid-transfer-events';

export async function POST() {
  try {
    if ((await requireUser()).role !== 'OPERATIONS') throw new BankError('Operations access required', 403);
    return Response.json(await syncPlaidTransferEvents());
  } catch (error) { return errorResponse(error); }
}
