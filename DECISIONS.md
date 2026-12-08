# Engineering decisions

## 2026-12-06 — Pending deposits are excluded from available funds

A requested deposit is only an incoming promise. Until settlement, its transaction is `PENDING` and it creates no ledger entries. The existing `account_balances` view reports it as `pending_inbound_cents` but excludes it from both recorded and available balances. This prevents spending funds that have not cleared.

## 2026-12-06 — Balances come from posted ledger entries

Accounts have no mutable balance column. `getAccountBalance()` reads `account_balances`, which sums posted `CUSTOMER_DEPOSITS` entries and subtracts active holds and pending outbound reservations for availability. This leaves an auditable source for every balance change.

## 2026-12-06 — Financial postings are immutable

The existing database triggers reject updates and deletes of journals and ledger entries. Errors or reversals must be represented by new transactions and journals in a later phase; changing history would erase evidence and make balances difficult to reconstruct.

## 2026-12-06 — Deposit clearing is simulated

No external funding provider is integrated in this phase. An operations user can explicitly clear a pending deposit through the protected sandbox endpoint; an owner can do so only when `ENABLE_DEMO_SETTLEMENT=true` is set for a demo deployment. This action does not transfer real money.

## 2026-12-06 — Duplicate settlement prevention

Settlement locks the account and transaction in one PostgreSQL transaction, checks the current status, and posts with `simulated:deposit:<transaction-id>:settlement` as a unique deterministic key. Repeated requests return the completed transaction. The database's unique posting key also prevents a duplicate posting if another code path retries it.

## 2026-12-06 — One account per business

Migration `0002_one_account_per_business.sql` adds a unique index on `accounts.business_id`. The service returns the existing account on a repeated open request. The index closes the race between concurrent requests.

## 2026-12-06 — Stripe Issuing sandbox and internal ledger

Stripe Issuing provides virtual cards, a synchronous authorization decision webhook, and test helpers for authorization, capture, reversal, and refund. Only `sk_test_` keys and `STRIPE_SANDBOX_ENABLED=true` are accepted. Stripe is an external card processor; Neon ledger entries remain the source of truth for customer balances. A simulated Neon deposit does not fund the separate Stripe Issuing balance. Stripe Issuing access and sufficient test balance must be configured in Stripe before authorizations can reach this app.

## 2026-12-06 — Holds are separate from settlements

An approved authorization writes a row to `authorization_holds`, which reduces availability through the existing `account_balances` view but does not change recorded balance. A capture creates a `CARD_PURCHASE` transaction and balanced journal for the actual captured amount. When the authorization closes, any unused reservation is released. A reversal before settlement releases the hold without a journal.

## 2026-12-06 — Duplicate and out-of-order Stripe events

Verified Stripe event IDs are unique in `webhook_events`; delivery counts increase on retries. Stripe transaction IDs are unique in `transactions`, and journals use deterministic posting keys. The event row and account are locked during asynchronous financial processing. Events that arrive before their authorization or original purchase remain `FAILED` and return a retryable response. A closed authorization retains its hold until all related Stripe transactions are recorded. Unmatched or ambiguous refunds remain failed for investigation instead of creating an invented parent relationship.

## 2026-12-06 — Settled reversals are refunds

Once a purchase has posted, its journal is immutable. A merchant refund creates a separate `CARD_REFUND` transaction linked to the purchase and a new balanced journal that restores the customer deposit balance. This preserves the original charge and its audit trail.

## 2026-12-06 — Integrated and simulated boundaries

Virtual card creation and sandbox test-helper controls call Stripe APIs. Verified webhook events, rather than the test-helper HTTP response, change internal financial records. Deposit clearing from Phase 3 remains simulated; card settlement timing is accelerated by Stripe test helpers instead of waiting for normal merchant settlement. No production Issuing, physical cards, outbound payments, disputes, or external reconciliation are included.

## 2026-12-06 — Stripe v2 financial account for the trial card

Stripe's current v2 financial-account API revealed an open sandbox account even though its older Treasury endpoint was unavailable. This program requires the `financial_account_v2` card-creation parameter; the installed SDK's type still exposes the older field, so the wire parameter is added with a narrowly scoped type assertion. The service verifies the configured account through Stripe, reuses the account-specific test cardholder, and supplies Stripe's required fictional first name, last name, and phone number. An actual Stripe test virtual card was created and linked to that account. The internal one-card constraint and Stripe idempotency key prevent duplicate card issuance on retry.

## 2026-12-06 — Separate sandbox funding and verified card lifecycle

The v2 Stripe financial account was credited with $500 through Stripe's sandbox financial-address helper while the internal Neon account was funded through the separate simulated deposit workflow. Stripe CLI forwarding delivered signed Issuing webhooks to the local application. A real test-helper authorization reserved $80, a $65 final capture posted a purchase and released $15, and a $65 refund posted a linked refund. Both journals balanced. An authorization update arrived before its capture and returned a retryable error; replaying the authentic event after capture processed it. Replaying the capture event increased delivery count without another posting. This local verification does not configure a permanent deployed Stripe webhook endpoint.

## 2026-12-06 — Plaid Transfer sandbox foundation

Plaid Transfer was selected for the planned US bank-funding flow; this milestone uses only its Link and Item APIs. External bank accounts represent financial institutions outside the internal Corgi checking account, so migration `0004_external_bank_accounts.sql` stores them in a separate table with a foreign key to the internal account. A link alone cannot post a journal or change the customer balance.

Plaid access tokens are encrypted server-side with AES-256-GCM using a separate environment key. The public API selects only display fields, never token ciphertext or Plaid credentials. The key must remain stable across deployments. The integration is locked to Plaid sandbox; the dashboard uses Link, while a server-only sandbox public-token helper supports repeatable integration checks without automating the Link UI. Actual sandbox token creation, exchange, account retrieval, and Neon persistence were verified. No incoming or outbound transfer, settlement, return, or production Plaid connection is implemented in 5A.

## 2026-12-07 — Outbound payment reservations and settlement

Phase 5B uses one ACH credit method to the owner's linked sandbox bank account. A pending `OUTBOUND_PAYMENT` is a reservation in the existing `account_balances` view: it lowers availability immediately but does not post a journal. Plaid authorization and transfer creation occur after that reservation commits, without database locks around external requests. The authorization uses a stable request key, and Plaid's authorization ID makes transfer creation retryable. Definite rejection releases the reservation; uncertain outcomes keep it pending until the same key can be retried or provider events resolve it. A `settled` event posts a single immutable balanced debit to `CUSTOMER_DEPOSITS` and credit to `CASH` and removes the reservation.

## 2026-12-07 — Returns, event cursor, and sandbox boundaries

A settled return posts a separate `PAYMENT_RETURN` transaction and balanced reverse journal, preserving the original payment. A return before settlement only releases the reservation. Plaid Transfer event IDs are stored in `webhook_events`, and a singleton cursor advances in the same transaction as event processing. Duplicate events increment delivery count; stale events cannot reverse a newer status. Unmatched or failed events stay retryable and visible to operations, with discrepancies flagged for later investigation. The webhook endpoint verifies Plaid's ES256 JWT and raw-body digest. The acceptance scenario used actual Plaid sandbox authorization, transfer creation, simulation, and event sync; local signed webhook delivery was not verified. Plaid's separate sandbox ledger had $100 available, while the Neon customer account held $500 and Stripe's Issuing balance remained separate. Sandbox timing is accelerated. Production transfer controls, full reconciliation, and incoming transfers are later work.

## 2026-12-07 — Manual operations reconciliation

Operations reconciliation has its own tab so provider comparisons and investigation decisions are separate from day-to-day event review. A run reads Stripe Issuing and Plaid Transfer sandbox records and stores only safe identifiers, amounts, statuses, and links in `reconciliation_records`; it compares those with internal transactions by provider ID. Complete bounded scans are required before labeling an internal record missing externally. Discrepancies persist across repeated runs without duplicate open cases. A reviewer may document and resolve a case, or post a correction as a new `ADJUSTMENT` transaction and balanced journal. Account locking, an available-funds check for decreases, and a deterministic posting key protect the correction. Original provider transactions and journal entries remain immutable. The tool is manual and bounded to 500 records per provider; production-scale pagination, automated scheduling, and external statement reconciliation are later work.

The first live sandbox run fetched two Stripe card transactions and one Plaid transfer, matching all three to Neon with zero differences. Missing-record and amount-mismatch examples are covered by disposable-schema tests rather than fabricated live provider events.

## 2026-12-07 — Demo owner registration before account opening

Self-service registration creates an `OWNER` and business profile atomically, with a unique normalized email and a scrypt password hash. It does not grant operations access or open a bank account automatically. The signed-in owner explicitly chooses **Open account**, reusing the existing one-account-per-business constraint and ledger provisioning trigger. Registration is available locally and requires `ENABLE_DEMO_SIGNUP=true` in a deployed demo; production defaults to disabled because the trial has no identity verification, KYC, or email recovery. A failed duplicate registration rolls back the business insert.

## 2026-12-07 — Issuing cardholder terms acceptance

Stripe requires the individual cardholder's Authorized User Terms acceptance IP and Unix timestamp for this sandbox card program. The owner must read and affirm the linked terms before card creation. The server derives the IP from the deployment's forwarded request header and records the acceptance time; the browser cannot supply these values. A previously created cardholder with missing acceptance requirements is updated and reused, avoiding a second cardholder. The endpoint rejects requests without explicit acceptance or a valid request IP. No acceptance is assumed on behalf of a user.
