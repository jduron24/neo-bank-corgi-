import { authorizeAccount, requireUser } from '@/lib/auth';
import { errorResponse, requireUuid } from '@/lib/http';
import { getAccountBalance } from '@/lib/ledger';
import { connection } from 'next/server';
export async function GET(_request: Request, context: RouteContext<'/api/accounts/[id]/balance'>) {
  await connection();
  try { const { id } = await context.params; requireUuid(id); await authorizeAccount(await requireUser(), id); return Response.json(await getAccountBalance(id)); }
  catch (error) { return errorResponse(error); }
}
