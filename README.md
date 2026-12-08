# Corgi Bank — business banking sandbox

Phase 4 adds Stripe Issuing sandbox virtual cards and card purchase processing.

Phase 5A adds Plaid Transfer sandbox bank-account linking. Linking does not initiate a transfer or change customer balances.

Phase 5B adds one outbound ACH credit payment method through Plaid Transfer sandbox.

The operations Reconciliation tab compares Stripe Issuing and Plaid Transfer records with internal transactions and journals.

Owners can create a demo business login from the sign-in screen, then choose whether to open a business checking account.

Business checking account creation and simulated incoming deposits, backed by PostgreSQL double-entry bookkeeping.

## Setup

Requires Node 20+, an existing Neon database with `db/migrations/0001_initial_schema.sql` already applied, and `psql` for migrations. Apply each numbered migration only once. On an existing Phase 5B database, apply `0006_reconciliation.sql`.

```bash
npm ci
# Put DATABASE_URL in .env (server only; never prefix it with NEXT_PUBLIC_).
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0006_reconciliation.sql
```

Set `SESSION_SECRET` to a random value of at least 32 characters in `.env` and in the deployment environment. For example, generate one with `openssl rand -hex 32`. The app refuses to issue or verify sessions without it.

For local development, the sign-in screen lets a new owner choose **Create a business login**. In a deployed demo, set `ENABLE_DEMO_SIGNUP=true` to show and enable that registration option. It is disabled by default in production. Registration creates an owner and business profile but does not open a checking account or move funds. The owner can click **Open account** after signing in.

Provision an operations reviewer with the existing administrator script when setting up the trial. The script also provisions an owner and business if you want a preloaded demo; do not rerun it for an existing email. Passwords must have at least 12 characters:

```bash
export DATABASE_URL='postgresql://...'
export BUSINESS_NAME='Example LLC'
export OWNER_EMAIL='owner@example.com'
export OWNER_PASSWORD='a unique password of 12+ characters'
export OPERATIONS_EMAIL='reviewer@example.com'
export OPERATIONS_PASSWORD='another unique password of 12+ characters'
node scripts/provision-users.mjs
```

Existing users are never overwritten by the provisioning script. Keep these credentials private. Owners are tied to their business in `users.business_id`; self-registration can create only the `OWNER` role. Operations users can read all accounts, transactions, and journals; only they can settle deposits by default. Do not enable `ENABLE_DEMO_SETTLEMENT=true` outside an explicitly controlled demo environment.

If an existing owner or reviewer forgets their password, a database administrator can reset it from an interactive terminal. The script prompts privately for the new password and changes only that user's password hash; it does not create a new business or account. Use the email originally provisioned for that user:

```bash
node --env-file=.env scripts/reset-password.mjs owner@example.com
```

For a deployment, run the same command with the deployment's `DATABASE_URL` available in the administrator's environment. There is no self-service password reset or email recovery in this work trial.

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). For production, set `DATABASE_URL` and `SESSION_SECRET` as server environment variables on Vercel.

## Manual workflow

1. Create a demo business login on the sign-in screen, or sign in with a provisioned owner. Click **Open account**. Recorded, available, and pending balances show `$0.00`.
2. Enter `500.00` under **Add funds**. The deposit is `PENDING`; pending incoming shows `$500.00` while recorded and available stay `$0.00`.
3. Sign out and sign in as the operations reviewer. Open `/operations`, inspect the deposit and its external transaction ID, then click **Settle**.
4. Inspect the journal: one `$500.00` debit to `CASH` and one `$500.00` credit to `CUSTOMER_DEPOSITS`, both tied to the deposit transaction.
5. Sign back in as the owner. Recorded and available show `$500.00`; pending incoming shows `$0.00`, and the transaction is `COMPLETED`.
6. Repeating `POST /api/deposits/<id>/settle` as operations returns the same completed transaction and does not change the balance.

## API

All routes require a signed HTTP-only session cookie. Use `POST /api/auth/login` with `{ "email": "...", "password": "..." }`, then `POST /api/auth/logout` to sign out.

| Method | Route | Role | Body or query |
|---|---|---|---|
| POST | `/api/accounts` | Owner | None; returns existing account on retry |
| POST | `/api/auth/register` | Public when demo signup is enabled | `{ "businessName": "Demo LLC", "ownerName": "Demo Owner", "email": "owner@example.com", "password": "12+ characters" }` |
| GET | `/api/accounts` | Owner | None |
| GET | `/api/accounts/:id/balance` | Owner of account or operations | None |
| POST | `/api/deposits` | Owner | `{ "amountCents": 50000 }` |
| POST | `/api/deposits/:id/settle` | Operations (or demo owner when enabled) | None |
| GET | `/api/transactions` | Owner or operations | Optional `accountId` for owner; required for operations |
| GET | `/api/operations` | Operations | None; includes accounts, deposits, and journals |
| POST / GET | `/api/cards` | Owner | Create or view the one virtual card |
| POST | `/api/webhooks/stripe` | Stripe | Signed raw webhook body |
| POST | `/api/sandbox/stripe/authorize` | Owner, sandbox enabled | `{ "amountCents": 8000 }` |
| POST | `/api/sandbox/stripe/capture` | Owner, sandbox enabled | `{ "authorizationId": "iauth_...", "amountCents": 6500 }` |
| POST | `/api/sandbox/stripe/refund` | Owner, sandbox enabled | `{ "purchaseId": "internal-uuid", "amountCents": 6500 }` |
| POST | `/api/sandbox/stripe/reverse` | Owner, sandbox enabled | `{ "authorizationId": "iauth_..." }` |
| POST | `/api/plaid/link-token` | Owner | None; creates a Transfer Link token |
| POST | `/api/plaid/exchange-token` | Owner | `{ "publicToken": "public-sandbox-...", "plaidAccountId": "..." }` |
| GET | `/api/bank-accounts` | Owner | Returns only that business's safe account display fields |
| POST / GET | `/api/payments` | Owner | Create or list outbound payments; POST body: `{ "recipientBankAccountId": "uuid", "amountCents": 10000, "description": "Vendor payout", "idempotencyKey": "uuid" }` |
| POST | `/api/webhooks/plaid` | Plaid | Signed `TRANSFER_EVENTS_UPDATE` notification |
| POST | `/api/operations/plaid/sync` | Operations | Retrieve and process Plaid Transfer events |
| POST | `/api/sandbox/plaid/transfers/:id/simulate` | Operations, sandbox enabled | `{ "eventType": "posted" | "settled" | "returned" | "failed" }` |
| GET / POST | `/api/operations/reconciliation` | Operations | View cases and runs, or start a provider comparison |
| PATCH | `/api/operations/reconciliation/:id` | Operations | Record `INVESTIGATING` or `RESOLVED` with review notes |
| POST | `/api/operations/reconciliation/:id/correction` | Operations | Post one immutable balance adjustment after explicit review |

The owner UI accepts dollars and converts them to integer cents before calling the API. The API itself accepts only positive safe integers in cents. Account access is checked on the server.

### Live dashboard updates

The owner and operations dashboards refresh server data about every five seconds while the tab is visible, and again when it regains focus. The refresh updates React data without reloading the document or clearing in-progress forms. Balances count toward their new ledger-derived values; newly arrived activity rows enter with a short animation. Reduced-motion preferences disable these effects. After a deposit, card action, payment, bank connection, or reviewer action, the page also refreshes immediately. Stripe and Plaid webhooks remain the source of financial changes; the UI never estimates a balance from an API response. A webhook that arrives just after an action appears on the next visible refresh.

## Tests

```bash
npm test
npm run lint
npx tsc --noEmit
npm run build
```

`npm test` uses `TEST_DATABASE_URL` or `DATABASE_URL`, creates a randomly named temporary schema, applies migrations there, checks the deposit lifecycle and rollback, and drops that schema afterward. It uses a direct Neon connection because the pooler does not accept the per-connection `search_path` startup option. Do not point it at a database where your role cannot create schemas.

## Plaid Transfer sandbox setup

Set these server-side variables in `.env` and in the Vercel environment:

```text
PLAID_CLIENT_ID=...
PLAID_SECRET=...
PLAID_ENV=sandbox
PLAID_SANDBOX_ENABLED=true
PLAID_TOKEN_ENCRYPTION_KEY=<64 hexadecimal characters>
```

Generate the encryption key with `openssl rand -hex 32`. Keep the same key for as long as any stored Item token may be needed; changing it would make those encrypted tokens unreadable in Phase 5B. Do not use a `NEXT_PUBLIC_` prefix for credentials or the encryption key. The server refuses Plaid environments other than sandbox.

On the owner dashboard, open a business account if needed, then click **Connect a test bank account** under **External bank accounts**. In Plaid Link, select a test institution and use `user_good` / `pass_good`. Choose a checking or savings account, then click **Save bank account**. The dashboard shows its institution, name, mask, and connection status. No bank credentials, access token, full account number, or routing number are stored in the browser or returned by the app API.

For automated sandbox verification without the Link UI, run `npm run verify:plaid-sandbox`. It uses Plaid's sandbox public-token helper with First Platypus Bank (`ins_109508`), exchanges the token through the application service, and saves one fictional account to the existing Neon database. It verifies the stored token is encrypted and recorded and available balances have not changed. Each run creates another sandbox Item and account connection.

The Phase 5A sandbox verification succeeded: Plaid created a Transfer Link token, exchanged a sandbox public token, returned a checking account at First Platypus Bank, and the connection was saved in Neon. Phase 5B adds the outbound transfer lifecycle below; incoming Plaid transfers remain future work.

## Outbound ACH payments (Phase 5B)

An owner selects a linked checking or savings account in **Send payment**, enters an amount and description (1–15 printable characters), and submits. The server uses a UUID request key to prevent repeat submissions, locks the internal account, checks available funds, and creates a `PENDING` `OUTBOUND_PAYMENT`. The existing `account_balances` view immediately subtracts pending outbound payments from availability without changing recorded balance. Plaid authorization and transfer creation happen after the database transaction commits, so a network request never holds the account lock. The recipient account is the owner's linked Plaid sandbox account; unrelated third-party recipients are outside this trial.

The payment uses a Plaid **credit** over standard ACH with the `ppd` class for the fictional consumer test account. Plaid's authorization request carries the stable payment idempotency key; transfer creation uses its authorization ID for idempotency. Definite provider rejection marks the payment `FAILED` and releases the reservation. If a network outcome is uncertain, the payment stays pending and reserved. Repeating the same request key retries safely; operations can sync events and investigate the transfer ID or authorization ID. Provider transfer events are processed in event-ID order with a durable cursor. Failed processing leaves the cursor in place for retry.

On `settled`, the service atomically debits `CUSTOMER_DEPOSITS`, credits `CASH`, marks the payment `COMPLETED`, and removes the pending reservation. On a later `returned`, it keeps the original journal, posts a separate linked `PAYMENT_RETURN` journal that debits `CASH` and credits `CUSTOMER_DEPOSITS`, and marks the original payment `RETURNED`. A return before settlement removes the reservation without a return journal. Unique posting keys and provider event IDs prevent double accounting.

For deployed webhook delivery, configure Plaid Transfer's webhook URL as `https://<your-domain>/api/webhooks/plaid` in the Plaid Dashboard. The handler verifies Plaid's `Plaid-Verification` JWT with Plaid's public key and the raw-body SHA-256 before syncing events. The local sandbox acceptance run used the protected operations **Sync Plaid events** action because a public webhook URL was not configured; signed Plaid webhook delivery to Vercel remains to be verified.

Plaid's sandbox Transfer ledger is separate from both the Stripe Issuing test financial account and the internal Neon ledger. Confirm its available balance via `/transfer/ledger/get` before a payout. In this trial, Plaid's sandbox ledger had `$100.00` available for one `$100.00` credit. Plaid sandbox transfers do not advance automatically; the operations view can call Plaid's real `/sandbox/transfer/simulate` API for posted, settled, returned, or failed, then fetch the resulting events. [Plaid Transfer sandbox guide](https://plaid.com/docs/transfer/sandbox/)

To reproduce the acceptance scenario, start with `$500.00` cleared internally and an active linked bank account. Send `$100.00` from the owner dashboard. Confirm recorded `$500.00`, available `$400.00`, pending outbound `$100.00`. As operations, post the transfer, then settle it; recorded and available become `$400.00`. Return it; both become `$500.00`. Use `/operations` to inspect the Plaid event IDs, cursor, internal and external statuses, return code, and both balanced journals. Replay of a processed event increments its delivery count without a second posting. The actual sandbox run reached these balances and recorded return code `R01`.

## Operations reconciliation

Open `/operations/reconciliation` as the operations reviewer. **Run comparison** fetches sandbox Stripe Issuing transactions for the saved card and Plaid Transfer records, then compares provider IDs, amounts, and statuses with internal transactions. The page shows missing internal records, missing external records, amount differences, and status differences alongside the latest provider snapshot and related ledger lines. Each run and its counts are stored in Neon. Repeating a run does not create duplicate open cases.

Reviewers can mark a case investigating or resolved with notes. For a verified money difference, **Post correction** requires an amount, balance direction, notes, and an acknowledgment. The server locks the account, checks available funds for a decrease, and posts a new balanced `ADJUSTMENT` journal linked to the case. It never edits an original journal, and retrying a posted correction returns the existing transaction. Status-only differences should be resolved through provider event sync or documented review rather than an adjustment.

The comparison is intentionally bounded to 500 records per provider and known internal cards and linked Plaid accounts. If the provider result exceeds that limit, the run fails without labeling unexamined records as missing. This is a manual sandbox review tool, not continuous production reconciliation. Provider snapshots contain only IDs, amounts, types, statuses, and account links; full bank credentials and card details are not stored.

The first live sandbox comparison retrieved two Stripe Issuing transactions and one Plaid transfer. All three matched internal records; the run found zero differences. Isolated tests separately exercise missing and mismatched records without altering live provider data.

## Stripe Issuing sandbox setup

Set these **server-side** values in `.env` for local development and in Vercel for deployment:

```text
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_SANDBOX_ENABLED=true
STRIPE_FINANCIAL_ACCOUNT_ID=fa_test_...
```

If Stripe assigns a different signing secret to its synchronous authorization endpoint, set `STRIPE_AUTH_WEBHOOK_SECRET=whsec_...` as well. The endpoint verifies signatures against the regular secret and then this authorization secret.
Set `STRIPE_FINANCIAL_ACCOUNT_ID` to an **open v2 financial account from the same Stripe sandbox**. The card service verifies the account through Stripe before issuing a card. You can find the ID using Stripe's [v2 financial account list API](https://docs.stripe.com/issuing/for-your-business#retrieve-your-financial-account-id). The ID is separate from a Financial Connections `fca_...` bank-linking ID.

In the trial sandbox, card creation was verified with Stripe: one active virtual card ending in `0005` is attached to the v2 financial account and persisted once in Neon. Repeating card creation returned that same internal card. The v2 account was credited with $500 in test funds using Stripe's sandbox financial-address helper. Separately, a $500 simulated deposit was cleared in Neon. Signed webhooks delivered by the Stripe CLI completed the $80 authorization, $65 capture, and $65 refund acceptance scenario. Local CLI forwarding and its signing secret are temporary; configure deployed webhook endpoints and secrets separately.

Never use an `sk_live_` key. The app rejects live-mode events and Stripe objects. In the Stripe Dashboard, confirm Issuing is enabled and fund the separate **test Issuing balance**. For deployed use, configure the real-time authorization endpoint for `issuing_authorization.request`, and a regular webhook for `issuing_authorization.created`, `issuing_authorization.updated`, `issuing_transaction.created`, and `issuing_card.updated`. Both endpoints can point to `/api/webhooks/stripe`, using their respective signing secrets. For local delivery, run `stripe listen --events issuing_authorization.request,issuing_authorization.created,issuing_authorization.updated,issuing_transaction.created,issuing_card.updated --forward-to localhost:3000/api/webhooks/stripe` in another terminal. Put its printed `whsec_` value in `.env` as `STRIPE_WEBHOOK_SECRET`, then restart the Next.js server so it reads the new value. Configure the Stripe authorization timeout behavior to decline if the app is unavailable.

Neon account funds do not automatically fund Stripe's test Issuing balance. If Stripe lacks test Issuing funds, it can decline before sending an authorization request. Use Stripe's sandbox funding controls to ensure at least $80 is available there. Test-helper settlement is accelerated; the scenario does not wait two days for merchant clearing.

### Card acceptance scenario

1. Sign in as an owner, open an account, initiate a $500 deposit, and have operations settle it as described above. Confirm recorded and available balances are `$500.00`.
2. On the owner dashboard, click **Create card**, read the linked Stripe Issuing Authorized User Terms, check the acceptance box yourself, and click **Accept and create card**. The server records the request IP and acceptance time with Stripe. If an earlier attempt left an incomplete Stripe cardholder, this step completes that existing cardholder. Only last four digits, brand, and status are shown; full card credentials are never stored in Neon or sent to the dashboard. Vercel supplies the client IP through its forwarded headers; a local or custom proxy must provide a valid `x-forwarded-for` value.
3. In **Stripe sandbox testing**, click **Authorize $80**. Once the signed request webhook is processed, refresh: recorded `$500.00`, available `$420.00`, active hold `$80.00`.
4. Click **Settle $65**. After the `issuing_transaction.created` capture webhook processes, refresh: recorded and available `$435.00`, active hold `$0.00`. The journal debits `CUSTOMER_DEPOSITS` and credits `CASH` by 6500 cents.
5. Click **Refund $65**. After the refund webhook processes, refresh: recorded and available `$500.00`. The refund has its own transaction and journal linked to the original purchase.
6. Inspect `/operations` to trace the Stripe event IDs, delivery counts, authorizations, internal transactions, posting keys, and ledger entries. A duplicate Stripe delivery increments its delivery count but creates no second posting.

The sandbox controls are owner-only and run actual Stripe test-helper APIs. Their HTTP responses initiate Stripe activity; only verified webhook deliveries change internal financial records. If an event fails, `/operations` shows the error. Stripe retries non-2xx asynchronous webhook responses, and the event remains retryable.

If **Authorize $80** returns an approval but no hold appears, check the status message beneath the sandbox controls. The button waits briefly for the internal hold and reports when the webhook has not arrived. In the same Stripe sandbox as `STRIPE_SECRET_KEY`, configure the Issuing **Authorization endpoint** under Issuing settings for `issuing_authorization.request` and a regular **snapshot** event destination for `issuing_authorization.created`, `issuing_authorization.updated`, `issuing_transaction.created`, and `issuing_card.updated`. Point both at `https://<your-domain>/api/webhooks/stripe`, set their matching `whsec_` values in `STRIPE_AUTH_WEBHOOK_SECRET` and `STRIPE_WEBHOOK_SECRET`, and redeploy. For localhost, keep `stripe listen` running and restart Next.js after changing the CLI signing secret. Do not settle an authorization until its $80 hold appears in the app; an approval in Stripe alone does not reserve internal funds.

## Current limits

Deposits are simulated; no actual money moves through Neon. There are no physical cards, incoming Plaid transfers, scheduled payments, production banking, disputes, continuous production reconciliation, or email verification and recovery. An administrator provisions the reviewer account. Sessions expire after eight hours and are signed with `SESSION_SECRET`. Demo registration is not identity verification or KYC. Refunds with multiple possible original captures are flagged for investigation, not posted automatically. This trial's `ppd` ACH credit assumes the linked fictional account is consumer-owned; business recipients would require an appropriate `ccd` flow and recipient onboarding.
