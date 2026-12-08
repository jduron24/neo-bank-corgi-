import { requireOwner, requireUser } from '@/lib/auth';
import { errorResponse, jsonObject, requireUuid } from '@/lib/http';
import { BankError, createDeposit, getAccountForBusiness } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const businessId = requireOwner(await requireUser());
    const body = await jsonObject(request);
    const account = await getAccountForBusiness(businessId);
    if (!account) throw new BankError('Open an account first', 409);
    if (body.accountId !== undefined) { if (typeof body.accountId !== 'string') throw new BankError('Invalid account'); requireUuid(body.accountId); if (body.accountId !== account.id) throw new BankError('Account not found', 404); }
    return Response.json(await createDeposit(account.id, body.amountCents as number), { status: 201 });
  } catch (error) { return errorResponse(error); }
}
