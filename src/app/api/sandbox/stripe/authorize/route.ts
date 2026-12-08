import { sandboxCard } from '@/lib/sandbox';
import { stripe } from '@/lib/integrations/stripe';
import { errorResponse, jsonObject } from '@/lib/http';
import { validateCents } from '@/lib/ledger';
export async function POST(request: Request) {
  try {
    const card = await sandboxCard();
    const { amountCents } = await jsonObject(request);
    validateCents(amountCents);
    const auth = await stripe().testHelpers.issuing.authorizations.create({ card: card.stripe_card_id, amount: amountCents, currency: 'usd' });
    return Response.json({ id: auth.id, approved: auth.approved, status: auth.status, reason: auth.request_history?.at(-1)?.reason ?? null });
  } catch (error) { return errorResponse(error); }
}
