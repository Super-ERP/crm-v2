ALTER TABLE "stage_approval_requests" ADD COLUMN "won_quotation_id" uuid REFERENCES "quotations"("id") ON DELETE SET NULL, ADD COLUMN "won_payload" jsonb;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stage_approval_requests_won_quotation_pending_idx" ON "stage_approval_requests" ("won_quotation_id") WHERE "status" = 'pending';
