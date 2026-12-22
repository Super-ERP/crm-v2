-- Operational reversals & integrity:
-- 1. Convert projects_code_uq to a partial unique index (deleted_at IS NULL)
--    so voiding a Project no longer permanently bricks recreating one on the same Funnel.
-- 2. Add reversal_requests table for Undo Won and Revert Invoiced approval workflows.

ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_code_uq";
--> statement-breakpoint
DROP INDEX IF EXISTS "projects_code_uq";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "projects_code_uq"
  ON "projects" ("tenant_id", "project_code")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reversal_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "kind" text NOT NULL CHECK ("kind" IN ('undo_won', 'revert_invoiced')),
  "entity_id" uuid NOT NULL,
  "funnel_id" uuid REFERENCES "funnels"("id") ON DELETE SET NULL,
  "requester_member_id" text NOT NULL REFERENCES "member"("id") ON DELETE RESTRICT,
  "status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled')),
  "reason" text NOT NULL,
  "decision_note" text,
  "decided_by_member_id" text REFERENCES "member"("id") ON DELETE SET NULL,
  "decided_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "reversal_requests_pending_uq"
  ON "reversal_requests" ("tenant_id", "kind", "entity_id")
  WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reversal_requests_tenant_status_created_idx"
  ON "reversal_requests" ("tenant_id", "status", "created_at" DESC);
--> statement-breakpoint
ALTER TABLE "reversal_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reversal_requests" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'reversal_requests' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_isolation" ON "reversal_requests"
      USING ("tenant_id" = current_setting('app.current_tenant', true))
      WITH CHECK ("tenant_id" = current_setting('app.current_tenant', true));
  END IF;
END $$;
