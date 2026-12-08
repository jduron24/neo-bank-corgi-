import { ownedAuthorization } from '@/lib/sandbox';
import { stripe } from '@/lib/integrations/stripe';
import { errorResponse, jsonObject } from '@/lib/http';
import { BankError } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const { authorizationId } = await jsonObject(request);
    if (typeof authorizationId !== 'string' || !/^iauth_[A-Za-z0-9]+$/.test(authorizationId)) throw new BankError('Invalid authorization ID');
    const hold = await ownedAuthorization(authorizationId);
    if (hold.status !== 'ACTIVE' || Number(hold.captured_amount_cents ?? 0) !== 0) throw new BankError('Authorization is not reversible', 409);
    const auth = await stripe().testHelpers.issuing.authorizations.reverse(authorizationId);
    return Response.json({ id: auth.id, status: auth.status });
  } catch (error) { return errorResponse(error); }
}
