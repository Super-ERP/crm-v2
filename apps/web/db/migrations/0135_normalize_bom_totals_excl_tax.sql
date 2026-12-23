-- Normalize legacy tax-inclusive opportunity_products (BOM) totals to tax-exclusive net amounts
-- before recomputing funnels.amount and opportunity rollups.
--
-- Why this exists:
--   Legacy pre-0133 opportunity_products.total_price was copied from tax-inclusive
--   quotation_line_items.line_total (with discount left at 0 on opportunity_products).
--   Migration 0133 then set funnels.amount = SUM(opportunity_products.total_price),
--   which inflated tax-inclusive funnels (including Won deals) by +8% SST.
--   A handful of pre-0118 rows also stored opportunity_products.discount as a percentage (0-100)
--   instead of a flat currency amount.
--
-- This migration is forward-only, idempotent, skips approved record_void_requests (lifecycle_readonly),
-- and never drops or deletes any historical rows or retired-module tables.

-- 1. Match equal-count live non-voided tax-inclusive funnels 1-to-1 against their quotation
--    ONLY when every line matches (quantity, unit_price, total_price = line_total), then restore
--    flat line discount (stored in quotation_line_items.discount_percent) and excl-tax total_price.
WITH bom AS (
  SELECT
    op."tenant_id",
    op."funnel_id",
    count(*) AS op_rows,
    COALESCE(SUM(op."total_price"), 0)::numeric(14, 2) AS sum_tp
  FROM "opportunity_products" op
  GROUP BY op."tenant_id", op."funnel_id"
),
candidate_quotes AS (
  SELECT DISTINCT ON (b."funnel_id")
    b."tenant_id",
    b."funnel_id",
    q."id" AS quotation_id,
    q."subtotal",
    COALESCE(q."discount_total", 0) AS discount_total,
    q."tax_total",
    q."total"
  FROM bom b
  JOIN "funnels" f
    ON f."id" = b."funnel_id"
   AND f."tenant_id" = b."tenant_id"
   AND f."deleted_at" IS NULL
  JOIN "quotations" q
    ON q."tenant_id" = b."tenant_id"
   AND q."funnel_id" = b."funnel_id"
   AND q."deleted_at" IS NULL
   AND q."status"::text <> 'void'
   AND q."total" = b.sum_tp
   AND COALESCE(q."tax_total", 0) > 0
  WHERE b.op_rows = (
    SELECT count(*) FROM "quotation_line_items" qli
    WHERE qli."tenant_id" = q."tenant_id" AND qli."quotation_id" = q."id"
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
  ORDER BY
    b."funnel_id",
    CASE WHEN q."status"::text = 'won' THEN 0 WHEN q."status"::text = 'approved' THEN 1 WHEN q."status"::text <> 'rejected' THEN 2 ELSE 3 END,
    q."created_at" DESC,
    q."id" DESC
),
op_ranked AS (
  SELECT
    op."id" AS op_id,
    op."tenant_id",
    op."funnel_id",
    op."quantity",
    op."unit_price",
    op."discount",
    op."total_price",
    op."quotation_id",
    op."quotation_line_item_id",
    ROW_NUMBER() OVER (
      PARTITION BY op."funnel_id"
      ORDER BY op."total_price", op."unit_price", op."quantity", op."description", op."id"
    ) AS rn
  FROM "opportunity_products" op
  JOIN candidate_quotes cq
    ON cq."tenant_id" = op."tenant_id" AND cq."funnel_id" = op."funnel_id"
),
qli_ranked AS (
  SELECT
    qli."id" AS qli_id,
    qli."tenant_id",
    cq."funnel_id",
    cq.quotation_id,
    qli."quantity",
    qli."unit_price",
    GREATEST(0, COALESCE(qli."discount_percent", 0))::numeric(14, 2) AS flat_discount,
    qli."line_total",
    ROW_NUMBER() OVER (
      PARTITION BY cq."funnel_id"
      ORDER BY qli."line_total", qli."unit_price", qli."quantity", qli."description", qli."id"
    ) AS rn
  FROM "quotation_line_items" qli
  JOIN candidate_quotes cq
    ON cq."tenant_id" = qli."tenant_id" AND cq.quotation_id = qli."quotation_id"
),
paired AS (
  SELECT
    o.op_id,
    o."tenant_id",
    o."funnel_id",
    q.quotation_id,
    q.qli_id,
    q.flat_discount,
    GREATEST(0, ROUND(o."quantity" * o."unit_price" - q.flat_discount, 2))::numeric(14, 2) AS net_excl,
    (o."quantity" = q."quantity" AND o."unit_price" = q."unit_price" AND o."total_price" = q."line_total") AS exact_match
  FROM op_ranked o
  JOIN qli_ranked q
    ON q."tenant_id" = o."tenant_id" AND q."funnel_id" = o."funnel_id" AND q.rn = o.rn
),
valid_funnels AS (
  SELECT "funnel_id"
  FROM paired
  GROUP BY "funnel_id"
  HAVING BOOL_AND(exact_match)
)
UPDATE "opportunity_products" op
SET
  "quotation_id" = COALESCE(op."quotation_id", p.quotation_id),
  "quotation_line_item_id" = COALESCE(op."quotation_line_item_id", p.qli_id),
  "discount" = p.flat_discount,
  "total_price" = p.net_excl
FROM paired p
JOIN valid_funnels vf ON vf."funnel_id" = p."funnel_id"
WHERE op."id" = p.op_id
  AND op."tenant_id" = p."tenant_id"
  AND (
    op."total_price" IS DISTINCT FROM p.net_excl
    OR op."discount" IS DISTINCT FROM p.flat_discount
    OR op."quotation_line_item_id" IS DISTINCT FROM COALESCE(op."quotation_line_item_id", p.qli_id)
  );
--> statement-breakpoint
-- 2. Backfill reverse link quotation_line_items.opportunity_product_id from opportunity_products.
UPDATE "quotation_line_items" qli
SET "opportunity_product_id" = op."id"
FROM "opportunity_products" op
WHERE op."quotation_line_item_id" = qli."id"
  AND op."tenant_id" = qli."tenant_id"
  AND qli."opportunity_product_id" IS NULL;
--> statement-breakpoint
-- 3. Apply remaining header-level quote discount (e.g. quote.discount_total > 0 with 0 line discount)
--    onto the largest BOM line of that funnel so SUM(op.total_price) equals subtotal - discount_total.
WITH quote_targets AS (
  SELECT DISTINCT ON (op."funnel_id")
    op."tenant_id",
    op."funnel_id",
    q."subtotal",
    COALESCE(q."discount_total", 0) AS discount_total,
    (q."subtotal" - COALESCE(q."discount_total", 0))::numeric(14, 2) AS expected_net
  FROM "opportunity_products" op
  JOIN "quotations" q
    ON q."tenant_id" = op."tenant_id"
   AND q."id" = op."quotation_id"
   AND q."deleted_at" IS NULL
   AND q."status"::text <> 'void'
   AND COALESCE(q."discount_total", 0) > 0
  WHERE NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = op."tenant_id"
      AND rv."status" = 'approved'
      AND (
        (rv."entity_type" = 'funnel' AND rv."entity_id" = op."funnel_id")
        OR (rv."entity_type" = 'quotation' AND rv."entity_id" = q."id")
      )
  )
  ORDER BY op."funnel_id", q."created_at" DESC
),
bom_sums AS (
  SELECT
    op."tenant_id",
    op."funnel_id",
    COALESCE(SUM(op."total_price"), 0)::numeric(14, 2) AS sum_tp
  FROM "opportunity_products" op
  JOIN quote_targets qt
    ON qt."tenant_id" = op."tenant_id" AND qt."funnel_id" = op."funnel_id"
  GROUP BY op."tenant_id", op."funnel_id"
),
largest_line AS (
  SELECT DISTINCT ON (op."funnel_id")
    op."id" AS op_id,
    op."tenant_id",
    op."funnel_id",
    qt.discount_total
  FROM "opportunity_products" op
  JOIN quote_targets qt
    ON qt."tenant_id" = op."tenant_id" AND qt."funnel_id" = op."funnel_id"
  JOIN bom_sums bs
    ON bs."tenant_id" = op."tenant_id" AND bs."funnel_id" = op."funnel_id"
  WHERE bs.sum_tp = qt."subtotal"
    AND op."total_price" >= qt.discount_total
  ORDER BY op."funnel_id", op."total_price" DESC, op."id"
)
UPDATE "opportunity_products" op
SET
  "discount" = (COALESCE(op."discount", 0) + ll.discount_total)::numeric(14, 2),
  "total_price" = (op."total_price" - ll.discount_total)::numeric(14, 2)
FROM largest_line ll
WHERE op."id" = ll.op_id
  AND op."tenant_id" = ll."tenant_id";
--> statement-breakpoint
-- 4. Normalize unequal-count tax-inclusive funnels (e.g. merged BOM line) strictly when the
--    formula sum matches the quotation's exact excl-tax net total.
WITH bom AS (
  SELECT
    op."tenant_id",
    op."funnel_id",
    COALESCE(SUM(op."total_price"), 0)::numeric(14, 2) AS sum_tp,
    COALESCE(SUM(GREATEST(0, ROUND(op."quantity" * op."unit_price" - COALESCE(op."discount", 0), 2))), 0)::numeric(14, 2) AS sum_excl
  FROM "opportunity_products" op
  GROUP BY op."tenant_id", op."funnel_id"
  HAVING COALESCE(SUM(op."total_price"), 0)::numeric(14, 2)
       IS DISTINCT FROM COALESCE(SUM(GREATEST(0, ROUND(op."quantity" * op."unit_price" - COALESCE(op."discount", 0), 2))), 0)::numeric(14, 2)
),
eligible_funnels AS (
  SELECT b."tenant_id", b."funnel_id"
  FROM bom b
  JOIN "funnels" f
    ON f."id" = b."funnel_id"
   AND f."tenant_id" = b."tenant_id"
   AND f."deleted_at" IS NULL
  WHERE EXISTS (
    SELECT 1 FROM "quotations" q
    WHERE q."tenant_id" = b."tenant_id"
      AND q."funnel_id" = b."funnel_id"
      AND q."deleted_at" IS NULL
      AND q."status"::text <> 'void'
      AND COALESCE(q."tax_total", 0) > 0
      AND q."total" = b.sum_tp
      AND ROUND(q."subtotal" - COALESCE(q."discount_total", 0), 2) = b.sum_excl
  )
    AND NOT EXISTS (
      SELECT 1 FROM "record_void_requests" rv
      WHERE rv."tenant_id" = f."tenant_id"
        AND rv."entity_type" = 'funnel'
        AND rv."entity_id" = f."id"
        AND rv."status" = 'approved'
    )
)
UPDATE "opportunity_products" op
SET "total_price" = GREATEST(0, ROUND(op."quantity" * op."unit_price" - COALESCE(op."discount", 0), 2))::numeric(14, 2)
FROM eligible_funnels ef
WHERE op."tenant_id" = ef."tenant_id"
  AND op."funnel_id" = ef."funnel_id"
  AND op."total_price" IS DISTINCT FROM GREATEST(0, ROUND(op."quantity" * op."unit_price" - COALESCE(op."discount", 0), 2))::numeric(14, 2);
--> statement-breakpoint
-- 5. Convert legacy percentage-stored opportunity_products.discount (0-100%) to flat currency
--    discount when total_price already equals qty * unit_price * (1 - discount / 100).
UPDATE "opportunity_products" op
SET "discount" = GREATEST(0, ROUND(op."quantity" * op."unit_price" - op."total_price", 2))::numeric(14, 2)
WHERE op."discount" > 0
  AND op."discount" <= 100
  AND op."quotation_line_item_id" IS NULL
  AND ROUND(op."quantity" * op."unit_price" * (1 - op."discount" / 100.0), 2) = op."total_price"
  AND op."total_price" IS DISTINCT FROM GREATEST(0, ROUND(op."quantity" * op."unit_price" - op."discount", 2))::numeric(14, 2)
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = op."tenant_id"
      AND rv."entity_type" = 'funnel'
      AND rv."entity_id" = op."funnel_id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
-- 6. Recompute funnels.amount (and estimated_amount for Won funnels) from normalized excl-tax BOM totals.
WITH bom_totals AS (
  SELECT
    op."tenant_id",
    op."funnel_id",
    COALESCE(SUM(op."total_price"), 0)::numeric(14, 2) AS total
  FROM "opportunity_products" op
  GROUP BY op."tenant_id", op."funnel_id"
)
UPDATE "funnels" f
SET
  "amount" = bt.total,
  "estimated_amount" = CASE WHEN f."status" = 'won' THEN bt.total ELSE f."estimated_amount" END,
  "updated_at" = now()
FROM bom_totals bt
WHERE bt."tenant_id" = f."tenant_id"
  AND bt."funnel_id" = f."id"
  AND f."deleted_at" IS NULL
  AND (
    f."amount" IS DISTINCT FROM bt.total
    OR (f."status" = 'won' AND f."estimated_amount" IS DISTINCT FROM bt.total)
  )
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" rv
    WHERE rv."tenant_id" = f."tenant_id"
      AND rv."entity_type" = 'funnel'
      AND rv."entity_id" = f."id"
      AND rv."status" = 'approved'
  );
--> statement-breakpoint
-- 7. Recompute parent opportunities rollups so Opportunity totals stay aligned with corrected Funnels.
UPDATE "opportunities" o
SET
  "estimated_totals_by_currency" = COALESCE((
    SELECT jsonb_agg(jsonb_build_object('currency', s."currency", 'total', s."total") ORDER BY s."currency")
    FROM (
      SELECT f."currency", COALESCE(SUM(COALESCE(f."amount", f."estimated_amount")), 0)::numeric(14, 2)::text AS "total"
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
        SELECT SUM(COALESCE(f."amount", f."estimated_amount"))::numeric(14, 2)
        FROM "funnels" f
        WHERE f."tenant_id" = o."tenant_id"
          AND f."opportunity_id" = o."id"
          AND f."deleted_at" IS NULL
          AND f."status" <> 'lost'
      ), 0::numeric(14, 2))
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
