import Stripe from 'stripe';
import { stripe, webhookSecret } from '@/lib/integrations/stripe';
import { BankError } from '@/lib/ledger';
import { processStripeEvent, verifyEventMode } from '@/lib/stripe-webhooks';

export async function POST(request: Request) {
  let event: Stripe.Event;
  try {
    const signature = request.headers.get('stripe-signature');
    if (!signature) throw new BankError('Missing Stripe signature', 400);
    const body = await request.text();
    try { event = stripe().webhooks.constructEvent(body, signature, webhookSecret()); }
    catch (firstError) {
      if (!process.env.STRIPE_AUTH_WEBHOOK_SECRET) throw firstError;
      event = stripe().webhooks.constructEvent(body, signature, process.env.STRIPE_AUTH_WEBHOOK_SECRET);
    }
    verifyEventMode(event);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Invalid webhook' }, { status: error instanceof BankError ? error.status : 400 });
  }
  try {
    const decision = await processStripeEvent(event);
    if (event.type === 'issuing_authorization.request') return Response.json({ approved: decision.approved ?? false }, { headers: { 'Stripe-Version': Stripe.API_VERSION } });
    return Response.json({ received: true });
  } catch (error) {
    console.error('Stripe event processing failed', event.id, error);
    if (event.type === 'issuing_authorization.request') return Response.json({ approved: false }, { headers: { 'Stripe-Version': Stripe.API_VERSION } });
    return Response.json({ error: 'Event processing failed; retry' }, { status: 503 });
  }
}
