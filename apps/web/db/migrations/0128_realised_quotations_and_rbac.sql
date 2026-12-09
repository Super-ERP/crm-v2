DROP INDEX IF EXISTS "quotations_won_uq";
--> statement-breakpoint
ALTER TABLE "funnels"
  ADD COLUMN IF NOT EXISTS "deal_scope_mode" text NOT NULL DEFAULT 'synced';
ALTER TABLE "funnels" DROP CONSTRAINT IF EXISTS "funnels_deal_scope_mode_chk";
ALTER TABLE "funnels"
  ADD CONSTRAINT "funnels_deal_scope_mode_chk"
  CHECK ("deal_scope_mode" IN ('synced', 'independent'));
--> statement-breakpoint
ALTER TABLE "quotations"
  ADD COLUMN IF NOT EXISTS "realisation_kind" text;
ALTER TABLE "quotations" DROP CONSTRAINT IF EXISTS "quotations_realisation_kind_chk";
ALTER TABLE "quotations"
  ADD CONSTRAINT "quotations_realisation_kind_chk"
  CHECK ("realisation_kind" IS NULL OR "realisation_kind" IN ('full', 'partial', 'addendum'));
UPDATE "quotations" q
SET "realisation_kind" = 'full'
WHERE q."status" = 'won'
  AND q."realisation_kind" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = q."tenant_id"
      AND rv."entity_type" = 'quotation'
      AND rv."entity_id" = q."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
INSERT INTO "permissions" ("key") VALUES ('records.manage_all') ON CONFLICT ("key") DO NOTHING;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_id")
SELECT r."tenant_id", r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."key" = 'records.manage_all'
WHERE lower(r."name") IN ('sales admin', 'sales administrator')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
--> statement-breakpoint
UPDATE "opportunities" o
SET
  "estimated_totals_by_currency" = COALESCE((
    SELECT jsonb_agg(jsonb_build_object('currency', s."currency", 'total', s."total") ORDER BY s."currency")
    FROM (
      SELECT f."currency", COALESCE(SUM(COALESCE(f."amount", f."estimated_amount")), 0)::numeric(14,2)::text AS "total"
      FROM "funnels" f
      WHERE f."tenant_id" = o."tenant_id"
        AND f."opportunity_id" = o."id"
        AND f."deleted_at" IS NULL
        AND f."status" <> 'lost'
      GROUP BY f."currency"
    ) s
  ), '[]'::jsonb),
  "total_estimated_funnel_amount" = (
    CASE
      WHEN (
        SELECT COUNT(DISTINCT f."currency")
        FROM "funnels" f
        WHERE f."tenant_id" = o."tenant_id"
          AND f."opportunity_id" = o."id"
          AND f."deleted_at" IS NULL
          AND f."status" <> 'lost'
      ) > 1 THEN NULL
      ELSE COALESCE((
        SELECT SUM(COALESCE(f."amount", f."estimated_amount"))::numeric(14,2)
        FROM "funnels" f
        WHERE f."tenant_id" = o."tenant_id"
          AND f."opportunity_id" = o."id"
          AND f."deleted_at" IS NULL
          AND f."status" <> 'lost'
      ), 0::numeric(14,2))
    END
  )
WHERE o."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = o."tenant_id"
      AND rv."entity_type" = 'opportunity'
      AND rv."entity_id" = o."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
CREATE OR REPLACE VIEW v_billing_forecast
WITH (security_invoker = true) AS
SELECT
  o.tenant_id,
  o.id                                       AS funnel_id,
  o.name                                     AS opportunity_name,
  o.account_id,
  o.owner_member_id,
  o.pipeline_id,
  fs.code                                    AS stage_code,
  fs.name                                    AS stage_name,
  fs.probability,
  o.currency,
  o.expected_close_date,
  (date_trunc('month', o.expected_close_date))::date AS forecast_month,
  COALESCE(o.amount, o.estimated_amount, 0)::numeric(14, 2)
                                             AS opportunity_value,
  ROUND(
    COALESCE(o.amount, o.estimated_amount, 0) * fs.probability / 100.0,
    2
  )                                          AS weighted_value,
  o.recognized_percent,
  ROUND(
    COALESCE(o.amount, o.estimated_amount, 0)
      * fs.probability / 100.0
      * COALESCE(o.recognized_percent, 100) / 100.0,
    2
  )                                          AS recognized_weighted_value
FROM funnels o
JOIN pipeline_stages fs ON fs.id = o.current_stage_id
WHERE o.deleted_at IS NULL
  AND o.tenant_id = current_setting('app.current_tenant', true)
  AND fs.include_in_forecast = true
  AND fs.kind IN ('OPEN', 'WON');
--> statement-breakpoint
CREATE OR REPLACE VIEW v_pipeline_summary
WITH (security_invoker = true) AS
SELECT
  o.tenant_id,
  o.pipeline_id,
  fs.code        AS stage_code,
  fs.name        AS stage_name,
  fs.kind        AS stage_kind,
  fs.sort_order,
  COUNT(*)                       AS opportunity_count,
  COALESCE(SUM(COALESCE(o.amount, o.estimated_amount)), 0)     AS total_amount,
  COALESCE(SUM(COALESCE(o.amount, o.estimated_amount) * fs.probability / 100.0), 0)::numeric(14, 2)
                                 AS weighted_amount,
  o.currency,
  o.owner_member_id
FROM funnels o
JOIN pipeline_stages fs ON fs.id = o.current_stage_id
WHERE o.deleted_at IS NULL
  AND o.tenant_id = current_setting('app.current_tenant', true)
GROUP BY o.tenant_id, o.pipeline_id, o.currency, o.owner_member_id, fs.code, fs.name, fs.kind, fs.sort_order;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT ON v_billing_forecast, v_pipeline_summary TO crm_app;
  END IF;
END $$;
