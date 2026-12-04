# Per-product milestone totals and the production migration: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In Cycle 1, every payment milestone belongs to a Funnel product, and each product's milestones add up exactly to that product's total. Production data is migrated to fit, and the migration is proven on a local copy of production before release.

**Architecture:**
- A pure rule in `lib/billing-schedule.ts` checks the per-product totals. The billing-schedule service, the stage gates and the single-milestone actions all call it.
- Product List rows keep their IDs across quotation revisions, so milestone links survive a Primary switch.
- A one-time script rebuilds each Funnel's Product List from its source quotation (net of tax) and links existing milestones to products. It links in three tiers of certainty, and has dry-run and apply modes.
- Migration 0125 normalises month names.

**Tech Stack:** Next.js 16, Drizzle, PostgreSQL (FORCE RLS, `runInTenant`, `withBusinessMutation`), Vitest, tsx.

**Spec:** this conversation's decisions, recorded in `docs/operations/2026-12-04-cycle1-data-migration-plan.md` (to be updated in Task 7).
- Milestones are tied to a product total, not to a quotation line.
- A product can be split across several milestones.
- The deal total still equals Product List = Primary net.
- The Product List comes from the quotation at the time it was Won.
- Existing milestones are linked to products.
- Tested on production data locally first.

## Global Constraints

- Work on `feat/p1-cycle1` in `/home/jienweng/.t3/worktrees/crm-v2/p1-cycle1`. Never push. Never write to production; the release happens 13–16 Dec 2026.
- Local production copy: database `crm_mig` in container `crm-p1-test-db` (127.0.0.1:5492, user `postgres`, password from `docker exec crm-p1-test-db printenv POSTGRES_PASSWORD`). It's restored from `crm-after-esmbhd-line-link-20261204T100110Z.dump`, with migrations 0117–0124 applied.
- Money is compared in whole cents (`toCents`). Amounts are excluding tax.
- The rule applies only when the Funnel has at least one Product List row. Funnels without products keep the deal-total rule alone.
- The product link is classification, not finance data: it may be set on invoiced or finance-linked (locked) milestones. Every other locked-row field stays frozen.
- Copy:
  - Missing product: `Pick a product for milestone "<title>".`
  - Mismatch: `<product description>: milestones total <RM x>, must equal the product total <RM y> excluding tax.`
  - Over-allocation on single add/edit: `Milestones for <product description> would exceed its product total.`
- Verification: `pnpm run test:unit` in `apps/web`; DB tests through `pnpm run test:db` with `TEST_DATABASE_ADMIN_URL`/`TEST_DATABASE_URL` pointed at a scratch database on port 5492, never `crm_mig`.

## Review Focus

1. **A Primary switch to a revised quotation with the same products.** Milestone links must survive. Task 3 test `keeps product row ids across a revision`.
2. **Invoiced imported milestones with no product on a multi-product deal.** Saving must stay possible once the Sales Admin picks a product for them. Task 2 test `allows linking a product on a locked milestone`.
3. **A product with total 0** (free line). It needs no milestone; zero is not a mismatch. Task 1 test `ignores zero-total products with no milestones`.
4. **Mark as Won on a multi-product Funnel with no milestones.** The seeded plan must be one milestone per product, not a single 100% row. Task 2 test `seeds one milestone per product`.
5. **Rounding.** Product totals are the cent-exact allocation of the net (`quotationItemAllocations`). A plan that splits a product 1/3 each must still sum exactly. Task 1 test `sums in cents without float drift`.

---

### Task 1: Per-product rule (pure)

**Files:**
- Modify: `apps/web/lib/billing-schedule.ts`
- Test: `apps/web/tests/billing-schedule.test.ts`

**Interfaces:**
- Produces:
  - `type ProductTotal = { id: string; description: string; totalPrice: string }`
  - `summarizeMilestonesByProduct(rows: BillingScheduleInput[], products: ProductTotal[]): { productId: string; description: string; productCents: number; milestoneCents: number }[]`. Returns products in input order; rows with no `opportunityProductId` are not counted.
  - `validateProductAllocation(rows: BillingScheduleInput[], products: ProductTotal[]): void`. Does nothing when `products` is empty. Otherwise it throws the first missing-product error in row order, then the first mismatch in product order.
  - `exceedsProductTotal(products: ProductTotal[], productId: string, otherCents: number, newCents: number): boolean`.
  - `formatRinggit(cents: number): string`: `"RM 90,000.00"`, used in the messages.

- [ ] **Step 1: Write failing tests** in `billing-schedule.test.ts` under `describe("per-product allocation")`:
  - `passes when Training 10,000 = 1 row and PS 100,000 = 30k+40k+30k`
  - `rejects a row without a product`: message `Pick a product for milestone "Deposit".`
  - `rejects PS at 90,000`: message `PS: milestones total RM 90,000.00, must equal the product total RM 100,000.00 excluding tax.`
  - `does nothing when the Funnel has no products`
  - `ignores zero-total products with no milestones`
  - `sums in cents without float drift`: product 100.00 split 33.33 + 33.33 + 33.34 passes.
  - `summarizeMilestonesByProduct returns milestone and product cents per product`
  - `exceedsProductTotal is true only above the product total`
- [ ] **Step 2:** `pnpm vitest run tests/billing-schedule.test.ts`. Expected: FAIL (functions not exported).
- [ ] **Step 3:** Implement the three functions with the signatures above. Use the file's existing cents helpers.
- [ ] **Step 4:** Rerun. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cycle1): per-product milestone total rule`.

### Task 2: Enforce the rule on every milestone write

**Files:**
- Modify:
  - `apps/web/server/services/billing-schedule.ts` (`saveBillingSchedule`, `assertBillingScheduleForFunnel`)
  - `apps/web/app/(app)/payment-milestones/actions.ts` (`createFunnelMilestone`, `updateFunnelMilestone`)
  - `apps/web/server/services/quotation-won.ts` (`seedDefaultMilestone`)
- Test: `apps/web/tests/flexible-milestones-db.test.ts` (extend). Mirror the `billing-schedule-service.test.ts` mocks where that suite already covers `saveBillingSchedule`.

**Interfaces:**
- Consumes: Task 1 functions.
- Produces:
  - `loadFunnelProductTotals(tx: Tx, tenantId: string, funnelId: string): Promise<ProductTotal[]>` (exported from `server/services/billing-schedule.ts`, ordered by `sort_order, id`).

- [ ] **Step 1: Write failing DB tests:**
  - `saveBillingSchedule rejects a plan whose PS milestones total 90,000`
  - `saveBillingSchedule rejects a row with no product when the Funnel has products`
  - `saveBillingSchedule accepts PS split into three`
  - `allows linking a product on a locked milestone`: an invoiced row with no product gets `opportunityProductId` set and saves. Changing its amount still throws `Milestones with finance history only allow invoice month and year updates.`
  - `assertBillingScheduleForFunnel blocks 4a / Won when a product is off`
  - `createFunnelMilestone requires a product and rejects exceeding it`
  - `seeds one milestone per product` (Mark as Won with 2 products, no milestones: 2 rows, amounts = product totals, each linked)
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the enforcement:
  - **In `saveBillingSchedule`:** after the deal-total check, call `validateProductAllocation(input.rows, await loadFunnelProductTotals(...))`. In the locked-row comparison, drop `oppProductChanged` from the throw condition. In the locked-row update branch, also set `opportunityProductId` when it's submitted. Validate that ID with the existing product-ownership query: include locked rows in `requestedProductIds`.
  - **In `assertBillingScheduleForFunnel`:** after `assertProductSumMatchesQuote`, run the same check on the stored rows.
  - **In `createFunnelMilestone` and `updateFunnelMilestone`:** when the Funnel has products, require a product, and reject the write with the over-allocation message when `exceedsProductTotal` is true. Exact equality is enforced by the full-plan save and the gates, the same way the deal total is.
  - **In `seedDefaultMilestone`:** when products exist, insert one row per product with a non-zero total: title = product description, amount = product total, `opportunityProductId` set. Otherwise keep today's single 100% row.
- [ ] **Step 4:** Rerun the DB tests, then `pnpm run test:unit`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cycle1): enforce per-product milestone totals`.

### Task 3: Product List rows keep their IDs across quotation revisions

**Files:**
- Modify: `apps/web/server/services/quote-sync.ts` (`syncFunnelProductsFromQuote`)
- Test: `apps/web/tests/funnel-products-primary-db.test.ts`

**Interfaces:**
- Produces: no new exports. Product row IDs are now stable where the product matches.

- [ ] **Step 1: Write failing tests:**
  - `keeps product row ids across a revision`: switching Primary from Q-1 to Q-2 with the same two products (same `product_id`, same description) keeps both `opportunity_products.id` values, so milestones stay linked.
  - `drops the product row when the revision removes that product`: the linked milestone's `opportunity_product_id` becomes null, and the next plan save asks for a product.
- [ ] **Step 2:** Run. Expected: FAIL (rows are deleted and reinserted).
- [ ] **Step 3:** When matching existing rows, fall back from `quotationLineItemId` to the first unused existing row with the same `productId` and trimmed `description`. Update that row in place, including its new `quotationId` and `quotationLineItemId`.
- [ ] **Step 4:** Rerun. Expected: PASS.
- [ ] **Step 5:** Commit `fix(cycle1): keep Product List rows across quotation revisions`.

### Task 4: Editor shows per-product balance and requires a product

**Files:**
- Modify: `apps/web/components/billing-schedule-editor.tsx`
- Test: `apps/web/tests/milestone-schedule-ui.test.ts` (follow its rendering pattern)

**Interfaces:**
- Consumes: `summarizeMilestonesByProduct`.

- [ ] **Step 1: Write failing tests:**
  - `shows a Per-Product Balance row "PS RM 90,000.00 / RM 100,000.00" marked as off`
  - `has no "Whole deal" option when the Funnel has products`
  - `locked rows keep an editable product picker while other fields stay read-only`
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Make the editor changes:
  - **Per-product panel:** render a "Per-Product Balance (excl. tax)" panel when `hasProducts`. It goes above the subaccount panel and uses the same markup. Mismatched rows use `text-destructive` with `aria-invalid`.
  - **Product column:** rename it to "Product". Remove `NONE_OPTION` from its choices when `hasProducts`.
  - **Locked rows:** leave the product select enabled on locked rows unless `readOnly`.
- [ ] **Step 4:** Rerun the tests. Then run `pnpm run test:unit` and `pnpm --filter web lint`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cycle1): per-product balance in the payment plan editor`.

### Task 5: Migration 0125: full month names

**Files:**
- Create: `apps/web/db/migrations/0125_full_month_names.sql`
- Modify: `apps/web/db/migrations/meta/_journal.json`
- Test: `apps/web/tests/migration-0125-db.test.ts`

- [ ] **Step 1: Write a failing DB test.** Insert milestones with `Mar`, `Sep`, `May`, `March` and blank. After migrating, expect `March`, `September`, `May`, `March` and blank.
- [ ] **Step 2:** Run. Expected: FAIL (no migration).
- [ ] **Step 3:** Write the `UPDATE ... CASE` from the migration plan doc (12 abbreviations to full names; other values untouched) and add the journal entry, following 0124's format.
- [ ] **Step 4:** Run the test. Then on the copy: `DATABASE_ADMIN_URL=…/crm_mig npx tsx db/migrate.ts` and `select count(*) from payment_milestones where expected_invoice_month in ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Oct','Nov','Dec')`. Expected: 0.
- [ ] **Step 5:** Commit `feat(cycle1): migration 0125 normalises expected invoice month names`.

### Task 6: Rebuild Product Lists and link milestones (one-time script)

**Files:**
- Create:
  - `apps/web/lib/product-link-backfill.ts` (pure matching)
  - `apps/web/db/rebuild-products-and-link-milestones.ts` (runner)
- Test: `apps/web/tests/product-link-backfill.test.ts`

**Interfaces:**
- Consumes: `syncFunnelProductsFromQuote` (Task 3 version), `validateProductAllocation`.
- Produces:
  - `chooseSourceQuotation(f: { status: string; primaryQuotationId: string | null }, quotes: { id: string; status: string; isPrimary: boolean }[]): { quotationId: string | null; note: string | null }`. Won Funnel: its Won quotation. If that differs from the Primary, return the Won one with note `won-not-primary` and don't switch. Otherwise: the Primary if it's Approved, Sent or Won. Otherwise: null.
  - `linkMilestone(m: { id: string; quotationLineItemId: string | null; sfForecastLineItemId: string | null }, products: { id: string; quotationLineItemId: string | null }[]): { productId: string | null; tier: "single" | "line" | "salesforce" | "review" }`. Tiers apply in order:
    - `single`: exactly 1 product.
    - `line`: the milestone's `quotationLineItemId` matches a product's.
    - `salesforce`: `sfForecastLineItemId` matches a product's `quotationLineItemId`.
    - Otherwise: `review`.
  - `buildSalesforceIndex(csvDir: string, tenantId: string): Map<string /* CRM milestone id */, string /* CRM quotation_line_item id */>`. Walks Salesforce in this order:
    1. `Payment_Milestone__c.Project_Items_List__c`, to the forecast.
    2. `Payment_Forecast__c.Opportunity_Product__c`.
    3. The `QuoteLineItem` with that `OpportunityLineItemId` on the forecast's quote (match `Quote.QuoteNumber` to the forecast's `Quote_Ref_No__c`).
    4. The CRM line id, via `migrationId(tenantId, "QuoteLineItem", sfId)`.

    CRM milestone ids come from `migrationId(tenantId, "Payment_Milestone__c", sfId)` (copy `migrationId` from `Super-ERP/crm-v2/apps/web/db/import/plan.ts:79`; verified: QM + `a08Mg00000fNsJRIA0` → `ce588b30-7134-5821-bc21-d33253e11c6d`). Before relying on step 4, confirm the importer used the object name `QuoteLineItem`.

- [ ] **Step 1: Write failing unit tests:**
  - `chooseSourceQuotation picks the Won quotation on a Won Funnel`
  - `... flags won-not-primary`
  - `... returns null for a Draft Primary`
  - `linkMilestone tier single / line / salesforce / review`, one test each
  - `buildSalesforceIndex maps ESMBHD Part 1 to its quotation line` (fixture rows copied from the real CSVs into `tests/fixtures/sf-esmbhd/`)
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the lib. Then implement the runner, `tsx --conditions=react-server db/rebuild-products-and-link-milestones.ts --sf-dir "<path>" [--apply]`:
  - Per tenant, per live Funnel, inside `withBusinessMutation(() => runInTenant(...))`:
    - choose the source;
    - `syncFunnelProductsFromQuote`;
    - for each live milestone with no `opportunity_product_id`, `linkMilestone`, then update the link;
    - write one `audit_log` row per Funnel (`action 'product_list.rebuilt'`, `source 'admin'`, metadata with tier counts).
  - Dry run (default) throws at the end to roll back.
  - Write 3 CSVs to `/tmp/claude-1000/p1/rebuild/`:
    - `linked.csv` (milestone, Funnel, product, tier);
    - `review.csv` (milestones left unlinked, with the reason);
    - `product-mismatch.csv` (Funnel, product, product total, milestone total), from `validateProductAllocation` per Funnel, collected rather than thrown.
- [ ] **Step 4:** Unit tests PASS. Then on `crm_mig`, dry run, then `--apply`. Expected:
  - every Funnel with a source has Product List total = source net;
  - `linked.csv` has ≥ 368 single/line rows (sized on 4 Dec 2026: 329 single + 39 line);
  - `review.csv` and `product-mismatch.csv` exist for the owner review.
- [ ] **Step 5:** Commit `feat(cycle1): rebuild Product Lists and link milestones to products`.

### Task 7: Rehearse end to end on the production copy

**Files:**
- Modify: `docs/operations/2026-12-04-cycle1-data-migration-plan.md`

- [ ] **Step 1:** Restore `crm_mig` again from the latest production dump (fresh copy). Run `db/migrate.ts` (0117–0125), then the script with `--apply`. Record the timings.
- [ ] **Step 2:** Run the verification queries from the plan doc, plus these, and record the counts:
  - Funnels with products where any live milestone has no product;
  - Funnels failing `validateProductAllocation`.
- [ ] **Step 3:** Start the app against `crm_mig` (`DATABASE_URL` to `crm_mig`, `pnpm --filter web dev`). Open Edit payment plan on ESMBHD, one multi-product Funnel from `linked.csv` and one from `review.csv`, and check:
  - the balance panel shows;
  - the clean one saves unchanged;
  - the review one asks for a product.
- [ ] **Step 4:** Update the plan doc:
  - step 2 becomes this script;
  - add the tier counts, the review and mismatch counts, and the release-day command;
  - mark NTT DATA Reseller + Client as confirmed.
- [ ] **Step 5:** `pnpm run check`. Expected: PASS. Commit `docs(cycle1): rehearsal results and release steps`.
