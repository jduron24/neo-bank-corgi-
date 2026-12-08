-- Neobank starter schema | PostgreSQL / Neon
-- USD only; all monetary amounts are integer cents.
-- Run once on a fresh database. No real funds or credentials are included.
BEGIN;
CREATE TABLE businesses (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid REFERENCES businesses(id),
 name text NOT NULL, email text NOT NULL, password_hash text NOT NULL,
 role text NOT NULL CHECK (role IN ('OWNER','OPERATIONS')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (role <> 'OWNER' OR business_id IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_unique ON users(lower(email));
CREATE TABLE accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES businesses(id),
 name text NOT NULL DEFAULT 'Business checking', currency text NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','FROZEN','CLOSED')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE cards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 stripe_card_id text NOT NULL UNIQUE, stripe_cardholder_id text NOT NULL,
 last_four text CHECK(last_four ~ '^[0-9]{4}$'), brand text,
 status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE','CANCELED')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,account_id)
);
CREATE TABLE authorization_holds (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 card_id uuid NOT NULL, stripe_authorization_id text NOT NULL UNIQUE,
 authorized_amount_cents bigint NOT NULL CHECK(authorized_amount_cents>0),
 remaining_hold_cents bigint NOT NULL CHECK(remaining_hold_cents>=0),
 captured_amount_cents bigint NOT NULL DEFAULT 0 CHECK(captured_amount_cents>=0),
 merchant_name text, status text NOT NULL CHECK(status IN ('ACTIVE','CAPTURED','RELEASED','DECLINED')),
 created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
 FOREIGN KEY(card_id,account_id) REFERENCES cards(id,account_id), UNIQUE(id,account_id),
 CHECK(status='ACTIVE' OR remaining_hold_cents=0),
 CHECK(remaining_hold_cents<=authorized_amount_cents)
);
CREATE TABLE transactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 card_id uuid, authorization_id uuid, parent_transaction_id uuid,
 type text NOT NULL CHECK(type IN ('DEPOSIT','CARD_PURCHASE','CARD_REFUND','OUTBOUND_PAYMENT','PAYMENT_RETURN','ADJUSTMENT')),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','COMPLETED','FAILED','CANCELED','RETURNED')),
 amount_cents bigint NOT NULL CHECK(amount_cents>0), currency text NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
 description text, provider text NOT NULL, external_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), settled_at timestamptz,
 UNIQUE(provider,external_id), UNIQUE(id,account_id),
 FOREIGN KEY(card_id,account_id) REFERENCES cards(id,account_id),
 FOREIGN KEY(authorization_id,account_id) REFERENCES authorization_holds(id,account_id),
 FOREIGN KEY(parent_transaction_id,account_id) REFERENCES transactions(id,account_id),
 CHECK(parent_transaction_id IS DISTINCT FROM id)
);
CREATE TABLE ledger_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 name text NOT NULL, code text NOT NULL CHECK(code IN ('CASH','CUSTOMER_DEPOSITS','PENDING_CUSTOMER_FUNDS')),
 type text NOT NULL CHECK(type IN ('ASSET','LIABILITY')),
 currency text NOT NULL DEFAULT 'USD' CHECK(currency='USD'), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(account_id,code), UNIQUE(id,account_id),
 CHECK((code='CASH' AND type='ASSET') OR (code<>'CASH' AND type='LIABILITY'))
);
CREATE TABLE journal_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 transaction_id uuid NOT NULL, posting_key text NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,account_id),
 FOREIGN KEY(transaction_id,account_id) REFERENCES transactions(id,account_id)
);
CREATE TABLE ledger_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL,
 journal_id uuid NOT NULL, ledger_account_id uuid NOT NULL,
 direction text NOT NULL CHECK(direction IN ('DEBIT','CREDIT')),
 amount_cents bigint NOT NULL CHECK(amount_cents>0), created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(journal_id,account_id) REFERENCES journal_entries(id,account_id),
 FOREIGN KEY(ledger_account_id,account_id) REFERENCES ledger_accounts(id,account_id)
);
CREATE TABLE webhook_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text NOT NULL, external_event_id text NOT NULL,
 event_type text NOT NULL, payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'RECEIVED' CHECK(status IN ('RECEIVED','PROCESSED','FAILED')),
 delivery_count integer NOT NULL DEFAULT 1 CHECK(delivery_count>0), error_message text,
 received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz,
 UNIQUE(provider,external_event_id)
);
CREATE TABLE discrepancies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id),
 transaction_id uuid, provider text NOT NULL, external_id text NOT NULL,
 type text NOT NULL CHECK(type IN ('MISSING_INTERNAL_TRANSACTION','MISSING_EXTERNAL_TRANSACTION','AMOUNT_MISMATCH','STATUS_MISMATCH')),
 internal_amount_cents bigint, external_amount_cents bigint,
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','INVESTIGATING','RESOLVED')),
 resolution_notes text, resolved_by uuid REFERENCES users(id), correction_transaction_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz,
 FOREIGN KEY(transaction_id,account_id) REFERENCES transactions(id,account_id),
 FOREIGN KEY(correction_transaction_id,account_id) REFERENCES transactions(id,account_id)
);
CREATE INDEX transactions_account_time ON transactions(account_id,created_at DESC);
CREATE INDEX holds_active ON authorization_holds(account_id) WHERE status='ACTIVE';
CREATE INDEX ledger_entries_account ON ledger_entries(ledger_account_id);
CREATE INDEX ledger_entries_journal ON ledger_entries(journal_id);
CREATE INDEX journal_transaction ON journal_entries(transaction_id);
CREATE INDEX webhook_status ON webhook_events(status,received_at);
CREATE INDEX discrepancies_status ON discrepancies(account_id,status);
-- Deferred checks allow both sides of a posting to be inserted in one transaction.
CREATE FUNCTION check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jid uuid; net numeric; n bigint;
BEGIN
 IF TG_TABLE_NAME='journal_entries' THEN jid := NEW.id; ELSE jid := NEW.journal_id; END IF;
 SELECT count(*),coalesce(sum(CASE WHEN direction='DEBIT' THEN amount_cents ELSE -amount_cents END),0)
 INTO n,net FROM ledger_entries WHERE journal_id=jid;
 IF n<2 OR net<>0 THEN RAISE EXCEPTION 'Journal % must contain balanced debit and credit entries',jid; END IF;
 RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
CREATE CONSTRAINT TRIGGER entries_balanced AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
CREATE FUNCTION reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Posted journals and ledger entries are immutable; post a correction instead'; END; $$;
CREATE TRIGGER immutable_entries BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();
CREATE TRIGGER immutable_journals BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();
-- Pending outgoing payments reserve funds; pending incoming deposits do not count.
CREATE VIEW account_balances AS
WITH posted AS (
 SELECT la.account_id, sum(CASE WHEN le.direction='CREDIT' THEN le.amount_cents ELSE -le.amount_cents END) AS balance
 FROM ledger_accounts la JOIN ledger_entries le ON le.ledger_account_id=la.id
 WHERE la.code='CUSTOMER_DEPOSITS' GROUP BY la.account_id
), holds AS (
 SELECT account_id,sum(remaining_hold_cents) AS amount FROM authorization_holds WHERE status='ACTIVE' GROUP BY account_id
), outgoing AS (
 SELECT account_id,sum(amount_cents) AS amount FROM transactions WHERE type='OUTBOUND_PAYMENT' AND status='PENDING' GROUP BY account_id
), incoming AS (
 SELECT account_id,sum(amount_cents) AS amount FROM transactions WHERE type='DEPOSIT' AND status='PENDING' GROUP BY account_id
)
SELECT a.id AS account_id,a.currency,coalesce(p.balance,0) AS recorded_balance_cents,
 coalesce(h.amount,0) AS card_hold_cents,coalesce(o.amount,0) AS pending_outbound_cents,
 coalesce(i.amount,0) AS pending_inbound_cents,
 coalesce(p.balance,0)-coalesce(h.amount,0)-coalesce(o.amount,0) AS available_balance_cents
FROM accounts a LEFT JOIN posted p ON p.account_id=a.id LEFT JOIN holds h ON h.account_id=a.id
LEFT JOIN outgoing o ON o.account_id=a.id LEFT JOIN incoming i ON i.account_id=a.id;
-- Automatically provision the three accounting buckets for every new account.
CREATE FUNCTION provision_ledger_accounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO ledger_accounts(account_id,name,code,type) VALUES
 (NEW.id,'Cash / Settlement','CASH','ASSET'),
 (NEW.id,'Customer Deposits','CUSTOMER_DEPOSITS','LIABILITY'),
 (NEW.id,'Pending Customer Funds','PENDING_CUSTOMER_FUNDS','LIABILITY');
 RETURN NEW;
END; $$;
CREATE TRIGGER provision_account_ledger AFTER INSERT ON accounts FOR EACH ROW EXECUTE FUNCTION provision_ledger_accounts();
COMMIT;
-- Application responsibilities:
-- Verify webhook signatures; sanitize payloads; enforce role and account access.
-- Lock accounts with SELECT ... FOR UPDATE before spending decisions.
-- Atomically update transaction status, holds, journals and event processing.
-- Create a new journal for every posting; never append to an existing journal.
-- Use deterministic posting_key values (e.g. stripe:transaction_id:settlement).
-- Pending deposits are not posted until cleared; pending outbound payments reserve funds.
-- Refunds and returns are separate transactions referencing the original.
-- Stripe sandbox funding is independent of this simulated bank ledger.
