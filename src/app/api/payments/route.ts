import { requireOwner, requireUser } from '@/lib/auth';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError, getAccountForBusiness } from '@/lib/ledger';
import { createOutboundPayment, getPaymentHistory } from '@/lib/payments';
import { connection } from 'next/server';

async function ownerAccount() {
  const businessId = requireOwner(await requireUser());
  const account = await getAccountForBusiness(businessId);
  if (!account) throw new BankError('Open an account first', 409);
  return account;
}

export async function GET() {
  await connection();
  try { return Response.json(await getPaymentHistory((await ownerAccount()).id)); }
  catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const account = await ownerAccount();
    const { recipientBankAccountId, amountCents, description, idempotencyKey } = await jsonObject(request);
    if (typeof recipientBankAccountId !== 'string' || typeof description !== 'string' || typeof idempotencyKey !== 'string') throw new BankError('Recipient, description, and idempotency key are required');
    return Response.json(await createOutboundPayment(account.id, recipientBankAccountId, amountCents as number, description, idempotencyKey), { status: 201 });
  } catch (error) { return errorResponse(error); }
}
