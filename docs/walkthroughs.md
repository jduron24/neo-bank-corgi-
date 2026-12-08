# Walkthroughs

Step-by-step reproductions of each workflow, with the balances you should see at every step. Back to the [README](../README.md).

## Manual workflow

1. Create a demo business login on the sign-in screen, or sign in with a provisioned owner. Click **Open account**. Recorded, available, and pending balances show `$0.00`.
2. Enter `500.00` under **Add funds**. The deposit is `PENDING`; pending incoming shows `$500.00` while recorded and available stay `$0.00`.
3. Sign out and sign in as the operations reviewer. Open `/operations`, inspect the deposit and its external transaction ID, then click **Settle**.
4. Inspect the journal: one `$500.00` debit to `CASH` and one `$500.00` credit to `CUSTOMER_DEPOSITS`, both tied to the deposit transaction.
5. Sign back in as the owner. Recorded and available show `$500.00`; pending incoming shows `$0.00`, and the transaction is `COMPLETED`.
6. Repeating `POST /api/deposits/<id>/settle` as operations returns the same completed transaction and does not change the balance.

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
