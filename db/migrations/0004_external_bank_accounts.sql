BEGIN;

CREATE TABLE external_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id),
  provider text NOT NULL DEFAULT 'plaid' CHECK (provider = 'plaid'),
  plaid_item_id text NOT NULL,
  plaid_account_id text NOT NULL,
  access_token_encrypted text NOT NULL,
  institution_name text NOT NULL,
  account_name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('checking', 'savings')),
  account_mask text CHECK (account_mask ~ '^[0-9]{2,4}$'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ERROR', 'DISCONNECTED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, plaid_item_id, plaid_account_id),
  UNIQUE (account_id, provider, plaid_account_id)
);

CREATE INDEX external_bank_accounts_account ON external_bank_accounts(account_id, created_at DESC);

COMMIT;
