import type { Stripe } from 'stripe';
import { isIP } from 'node:net';
import { query, transaction } from './db';
import { BankError } from './ledger';
import { stripe } from './integrations/stripe';

export type CardRecord = { id: string; account_id: string; stripe_card_id: string; stripe_cardholder_id: string; last_four: string | null; brand: string | null; status: string; created_at: Date };
export type CardholderTermsAcceptance = { ip: string; date: number; user_agent?: string };

export function cardholderTermsAcceptance(request: Request, accepted: unknown): CardholderTermsAcceptance {
  if (accepted !== true) throw new BankError('Accept the Stripe Issuing Authorized User Terms before creating a card', 400);
  // Vercel replaces this header at its edge. Local Next.js also sets x-forwarded-for.
  const forwarded = request.headers.get(process.env.VERCEL ? 'x-vercel-forwarded-for' : 'x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim();
  if (!ip || !isIP(ip)) throw new BankError('Your IP address is unavailable; card terms acceptance cannot be recorded', 400);
  const userAgent = request.headers.get('user-agent');
  return { ip, date: Math.floor(Date.now() / 1000), ...(userAgent ? { user_agent: userAgent } : {}) };
}

export async function getCard(accountId: string) {
  return (await query<CardRecord>('SELECT * FROM cards WHERE account_id=$1', [accountId])).rows[0] ?? null;
}
export async function createVirtualCard(accountId: string, acceptance: CardholderTermsAcceptance): Promise<CardRecord> {
  // Account lock serializes creation. Deterministic Stripe keys make retries safe
  // even if Stripe succeeds but the database transaction subsequently fails.
  return transaction(async client => {
    const account = await client.query<{ status: string }>('SELECT status FROM accounts WHERE id=$1 FOR UPDATE', [accountId]);
    if (account.rows[0]?.status !== 'ACTIVE') throw new BankError('Active account required', 409);
    const existing = await client.query<CardRecord>('SELECT * FROM cards WHERE account_id=$1', [accountId]);
    if (existing.rows[0]) return existing.rows[0];
    const financialAccount = process.env.STRIPE_FINANCIAL_ACCOUNT_ID;
    if (!financialAccount || !/^fa_(?:test_)?[A-Za-z0-9]+$/.test(financialAccount)) throw new BankError('A Stripe test financial account ID is required', 503);
    const funding = await stripe().v2.moneyManagement.financialAccounts.retrieve(financialAccount);
    if (funding.id !== financialAccount || funding.status !== 'open') throw new BankError('Stripe financial account is not open', 503);

    // A previous card attempt may have created the cardholder before card
    // creation failed. Reuse it by the account-specific email and metadata.
    const email = `demo-${accountId}@example.invalid`;
    const listed = await stripe().issuing.cardholders.list({ email, limit: 10 });
    const matches = listed.data.filter(holder => holder.metadata.internal_account_id === accountId);
    if (matches.length > 1) throw new BankError('Multiple Stripe cardholders match this account', 409);
    let cardholder = matches[0];
    if (!cardholder) {
      cardholder = await stripe().issuing.cardholders.create({
        type: 'individual', name: 'Corgi Demo Owner', email, phone_number: '+18008675309',
        individual: { first_name: 'Corgi', last_name: 'Demo Owner' },
        billing: { address: { line1: '123 Test Street', city: 'San Francisco', state: 'CA', country: 'US', postal_code: '94103' } },
        metadata: { internal_account_id: accountId },
      }, { idempotencyKey: `corgi:${accountId}:cardholder:v2` });
    }
    if (!cardholder.individual?.card_issuing?.user_terms_acceptance?.date || !cardholder.individual.card_issuing.user_terms_acceptance.ip || !cardholder.phone_number || cardholder.requirements?.past_due?.includes('individual.first_name') || cardholder.requirements?.past_due?.includes('individual.last_name') || cardholder.requirements?.past_due?.some(requirement => requirement.startsWith('individual.card_issuing.user_terms_acceptance.'))) {
      cardholder = await stripe().issuing.cardholders.update(cardholder.id, { phone_number: '+18008675309', individual: { first_name: 'Corgi', last_name: 'Demo Owner', card_issuing: { user_terms_acceptance: acceptance } } });
    }
    if (cardholder.livemode || cardholder.status !== 'active') throw new BankError('Active test cardholder required', 503);
    if (cardholder.requirements?.past_due?.length) throw new BankError(`Stripe cardholder requirements remain: ${cardholder.requirements.past_due.join(', ')}`, 409);

    // The sandbox's v2 financial accounts use this wire parameter. The SDK
    // currently types the older financial_account parameter instead.
    const cardParams = { cardholder: cardholder.id, currency: 'usd', type: 'virtual', status: 'active', financial_account_v2: financialAccount, metadata: { internal_account_id: accountId } } as Stripe.Issuing.CardCreateParams;
    const card: Stripe.Issuing.Card = await stripe().issuing.cards.create(cardParams, { idempotencyKey: `corgi:${accountId}:virtual-card:${financialAccount}:v3` });
    if (card.livemode || card.type !== 'virtual' || card.currency !== 'usd') throw new BankError('Unexpected Stripe card', 503);
    const result = await client.query<CardRecord>('INSERT INTO cards(account_id,stripe_card_id,stripe_cardholder_id,last_four,brand,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [accountId, card.id, cardholder.id, card.last4, card.brand, card.status === 'active' ? 'ACTIVE' : 'INACTIVE']);
    return result.rows[0];
  });
}
