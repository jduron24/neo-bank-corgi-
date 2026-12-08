import { requireOwner, requireUser } from '@/lib/auth';
import { exchangeAndConnectBankAccount } from '@/lib/external-bank-accounts';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError, getAccountForBusiness } from '@/lib/ledger';

export async function POST(request: Request) {
  try {
    const businessId = requireOwner(await requireUser());
    const account = await getAccountForBusiness(businessId);
    if (!account) throw new BankError('Open a business account first', 409);
    const { publicToken, plaidAccountId } = await jsonObject(request);
    if (typeof publicToken !== 'string' || typeof plaidAccountId !== 'string') throw new BankError('Public token and selected account ID are required');
    return Response.json(await exchangeAndConnectBankAccount(account.id, publicToken, plaidAccountId), { status: 201 });
  } catch (error) { return errorResponse(error); }
}
