BEGIN;

CREATE TABLE reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiated_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','COMPLETED','FAILED')),
  stripe_records integer NOT NULL DEFAULT 0,
  plaid_records integer NOT NULL DEFAULT 0,
  matched_records integer NOT NULL DEFAULT 0,
  discrepancy_records integer NOT NULL DEFAULT 0,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE reconciliation_records (
  run_id uuid NOT NULL REFERENCES reconciliation_runs(id),
  provider text NOT NULL CHECK (provider IN ('stripe','plaid')),
  external_id text NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id),
  transaction_id uuid,
  record_type text NOT NULL,
  external_amount_cents bigint,
  external_status text,
  internal_amount_cents bigint,
  internal_status text,
  result text NOT NULL CHECK (result IN ('MATCHED','MISSING_INTERNAL_TRANSACTION','MISSING_EXTERNAL_TRANSACTION','AMOUNT_MISMATCH','STATUS_MISMATCH')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id,provider,external_id),
  FOREIGN KEY (transaction_id,account_id) REFERENCES transactions(id,account_id)
);

ALTER TABLE discrepancies ADD COLUMN reconciliation_run_id uuid REFERENCES reconciliation_runs(id);
CREATE INDEX reconciliation_records_account ON reconciliation_records(account_id,checked_at DESC);
CREATE INDEX reconciliation_runs_started ON reconciliation_runs(started_at DESC);

COMMIT;
