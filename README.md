# Corgi Banking: business banking sandbox

**Track:** Business banking

Corgi Banking is a sandbox business-banking platform. A business owner funds an account, spends with a virtual card, and sends an ACH payment, and can always see how much money is available. An operations reviewer can trace every balance change to ledger entries and provider events, and can investigate differences against Stripe and Plaid records.

| | |
|---|---|
| **Deployed app** | _add link_ |
| **Demo video** (≤ 5 min) | _add link_ |
| **Sandbox evidence** | _add link_ |
| **Decision log** | [DECISIONS.md](DECISIONS.md) |

## Try it

| Role | How to sign in | Lands on |
|---|---|---|
| **Business owner** | Demo credentials are provided with the submission, or choose **Create a business login** on the sign-in screen | Owner dashboard: balances, card, Add funds, Send payment, activity |
| **Operations reviewer** | Demo credentials are provided with the submission | `/operations`: Financial review and Reconciliation |

All data is fictional, amounts are in US dollars, and every integration uses test credentials. Nothing in the trial costs money.

## The scenario

A business has $500 available. A card purchase places an $80 hold, the merchant settles for $65, and the settled charge is then reversed.

| Step | What the app records | Recorded | Available |
|---|---|---|---|
| 1. $500 deposit settles | Journal: debit `CASH`, credit `CUSTOMER_DEPOSITS` $500 | $500.00 | $500.00 |
| 2. $80 card authorization | Active hold of $80; no journal | $500.00 | $420.00 |
| 3. Merchant settles $65 | `CARD_PURCHASE` journal for $65; unused $15 of the hold released | $435.00 | $435.00 |
| 4. Settled charge reversed | Separate refund transaction and journal linked to the original; the original is kept | $500.00 | $500.00 |

**Duplicate settlement events.** Each Stripe event ID is stored once in `webhook_events`. A repeat delivery only increments `delivery_count`. Every journal also has a unique, deterministic posting key, so the database itself rejects a second posting. In `/operations`, a duplicate shows as delivery count 2 with a single journal entry.

To reproduce each step, see the [card acceptance scenario](docs/setup.md#card-acceptance-scenario) and the [walkthroughs](docs/walkthroughs.md).

## How money is modeled

- **Double-entry ledger.** Balances are never stored in a column. They are derived from immutable, balanced journal entries in PostgreSQL.
- **Recorded balance** = posted `CUSTOMER_DEPOSITS` entries.
- **Available** = recorded − active card holds − pending outbound payments.
- **Pending incoming deposits** are shown separately and don't count until they settle.
- **Corrections never edit history.** Reversals, returns, and operations adjustments each post a new, linked journal.

## Live and simulated

| Part | Status |
|---|---|
| **Stripe Issuing:** virtual card, real-time authorization webhook, captures, refunds, reversals | **Live sandbox** (test-mode APIs and signed webhooks) |
| **Plaid:** Link a bank account, Transfer ACH credit payouts, transfer events | **Live sandbox** (Link, `/transfer` APIs, and event sync; the webhook handler verifies Plaid's signature) |
| **Reconciliation:** comparing Stripe and Plaid records with internal transactions | **Live sandbox data**, run manually by operations |
| **Incoming deposits** | **Simulated**: the owner requests a deposit and operations clears it |
| **Settlement timing** | **Accelerated** with Stripe and Plaid test helpers, instead of waiting days |

Only verified webhooks and provider events change financial records. Test-helper responses alone never move money in the ledger.

## Assumptions and scope

- One business account, one virtual card, and one outbound payment method: an ACH credit to the owner's linked bank account.
- Funds are spendable only after they settle. Pending deposits never count as available.
- A card authorization reserves funds as a hold. Only the captured amount posts, and any unused part of the hold is released.
- Outbound payments reserve funds immediately and post only when Plaid reports `settled`. A return posts a separate reversing entry, and a failed or declined transfer releases the reservation.
- A reversal after settlement is treated as a refund, recorded as its own transaction.
- The internal ledger, Stripe's financial account that funds the card, and Plaid's sandbox transfer ledger are three separate balances. Each provider must have its own sandbox funds before it approves a card charge or a payout.
- **Left out on purpose:**
  - team cards, spending controls, and scheduled payments
  - incoming Plaid transfers, disputes, and physical cards
  - KYC, email recovery, and continuous production reconciliation

The reasoning behind each choice is in [DECISIONS.md](DECISIONS.md).

## Architecture

- **Next.js 16** (App Router) with React 19, deployed on Vercel
- **Neon PostgreSQL** accessed through `pg`, with SQL migrations in `db/migrations/`
- **Stripe Issuing** and **Plaid Transfer**, both in sandbox
- **Sessions:** a signed, HTTP-only cookie, with scrypt password hashes

| Path | What it contains |
|---|---|
| `src/lib/ledger.ts` | Accounts, deposits, journals, balances |
| `src/lib/issuing-ledger.ts`, `stripe-webhooks.ts`, `cards.ts` | Card holds, captures, refunds, Stripe events |
| `src/lib/payments.ts`, `plaid-transfer-events.ts` | Outbound payment reservations and Plaid event processing |
| `src/lib/reconciliation.ts` | Provider comparisons, cases, corrections |
| `src/app/` | Owner dashboard and `/operations` pages |
| `src/app/api/` | Route handlers and webhook endpoints |
| `tests/` | Ledger, payment, card, registration, and reconciliation tests |

## Run locally

```bash
npm ci
cp .env.example .env   # fill in values; see docs/setup.md
npm run dev            # http://localhost:3000
npm test && npm run lint && npx tsc --noEmit
```

## More documentation

- [docs/setup.md](docs/setup.md): environment variables, migrations, provisioning users, tests, and Stripe and Plaid sandbox configuration
- [docs/walkthroughs.md](docs/walkthroughs.md): deposit, outbound payment, and reconciliation walkthroughs with expected balances
- [docs/api.md](docs/api.md): API routes and roles
- [DECISIONS.md](DECISIONS.md): dated decision log

## Current limits

Deposits are simulated, and no actual money moves through Neon. The app has none of the following:
- physical cards or incoming Plaid transfers
- scheduled payments
- production banking
- disputes
- continuous production reconciliation
- email verification or recovery

An administrator provisions the reviewer account. Sessions expire after eight hours and are signed with `SESSION_SECRET`. Demo registration is not identity verification or KYC. A refund that could match more than one original capture is flagged for investigation, not posted automatically. This trial's `ppd` ACH credit assumes the linked fictional account is consumer-owned; business recipients would need a `ccd` flow and recipient onboarding.
