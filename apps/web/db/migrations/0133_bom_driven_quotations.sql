-- BOM-driven quotations:
-- 1. Add BOM versioning on funnels and quotations + BOM line FK on quotation_line_items.
-- 2. Migrate legacy 'sent' quotations to 'approved' (enum value kept unused for safety).
-- 3. Backfill empty BOMs from legacy primary (or latest won/approved) quotations.
-- 4. Backfill quotation_line_items.opportunity_product_id from opportunity_products.
-- 5. Stamp bom_version = 1 on live quotations so existing 4a/Won funnels stay valid.
-- 6. Ensure stage 4a requires 'quote' across all tenant pipelines.
-- 7. Drop obsolete primary_quotation_id, deal_scope_mode, and is_primary columns.

ALTER TABLE "funnels"
  ADD COLUMN IF NOT EXISTS "bom_version" integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE "quotations"
  ADD COLUMN IF NOT EXISTS "bom_version" integer,
  ADD COLUMN IF NOT EXISTS "bom_superseded_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "bom_superseded_by_id" uuid REFERENCES "quotations"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotations_bom_superseded_by_idx"
  ON "quotations" ("bom_superseded_by_id")
  WHERE "bom_superseded_by_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "quotation_line_items"
  ADD COLUMN IF NOT EXISTS "opportunity_product_id" uuid REFERENCES "opportunity_products"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotation_line_items_opp_product_idx"
  ON "quotation_line_items" ("tenant_id", "opportunity_product_id")
  WHERE "opportunity_product_id" IS NOT NULL;
--> statement-breakpoint
-- Skip voided quotations (lifecycle_readonly blocks updates on approved record_void_requests).
UPDATE "quotations" q
SET "status" = 'approved',
    "updated_at" = now()
WHERE q."status" = 'sent'
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = q."tenant_id"
      AND rv."entity_type" = 'quotation'
      AND rv."entity_id" = q."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
-- Backfill empty BOMs for live funnels that have a legacy primary (or latest won/approved) quotation.
WITH source_quotes AS (
  SELECT DISTINCT ON (f."id")
    f."tenant_id",
    f."id" AS funnel_id,
    q."id" AS quotation_id
  FROM "funnels" f
  JOIN "quotations" q
    ON q."tenant_id" = f."tenant_id"
   AND q."funnel_id" = f."id"
   AND q."deleted_at" IS NULL
   AND q."status" IN ('won', 'approved')
  WHERE f."deleted_at" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "opportunity_products" op
      WHERE op."tenant_id" = f."tenant_id"
        AND op."funnel_id" = f."id"
    )
    AND NOT EXISTS (
      SELECT 1 FROM "record_void_requests" rv
      WHERE rv."tenant_id" = f."tenant_id"
        AND rv."status" = 'approved'
        AND (
          (rv."entity_type" = 'funnel' AND rv."entity_id" = f."id")
          OR (rv."entity_type" = 'quotation' AND rv."entity_id" = q."id")
        )
    )
    AND EXISTS (
      SELECT 1 FROM "quotation_line_items" qli
      WHERE qli."tenant_id" = q."tenant_id"
        AND qli."quotation_id" = q."id"
    )
  ORDER BY
    f."id",
    CASE WHEN q."id" = f."primary_quotation_id" THEN 0 ELSE 1 END,
    CASE WHEN q."status" = 'won' THEN 0 ELSE 1 END,
    q."created_at" DESC,
    q."id" DESC
)
INSERT INTO "opportunity_products" (
  "tenant_id",
  "funnel_id",
  "account_id",
  "quotation_id",
  "quotation_line_item_id",
  "product_id",
  "project_nature_code",
  "description",
  "quantity",
  "unit_price",
  "discount",
  "total_price",
  "product_category",
  "uom",
  "sort_order"
)
SELECT
  sq."tenant_id",
  sq.funnel_id,
  qli."account_id",
  sq.quotation_id,
  qli."id",
  qli."product_id",
  qli."project_nature_code",
  qli."description",
  qli."quantity",
  qli."unit_price",
  COALESCE(qli."discount_percent", 0),
  GREATEST(0, ROUND(qli."quantity" * qli."unit_price" - COALESCE(qli."discount_percent", 0), 2)),
  p."product_code",
  qli."uom",
  qli."sort_order"
FROM source_quotes sq
JOIN "quotation_line_items" qli
  ON qli."tenant_id" = sq."tenant_id"
 AND qli."quotation_id" = sq.quotation_id
LEFT JOIN "products" p
  ON p."id" = qli."product_id"
 AND p."tenant_id" = qli."tenant_id"
 AND p."deleted_at" IS NULL;
--> statement-breakpoint
-- Recompute funnels.amount strictly from BOM for any live non-voided funnel that has BOM rows.
WITH bom_totals AS (
  SELECT
    op."tenant_id",
    op."funnel_id",
    COALESCE(SUM(op."total_price"), 0)::numeric(14, 2) AS total
  FROM "opportunity_products" op
  GROUP BY op."tenant_id", op."funnel_id"
)
UPDATE "funnels" f
SET "amount" = bt.total,
    "estimated_amount" = CASE WHEN f."status" = 'won' THEN bt.total ELSE f."estimated_amount" END,
    "updated_at" = now()
FROM bom_totals bt
WHERE bt."tenant_id" = f."tenant_id"
  AND bt."funnel_id" = f."id"
  AND f."deleted_at" IS NULL
  AND f."amount" IS DISTINCT FROM bt.total
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = f."tenant_id"
      AND rv."entity_type" = 'funnel'
      AND rv."entity_id" = f."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
-- Backfill reverse link quotation_line_items.opportunity_product_id from opportunity_products.
UPDATE "quotation_line_items" qli
SET "opportunity_product_id" = op."id"
FROM "opportunity_products" op
WHERE op."quotation_line_item_id" = qli."id"
  AND op."tenant_id" = qli."tenant_id"
  AND qli."opportunity_product_id" IS NULL;
--> statement-breakpoint
-- Stamp bom_version = 1 on live non-voided quotations so existing 4a/Won funnels stay valid.
UPDATE "quotations" q
SET "bom_version" = 1
WHERE q."deleted_at" IS NULL
  AND q."status" IN ('draft', 'pending_approval', 'approved', 'won')
  AND q."bom_version" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = q."tenant_id"
      AND rv."entity_type" = 'quotation'
      AND rv."entity_id" = q."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
-- Ensure stage 4a requires 'quote' in every tenant pipeline.
UPDATE "pipeline_stages"
SET "required_fields" = CASE
  WHEN COALESCE("required_fields", '[]'::jsonb) @> '["quote"]'::jsonb
    THEN COALESCE("required_fields", '[]'::jsonb)
  ELSE COALESCE("required_fields", '[]'::jsonb) || '["quote"]'::jsonb
END
WHERE lower("code"::text) = '4a';
--> statement-breakpoint
DROP INDEX IF EXISTS "quotations_primary_uq";
--> statement-breakpoint
ALTER TABLE "funnels" DROP CONSTRAINT IF EXISTS "funnels_deal_scope_mode_chk";
--> statement-breakpoint
ALTER TABLE "funnels"
  DROP COLUMN IF EXISTS "primary_quotation_id",
  DROP COLUMN IF EXISTS "deal_scope_mode";
--> statement-breakpoint
ALTER TABLE "quotations"
  DROP COLUMN IF EXISTS "is_primary";
