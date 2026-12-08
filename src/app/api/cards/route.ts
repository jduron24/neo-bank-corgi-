import { requireOwner, requireUser } from '@/lib/auth';
import { cardholderTermsAcceptance, createVirtualCard, getCard } from '@/lib/cards';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError, getAccountForBusiness } from '@/lib/ledger';
import { connection } from 'next/server';
async function ownerAccount() {
  const businessId = requireOwner(await requireUser());
  const account = await getAccountForBusiness(businessId);
  if (!account) throw new BankError('Open an account first', 409);
  return account;
}
export async function GET() {
  await connection();
  try { return Response.json(await getCard((await ownerAccount()).id)); }
  catch (error) { return errorResponse(error); }
}
export async function POST(request: Request) {
  try {
    const account = await ownerAccount();
    const body = await jsonObject(request);
    const acceptance = cardholderTermsAcceptance(request, body.acceptTerms);
    return Response.json(await createVirtualCard(account.id, acceptance), { status: 201 });
  }
  catch (error) { return errorResponse(error); }
}
