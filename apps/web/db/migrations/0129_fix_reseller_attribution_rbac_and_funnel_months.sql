WITH RECURSIVE account_roots AS (
  SELECT
    a."id",
    a."tenant_id",
    a."parent_account_id",
    a."id" AS root_id,
    1 AS depth,
    ARRAY[a."id"] AS seen
  FROM "accounts" a
  WHERE a."deleted_at" IS NULL
  UNION ALL
  SELECT
    ar."id",
    ar."tenant_id",
    p."parent_account_id",
    p."id" AS root_id,
    ar.depth + 1,
    ar.seen || p."id"
  FROM account_roots ar
  JOIN "accounts" p
    ON p."tenant_id" = ar."tenant_id"
   AND p."id" = ar."parent_account_id"
   AND p."deleted_at" IS NULL
  WHERE ar.depth < 25
    AND NOT (p."id" = ANY(ar.seen))
),
resolved_roots AS (
  SELECT DISTINCT ON ("tenant_id", "id")
    "tenant_id",
    "id",
    root_id
  FROM account_roots
  ORDER BY "tenant_id", "id", depth DESC
),
mismatched_milestones AS (
  SELECT
    m."id",
    CASE
      WHEN fr.root_id IS NOT NULL THEN f."account_id"
      ELSE NULL
    END AS next_account_id
  FROM "payment_milestones" m
  JOIN "funnels" f
    ON f."tenant_id" = m."tenant_id"
   AND f."id" = m."funnel_id"
  LEFT JOIN resolved_roots fr
    ON fr."tenant_id" = f."tenant_id"
   AND fr."id" = f."account_id"
  LEFT JOIN resolved_roots mr
    ON mr."tenant_id" = m."tenant_id"
   AND mr."id" = m."account_id"
  WHERE m."deleted_at" IS NULL
    AND f."deleted_at" IS NULL
    AND m."account_id" IS NOT NULL
    AND (fr.root_id IS NULL OR mr.root_id IS DISTINCT FROM fr.root_id)
    AND NOT EXISTS (
      SELECT 1 FROM "record_void_requests" rv
      WHERE rv."tenant_id" = m."tenant_id"
        AND rv."entity_type" = 'payment_milestone'
        AND rv."entity_id" = m."id"
        AND rv."status" = 'approved'
    )
)
UPDATE "payment_milestones" m
SET "account_id" = mm.next_account_id,
    "updated_at" = now()
FROM mismatched_milestones mm
WHERE m."id" = mm."id";
--> statement-breakpoint
WITH RECURSIVE account_roots AS (
  SELECT
    a."id",
    a."tenant_id",
    a."parent_account_id",
    a."id" AS root_id,
    1 AS depth,
    ARRAY[a."id"] AS seen
  FROM "accounts" a
  WHERE a."deleted_at" IS NULL
  UNION ALL
  SELECT
    ar."id",
    ar."tenant_id",
    p."parent_account_id",
    p."id" AS root_id,
    ar.depth + 1,
    ar.seen || p."id"
  FROM account_roots ar
  JOIN "accounts" p
    ON p."tenant_id" = ar."tenant_id"
   AND p."id" = ar."parent_account_id"
   AND p."deleted_at" IS NULL
  WHERE ar.depth < 25
    AND NOT (p."id" = ANY(ar.seen))
),
resolved_roots AS (
  SELECT DISTINCT ON ("tenant_id", "id")
    "tenant_id",
    "id",
    root_id
  FROM account_roots
  ORDER BY "tenant_id", "id", depth DESC
),
mismatched_products AS (
  SELECT op."id"
  FROM "opportunity_products" op
  JOIN "funnels" f
    ON f."tenant_id" = op."tenant_id"
   AND f."id" = op."funnel_id"
  LEFT JOIN resolved_roots fr
    ON fr."tenant_id" = f."tenant_id"
   AND fr."id" = f."account_id"
  LEFT JOIN resolved_roots opr
    ON opr."tenant_id" = op."tenant_id"
   AND opr."id" = op."account_id"
  WHERE f."deleted_at" IS NULL
    AND op."account_id" IS NOT NULL
    AND (fr.root_id IS NULL OR opr.root_id IS DISTINCT FROM fr.root_id)
)
UPDATE "opportunity_products" op
SET "account_id" = NULL,
    "updated_at" = now()
FROM mismatched_products mp
WHERE op."id" = mp."id";
--> statement-breakpoint
WITH RECURSIVE account_roots AS (
  SELECT
    a."id",
    a."tenant_id",
    a."parent_account_id",
    a."id" AS root_id,
    1 AS depth,
    ARRAY[a."id"] AS seen
  FROM "accounts" a
  WHERE a."deleted_at" IS NULL
  UNION ALL
  SELECT
    ar."id",
    ar."tenant_id",
    p."parent_account_id",
    p."id" AS root_id,
    ar.depth + 1,
    ar.seen || p."id"
  FROM account_roots ar
  JOIN "accounts" p
    ON p."tenant_id" = ar."tenant_id"
   AND p."id" = ar."parent_account_id"
   AND p."deleted_at" IS NULL
  WHERE ar.depth < 25
    AND NOT (p."id" = ANY(ar.seen))
),
resolved_roots AS (
  SELECT DISTINCT ON ("tenant_id", "id")
    "tenant_id",
    "id",
    root_id
  FROM account_roots
  ORDER BY "tenant_id", "id", depth DESC
),
mismatched_quote_lines AS (
  SELECT ql."id"
  FROM "quotation_line_items" ql
  JOIN "quotations" q
    ON q."tenant_id" = ql."tenant_id"
   AND q."id" = ql."quotation_id"
  JOIN "funnels" f
    ON f."tenant_id" = q."tenant_id"
   AND f."id" = q."funnel_id"
  LEFT JOIN resolved_roots fr
    ON fr."tenant_id" = f."tenant_id"
   AND fr."id" = f."account_id"
  LEFT JOIN resolved_roots qlr
    ON qlr."tenant_id" = ql."tenant_id"
   AND qlr."id" = ql."account_id"
  WHERE q."deleted_at" IS NULL
    AND q."status" <> 'void'
    AND f."deleted_at" IS NULL
    AND ql."account_id" IS NOT NULL
    AND (fr.root_id IS NULL OR qlr.root_id IS DISTINCT FROM fr.root_id)
    AND NOT EXISTS (
      SELECT 1 FROM "record_void_requests" rv
      WHERE rv."tenant_id" = q."tenant_id"
        AND rv."entity_type" = 'quotation'
        AND rv."entity_id" = q."id"
        AND rv."status" = 'approved'
    )
)
UPDATE "quotation_line_items" ql
SET "account_id" = NULL
FROM mismatched_quote_lines mql
WHERE ql."id" = mql."id";
--> statement-breakpoint
INSERT INTO "permissions" ("key", "description")
VALUES ('records.manage_all', 'Edit/delete any record (bypass ownership)')
ON CONFLICT ("key") DO UPDATE
SET "description" = COALESCE("permissions"."description", EXCLUDED."description");
--> statement-breakpoint
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_id")
SELECT r."tenant_id", r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."key" = 'records.manage_all'
WHERE (r."is_system" = true AND lower(trim(r."name")) IN ('owner', 'admin'))
   OR lower(trim(r."name")) IN ('sales admin', 'sales administrator')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
--> statement-breakpoint
UPDATE "funnels" f
SET "expected_invoice_month" = CASE f."expected_invoice_month"
  WHEN 'Jan' THEN 'January' WHEN 'Feb' THEN 'February' WHEN 'Mar' THEN 'March'
  WHEN 'Apr' THEN 'April' WHEN 'Jun' THEN 'June' WHEN 'Jul' THEN 'July'
  WHEN 'Aug' THEN 'August' WHEN 'Sep' THEN 'September' WHEN 'Sept' THEN 'September'
  WHEN 'Oct' THEN 'October' WHEN 'Nov' THEN 'November' WHEN 'Dec' THEN 'December'
END,
"updated_at" = now()
WHERE f."expected_invoice_month" IN ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Sept','Oct','Nov','Dec')
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" r
    WHERE r."tenant_id" = f."tenant_id"
      AND r."entity_type" = 'funnel'
      AND r."entity_id" = f."id"
      AND r."status" = 'approved'
  );
--> statement-breakpoint
UPDATE "payment_milestones" m
SET "expected_invoice_month" = 'September',
    "updated_at" = now()
WHERE m."expected_invoice_month" = 'Sept'
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" r
    WHERE r."tenant_id" = m."tenant_id"
      AND r."entity_type" = 'payment_milestone'
      AND r."entity_id" = m."id"
      AND r."status" = 'approved'
  );
