BEGIN;
-- The product currently permits one checking account per business. A database
-- constraint also closes the race between concurrent account-opening requests.
CREATE UNIQUE INDEX accounts_one_per_business ON accounts(business_id);
COMMIT;
