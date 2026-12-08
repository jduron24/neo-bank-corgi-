import { ownedAuthorization } from '@/lib/sandbox';
import { stripe } from '@/lib/integrations/stripe';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError, validateCents } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const { authorizationId, amountCents } = await jsonObject(request);
    if (typeof authorizationId !== 'string' || !/^iauth_[A-Za-z0-9]+$/.test(authorizationId)) throw new BankError('Invalid authorization ID');
    validateCents(amountCents);
    const hold = await ownedAuthorization(authorizationId);
    if (hold.status !== 'ACTIVE' || amountCents > Number(hold.authorized_amount_cents)) throw new BankError('Authorization is not capturable', 409);
    const auth = await stripe().testHelpers.issuing.authorizations.capture(authorizationId, { capture_amount: amountCents, close_authorization: true });
    return Response.json({ id: auth.id, status: auth.status });
  } catch (error) { return errorResponse(error); }
}
