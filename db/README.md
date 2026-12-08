# Database

PostgreSQL (Neon). Every schema change is a numbered SQL file in `migrations/`.

## Rules

- Never edit a migration after it has been run on a shared database. Add a new file instead.
- Name files `NNNN_short_description.sql`, e.g. `0002_add_card_spend_limits.sql`.
- Wrap each migration in `BEGIN; ... COMMIT;`.

## Applying migrations

```bash
vercel env pull .env.local          # brings DATABASE_URL down from Vercel
source .env.local
psql "$DATABASE_URL" -f db/migrations/0001_initial_schema.sql
```

## History

| #    | File                     | Summary                                                                       |
|------|--------------------------|-------------------------------------------------------------------------------|
| 0001 | `0001_initial_schema.sql` | Businesses, users, accounts, cards, holds, transactions, double-entry ledger, webhooks, discrepancies, balance view |
| 0002 | `0002_one_account_per_business.sql` | Enforces one business checking account per business |
| 0003 | `0003_one_virtual_card_per_account.sql` | Enforces one virtual card per account |
| 0004 | `0004_external_bank_accounts.sql` | Stores Plaid sandbox connections and encrypted Item tokens separately from internal accounts |
| 0005 | `0005_outbound_payments.sql` | Adds outbound payment metadata, provider identifiers, request keys, and a durable Plaid Transfer event cursor |
| 0006 | `0006_reconciliation.sql` | Adds provider comparison runs, safe record snapshots, and links discrepancies to runs |
