import { requireOwner, requireUser } from '@/lib/auth';
import { getExternalBankAccounts } from '@/lib/external-bank-accounts';
import { errorResponse } from '@/lib/http';
import { BankError, getAccountForBusiness } from '@/lib/ledger';
import { connection } from 'next/server';

export async function GET() {
  await connection();
  try {
    const businessId = requireOwner(await requireUser());
    const account = await getAccountForBusiness(businessId);
    if (!account) throw new BankError('Account not found', 404);
    return Response.json(await getExternalBankAccounts(account.id));
  } catch (error) { return errorResponse(error); }
}
