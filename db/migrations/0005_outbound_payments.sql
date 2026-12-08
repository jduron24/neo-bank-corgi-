BEGIN;

ALTER TABLE external_bank_accounts ADD CONSTRAINT external_bank_accounts_id_account_unique UNIQUE (id, account_id);

CREATE TABLE outbound_payments (
  transaction_id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  recipient_bank_account_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  plaid_authorization_id text UNIQUE,
  plaid_transfer_id text UNIQUE,
  provider_status text NOT NULL DEFAULT 'not_submitted',
  initiation_state text NOT NULL DEFAULT 'RESERVED' CHECK (initiation_state IN ('RESERVED','AUTHORIZING','AUTHORIZED','SUBMITTING','SUBMITTED','UNKNOWN','DECLINED')),
  attempt_started_at timestamptz,
  last_event_id bigint NOT NULL DEFAULT 0,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key),
  FOREIGN KEY (transaction_id, account_id) REFERENCES transactions(id, account_id),
  FOREIGN KEY (recipient_bank_account_id, account_id) REFERENCES external_bank_accounts(id, account_id)
);

CREATE TABLE plaid_transfer_sync_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  after_id bigint NOT NULL DEFAULT 0 CHECK (after_id >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO plaid_transfer_sync_state(singleton, after_id) VALUES (true, 0);

CREATE INDEX outbound_payments_recipient ON outbound_payments(recipient_bank_account_id, created_at DESC);

COMMIT;
