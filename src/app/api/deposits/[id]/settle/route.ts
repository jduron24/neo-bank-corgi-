import { requireSettlementAccess, requireUser } from '@/lib/auth';
import { errorResponse, requireUuid } from '@/lib/http';
import { settleDeposit } from '@/lib/ledger';
export async function POST(_request: Request, context: RouteContext<'/api/deposits/[id]/settle'>) {
  try { const { id } = await context.params; requireUuid(id); requireSettlementAccess(await requireUser()); return Response.json(await settleDeposit(id)); }
  catch (error) { return errorResponse(error); }
}
