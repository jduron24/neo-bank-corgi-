# Setup and deployment

How to run Corgi Banking locally, provision users, run tests, and configure the Stripe and Plaid sandboxes. Back to the [README](../README.md).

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

## Tests

```bash
npm test
npm run lint
npx tsc --noEmit
npm run build
```

`npm test` uses `TEST_DATABASE_URL` or `DATABASE_URL`, creates a randomly named temporary schema, applies migrations there, checks the deposit lifecycle and rollback, and drops that schema afterward. It uses a direct Neon connection because the pooler does not accept the per-connection `search_path` startup option. Do not point it at a database where your role cannot create schemas.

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
