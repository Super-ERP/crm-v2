ALTER TABLE "opportunity_products"
  ADD COLUMN IF NOT EXISTS "quotation_id" uuid REFERENCES "quotations"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "quotation_line_item_id" uuid REFERENCES "quotation_line_items"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "project_nature_code" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "opportunity_products_quotation_idx"
  ON "opportunity_products" ("tenant_id", "quotation_id")
  WHERE "quotation_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "opportunity_products_line_item_idx"
  ON "opportunity_products" ("tenant_id", "quotation_line_item_id")
  WHERE "quotation_line_item_id" IS NOT NULL;
--> statement-breakpoint
-- JIE-25: Void-safely unset <4a unapproved primary quotations that have 0 active milestones.
-- Grandfathers 4a, Won, Lost, KIV, and any <4a funnel with active payment milestones.
UPDATE "funnels" f
SET "primary_quotation_id" = NULL,
    "amount" = NULL,
    "updated_at" = now()
FROM "quotations" q, "pipeline_stages" ps
WHERE q."tenant_id" = f."tenant_id"
  AND q."funnel_id" = f."id"
  AND f."primary_quotation_id" = q."id"
  AND ps."id" = f."current_stage_id"
  AND ps."tenant_id" = f."tenant_id"
  AND q."deleted_at" IS NULL
  AND q."status"::text NOT IN ('approved', 'sent', 'accepted')
  AND f."deleted_at" IS NULL
  AND f."status" = 'open'
  AND ps."code" IN ('0e', '1d', '2c', '3b')
  AND NOT EXISTS (
    SELECT 1 FROM "payment_milestones" pm
    WHERE pm."tenant_id" = f."tenant_id"
      AND (pm."funnel_id" = f."id" OR pm."quotation_id" = q."id")
      AND pm."deleted_at" IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = f."tenant_id"
      AND rv."status" = 'approved'
      AND (
        (rv."entity_type" = 'funnel' AND rv."entity_id" = f."id")
        OR (rv."entity_type" = 'quotation' AND rv."entity_id" = q."id")
      )
  );
--> statement-breakpoint
UPDATE "quotations" q
SET "is_primary" = false,
    "updated_at" = now()
FROM "funnels" f, "pipeline_stages" ps
WHERE f."tenant_id" = q."tenant_id"
  AND f."id" = q."funnel_id"
  AND ps."id" = f."current_stage_id"
  AND ps."tenant_id" = f."tenant_id"
  AND q."is_primary" = true
  AND q."deleted_at" IS NULL
  AND q."status"::text NOT IN ('approved', 'sent', 'accepted')
  AND f."deleted_at" IS NULL
  AND f."status" = 'open'
  AND ps."code" IN ('0e', '1d', '2c', '3b')
  AND NOT EXISTS (
    SELECT 1 FROM "payment_milestones" pm
    WHERE pm."tenant_id" = f."tenant_id"
      AND (pm."funnel_id" = f."id" OR pm."quotation_id" = q."id")
      AND pm."deleted_at" IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = q."tenant_id"
      AND rv."status" = 'approved'
      AND (
        (rv."entity_type" = 'funnel' AND rv."entity_id" = f."id")
        OR (rv."entity_type" = 'quotation' AND rv."entity_id" = q."id")
      )
  );
--> statement-breakpoint
DO $$
BEGIN
  DROP TRIGGER IF EXISTS lifecycle_parent_quotation_id ON "opportunity_products";
  CREATE TRIGGER lifecycle_parent_quotation_id
    BEFORE INSERT OR UPDATE ON "opportunity_products"
    FOR EACH ROW EXECUTE FUNCTION guard_inactive_record_parent('quotations', 'quotation_id');
END $$;
