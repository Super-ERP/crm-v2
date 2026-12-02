-- JIE-116: an account can be Reseller + Client or Reseller + Prospect. Client vs
-- Prospect stays is_customer (true/false, mutually exclusive); a plain reseller
-- may have neither (null). End-user accounts must be Client or Prospect.
ALTER TABLE accounts ALTER COLUMN is_customer DROP NOT NULL;
--> statement-breakpoint
-- Legacy imports stored "prospect" as the account type; it is a customer status.
UPDATE accounts SET account_type = 'client', is_customer = false
WHERE account_type = 'prospect' AND deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE accounts ADD CONSTRAINT accounts_end_user_customer_status
  CHECK (account_type = 'reseller' OR is_customer IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE accounts VALIDATE CONSTRAINT accounts_end_user_customer_status;
