BEGIN;
-- This phase supports one virtual card per checking account. A unique index
-- protects concurrent requests and complements deterministic Stripe keys.
CREATE UNIQUE INDEX cards_one_per_account ON cards(account_id);
COMMIT;
