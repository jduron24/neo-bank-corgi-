import { authorizeAccount, requireUser } from '@/lib/auth';
import { errorResponse, requireUuid } from '@/lib/http';
import { BankError, getAccountForBusiness, getTransactionHistory } from '@/lib/ledger';
import { connection } from 'next/server';
export async function GET(request: Request) {
  await connection();
  try {
    const user = await requireUser();
    let accountId = new URL(request.url).searchParams.get('accountId');
    if (!accountId && user.role === 'OWNER' && user.business_id) accountId = (await getAccountForBusiness(user.business_id))?.id ?? null;
    if (!accountId) throw new BankError('Account ID required');
    requireUuid(accountId);
    await authorizeAccount(user, accountId);
    return Response.json(await getTransactionHistory(accountId));
  } catch (error) { return errorResponse(error); }
}
