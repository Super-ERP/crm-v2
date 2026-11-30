CREATE INDEX IF NOT EXISTS "accounts_tenant_parent_idx"
  ON "accounts" ("tenant_id", "parent_account_id")
  WHERE "deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "quotations" DROP CONSTRAINT IF EXISTS "quotations_bill_to_account_id_accounts_id_fk";
--> statement-breakpoint
ALTER TABLE "quotations"
  ADD CONSTRAINT "quotations_tenant_bill_to_account_fk"
  FOREIGN KEY ("tenant_id", "bill_to_account_id")
  REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "quotation_line_items"
  ADD COLUMN IF NOT EXISTS "account_id" uuid,
  ADD CONSTRAINT "quotation_line_items_tenant_account_fk"
  FOREIGN KEY ("tenant_id", "account_id")
  REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotation_line_items_account_idx"
  ON "quotation_line_items" ("tenant_id", "account_id")
  WHERE "account_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "opportunity_products"
  ADD COLUMN IF NOT EXISTS "account_id" uuid,
  ADD CONSTRAINT "opportunity_products_tenant_account_fk"
  FOREIGN KEY ("tenant_id", "account_id")
  REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "opportunity_products_account_idx"
  ON "opportunity_products" ("tenant_id", "account_id")
  WHERE "account_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "payment_milestones"
  ADD COLUMN IF NOT EXISTS "account_id" uuid,
  ADD COLUMN IF NOT EXISTS "opportunity_product_id" uuid REFERENCES "opportunity_products"("id") ON DELETE SET NULL,
  ADD CONSTRAINT "payment_milestones_tenant_account_fk"
  FOREIGN KEY ("tenant_id", "account_id")
  REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_milestones_account_idx"
  ON "payment_milestones" ("tenant_id", "account_id")
  WHERE "account_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_milestones_opportunity_product_idx"
  ON "payment_milestones" ("opportunity_product_id")
  WHERE "opportunity_product_id" IS NOT NULL;
--> statement-breakpoint
UPDATE "payment_milestones" m
SET "account_id" = COALESCE(q."bill_to_account_id", f."account_id")
FROM "funnels" f
LEFT JOIN "quotations" q
  ON q."id" = f."primary_quotation_id"
 AND q."tenant_id" = f."tenant_id"
WHERE m."tenant_id" = f."tenant_id"
  AND m."funnel_id" = f."id"
  AND m."account_id" IS NULL
  AND m."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" r
    WHERE r."tenant_id" = m."tenant_id"
      AND r."entity_type" = 'payment_milestone'
      AND r."entity_id" = m."id"
      AND r."status" = 'approved'
  );
--> statement-breakpoint
UPDATE "payment_milestones" m
SET "account_id" = p."account_id"
FROM "projects" p
WHERE m."tenant_id" = p."tenant_id"
  AND m."project_id" = p."id"
  AND m."funnel_id" IS NULL
  AND m."account_id" IS NULL
  AND m."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" r
    WHERE r."tenant_id" = m."tenant_id"
      AND r."entity_type" = 'payment_milestone'
      AND r."entity_id" = m."id"
      AND r."status" = 'approved'
  );
--> statement-breakpoint
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('quotation_line_items','accounts','account_id'),
    ('opportunity_products','accounts','account_id'),
    ('payment_milestones','accounts','account_id')
  ) x(child_table,parent_table,column_name)
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'lifecycle_parent_' || item.column_name, item.child_table);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_inactive_record_parent(%L,%L)',
      'lifecycle_parent_' || item.column_name,
      item.child_table,
      item.parent_table,
      item.column_name
    );
  END LOOP;
END $$;
