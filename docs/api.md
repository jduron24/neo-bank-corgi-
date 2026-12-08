# API reference

Back to the [README](../README.md).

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
