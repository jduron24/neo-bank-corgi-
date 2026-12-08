import { requireOwner, requireUser } from '@/lib/auth';
import { createPlaidLinkToken } from '@/lib/external-bank-accounts';
import { errorResponse } from '@/lib/http';
import { BankError, getAccountForBusiness } from '@/lib/ledger';

export async function POST() {
  try {
    const user = await requireUser();
    const businessId = requireOwner(user);
    if (!(await getAccountForBusiness(businessId))) throw new BankError('Open a business account first', 409);
    return Response.json(await createPlaidLinkToken(user.id));
  } catch (error) { return errorResponse(error); }
}
