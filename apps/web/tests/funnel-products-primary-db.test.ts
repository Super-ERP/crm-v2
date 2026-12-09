import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, eq, isNull } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { funnels, opportunityProducts, paymentMilestones, quotations } from "@/db/schema"

const runtime = vi.hoisted(() => ({ tx: null as unknown as Tx, ctx: null as unknown as ServerContext, run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) => work(runtime.tx, runtime.ctx),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/server-context", async (orig) => ({
  ...(await orig<typeof import("@/lib/server-context")>()),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false, projects: false }),
  requireEntitledModule: vi.fn(),
}))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/server/services/tenant-currency", () => ({
  tenantCurrencyForRecord: async (_tx: unknown, _tenant: string, req?: string | null, fallback?: string | null) =>
    req || fallback || "MYR",
}))
vi.mock("@/server/services/approval-routing", async (orig) => ({
  ...(await orig<typeof import("@/server/services/approval-routing")>()),
  findManagerApprover: async () => "mgr",
  requireManagerApprover: async () => "mgr",
  resolveApprovalRoute: async () => ({ direct: false, approverMemberId: "mgr" }),
}))

import {
  createQuotation,
  submitQuotationForApproval,
  approveQuotation,
  returnApprovedQuotationToDraft,
  sendQuotation,
  setPrimaryQuotation,
} from "@/app/(app)/quotations/actions"
import { undoQuotationWonAction } from "@/app/(app)/quotations/won-actions"
import { applyQuotationWon } from "@/server/services/quotation-won"
import { toDateString } from "@/lib/dates"
import { saveFunnelProductsAction, listOpportunityProducts } from "@/app/(app)/funnel/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("JIE-24 & JIE-25 funnel products, approved-only primary & 0118 migration in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenant = randomUUID()
  const parentId = randomUUID()
  const subAId = randomUUID()
  const unrelatedId = randomUUID()
  const contactId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stage3bId = randomUUID()
  const stage4aId = randomUUID()
  const stageWonId = randomUUID()
  const productCatalogId = randomUUID()
  const taxId = randomUUID()

  const ctx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: true,
    permissions: new Set([
      "quotation.view",
      "quotation.create",
      "quotation.update",
      "quotation.approve",
      "quotation.send",
      "quotation.acceptance_undo",
      "opportunity.view",
      "opportunity.update",
    ]),
    can: (key: string) => key !== "quotation.manage_any",
  } as unknown as ServerContext

  const mgrCtx: ServerContext = {
    tenantId: tenant,
    memberId: "mgr",
    userId: "mgr-user",
    isSuperadmin: true,
    permissions: ctx.permissions,
    can: (key: string) => key !== "quotation.manage_any",
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_fp_p2_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'W2 Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@w2.invalid'), ('mgr-user', 'Mgr', 'mgr@w2.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user'), ('mgr', ${tenant}, 'mgr-user')`
    await pg`INSERT INTO tenant_settings(organization_id, entity_code, quote_next_number, quote_pad_width, product_types, currencies, default_currency)
      VALUES (${tenant}, 'QM', 200, 4, '[{"code":"L","name":"License"}]', '["MYR","USD"]'::jsonb, 'MYR')`
    await pg`INSERT INTO tax_settings(id, tenant_id, name, rate_percent, is_default, is_active)
      VALUES (${taxId}, ${tenant}, 'SST 8%', 8, true, true)`
    await pg`INSERT INTO products(id, tenant_id, name, product_code, standard_price, uom, currency)
      VALUES (${productCatalogId}, ${tenant}, 'Cloud Suite', 'CLD', 500, 'Seat', 'MYR')`

    await pg`INSERT INTO accounts(id, tenant_id, parent_account_id, name, code, owner_member_id, currency, is_customer) VALUES
      (${parentId}, ${tenant}, NULL, 'HQ Holdings', 'HQ', 'rep', 'MYR', false),
      (${subAId}, ${tenant}, ${parentId}, 'Branch Alpha', 'ALPH', 'rep', 'MYR', false),
      (${unrelatedId}, ${tenant}, NULL, 'Unrelated Corp', 'UNRL', 'rep', 'MYR', false)`
    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, email, owner_member_id, is_primary)
      VALUES (${contactId}, ${tenant}, ${parentId}, 'Sam', 'sam@hq.invalid', 'rep', true)`

    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES
      (${stage0eId}, ${tenant}, ${pipelineId}, '0E', '0e', 'OPEN', 0),
      (${stage3bId}, ${tenant}, ${pipelineId}, '3B', '3b', 'OPEN', 3),
      (${stage4aId}, ${tenant}, ${pipelineId}, '4A', '4a', 'OPEN', 4),
      (${stageWonId}, ${tenant}, ${pipelineId}, 'Won', 'won', 'WON', 5)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, owner_contact_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${parentId}, 'rep', ${contactId}, 2026, 1, 'OPP-W2', 'MYR', 'Wave 2 Deal')`

    runtime.ctx = ctx
    runtime.run.mockImplementation(async (_tenant: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        runtime.tx = tx as unknown as Tx
        return work(runtime.tx)
      })
    )
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("0118 migration void-safely unsets <4a unapproved primaries with 0 milestones while grandfathering 4a, Won, milestone-backed & voided rows", async () => {
    const fUnder4aNoM = randomUUID(), qUnder4aNoM = randomUUID()
    const fUnder4aWithM = randomUUID(), qUnder4aWithM = randomUUID(), msId = randomUUID()
    const f4a = randomUUID(), q4a = randomUUID()
    const fWon = randomUUID(), qWon = randomUUID()
    const fVoided = randomUUID(), qVoided = randomUUID()

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status, amount) VALUES
      (${fUnder4aNoM}, ${tenant}, ${oppId}, 'Case A', ${parentId}, ${pipelineId}, ${stage3bId}, 'rep', 'MYR', 'open', 100),
      (${fUnder4aWithM}, ${tenant}, ${oppId}, 'Case B', ${parentId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', 'open', 200),
      (${f4a}, ${tenant}, ${oppId}, 'Case C', ${parentId}, ${pipelineId}, ${stage4aId}, 'rep', 'MYR', 'open', 300),
      (${fWon}, ${tenant}, ${oppId}, 'Case D', ${parentId}, ${pipelineId}, ${stageWonId}, 'rep', 'MYR', 'won', 400),
      (${fVoided}, ${tenant}, ${oppId}, 'Case E', ${parentId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', 'open', 500)`

    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total) VALUES
      (${qUnder4aNoM}, ${tenant}, ${fUnder4aNoM}, 'QM-0118-A', 'S118A', 1, true, 'draft', 'MYR', 100, 0, 100),
      (${qUnder4aWithM}, ${tenant}, ${fUnder4aWithM}, 'QM-0118-B', 'S118B', 1, true, 'draft', 'MYR', 200, 0, 200),
      (${q4a}, ${tenant}, ${f4a}, 'QM-0118-C', 'S118C', 1, true, 'draft', 'MYR', 300, 0, 300),
      (${qWon}, ${tenant}, ${fWon}, 'QM-0118-D', 'S118D', 1, true, 'draft', 'MYR', 400, 0, 400),
      (${qVoided}, ${tenant}, ${fVoided}, 'QM-0118-E', 'S118E', 1, true, 'draft', 'MYR', 500, 0, 500)`

    await pg`UPDATE funnels SET primary_quotation_id = ${qUnder4aNoM} WHERE id = ${fUnder4aNoM}`
    await pg`UPDATE funnels SET primary_quotation_id = ${qUnder4aWithM} WHERE id = ${fUnder4aWithM}`
    await pg`UPDATE funnels SET primary_quotation_id = ${q4a} WHERE id = ${f4a}`
    await pg`UPDATE funnels SET primary_quotation_id = ${qWon} WHERE id = ${fWon}`
    await pg`UPDATE funnels SET primary_quotation_id = ${qVoided} WHERE id = ${fVoided}`

    await pg`INSERT INTO payment_milestones(id, tenant_id, funnel_id, quotation_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${msId}, ${tenant}, ${fUnder4aWithM}, ${qUnder4aWithM}, 'Deposit', 200, 'January', 2027)`

    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, requester_member_id, reason, impact, status)
      VALUES (${tenant}, 'quotation', ${qVoided}, 'rep', 'Voided test', '{}'::jsonb, 'approved')`

    const sqlText = readFileSync(resolve(process.cwd(), "db/migrations/0118_funnel_products_and_primary_rules.sql"), "utf8")
    const statements = sqlText.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)
    for (const stmt of statements) {
      await pg.unsafe(stmt)
    }

    const [aF] = await pg`SELECT primary_quotation_id, amount FROM funnels WHERE id = ${fUnder4aNoM}`
    const [aQ] = await pg`SELECT is_primary FROM quotations WHERE id = ${qUnder4aNoM}`
    expect(aF).toMatchObject({ primary_quotation_id: null, amount: null })
    expect(aQ.is_primary).toBe(false)

    for (const [fId, qId] of [[fUnder4aWithM, qUnder4aWithM], [f4a, q4a], [fWon, qWon], [fVoided, qVoided]]) {
      const [fRow] = await pg`SELECT primary_quotation_id FROM funnels WHERE id = ${fId}`
      const [qRow] = await pg`SELECT is_primary FROM quotations WHERE id = ${qId}`
      expect(fRow.primary_quotation_id).toBe(qId)
      expect(qRow.is_primary).toBe(true)
    }
  })

  it("enforces approved-only primary, currency check, standalone product list & ex-tax sync", async () => {
    const db = drizzle(pg)
    const funnelId = randomUUID()
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, product_type_code, project_natures)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'P1 Lifecycle Funnel', ${parentId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', 'L', '["L"]')`

    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx

      // 1. Standalone funnel product list can be created freely without a primary quote (and validates family subaccounts)
      const invalidSub = await saveFunnelProductsAction(funnelId, [
        { accountId: unrelatedId, description: "Invalid branch", quantity: "1", unitPrice: "100", discount: "0" },
      ])
      expect(invalidSub.ok).toBe(false)

      const savedFree = await saveFunnelProductsAction(funnelId, [
        { accountId: subAId, productId: productCatalogId, description: "Initial License", uom: "Seat", quantity: "2", unitPrice: "250", discount: "0" },
        { description: "Custom Setup", quantity: "1", unitPrice: "150", discount: "0" },
      ])
      expect(savedFree.ok).toBe(true)
      expect(savedFree.ok && savedFree.data.map((r) => r.totalPrice)).toEqual(["500.00", "150.00"])

      // 2. Creating a draft quotation does NOT auto-set primary or overwrite standalone funnel products
      const draftRes = await createQuotation({
        funnelId,
        taxSettingId: taxId,
        validUntil: null,
        notes: null,
        billToAccountId: parentId,
        attentionContactId: contactId,
        headerDiscount: "100",
        lines: [
          { accountId: subAId, productId: productCatalogId, description: "Cloud Suite x2", uom: "Seat", quantity: "2", unitPrice: "400", discountAmount: "0" },
          { accountId: null, productId: null, description: "Onboarding", uom: "Lot", quantity: "1", unitPrice: "200", discountAmount: "0" },
        ],
      })
      expect(draftRes.ok).toBe(true)
      if (!draftRes.ok) throw new Error(draftRes.error)
      const quoteId = draftRes.data.id

      const [qAfterCreate] = await tx.select().from(quotations).where(eq(quotations.id, quoteId))
      const [fAfterCreate] = await tx.select().from(funnels).where(eq(funnels.id, funnelId))
      expect(qAfterCreate.isPrimary).toBe(false)
      expect(fAfterCreate.primaryQuotationId).toBeNull()
      expect((await listOpportunityProducts(funnelId)).length).toBe(2)

      // 3. Cannot set Draft or currency-mismatched quote as primary
      const setDraftRes = await setPrimaryQuotation(quoteId)
      expect(setDraftRes.ok).toBe(false)

      const usdRes = await createQuotation({
        funnelId,
        currency: "USD",
        taxSettingId: null,
        validUntil: null,
        notes: null,
        billToAccountId: parentId,
        attentionContactId: contactId,
        lines: [{ description: "USD Quote", quantity: "1", unitPrice: "500", discountAmount: "0" }],
      })
      expect(usdRes.ok).toBe(true)
      if (!usdRes.ok) throw new Error(usdRes.error)
      await tx.update(quotations).set({ status: "approved" }).where(eq(quotations.id, usdRes.data.id))
      const setUsdRes = await setPrimaryQuotation(usdRes.data.id)
      expect(setUsdRes.ok).toBe(false)
      expect(setUsdRes.ok ? "" : setUsdRes.error).toContain("currency")

      // 4. Approve MYR draft (subtotal 1000 - headerDiscount 100 = 900.00 net ex-tax) -> manual Set as primary syncs ex-tax opportunity_products
      expect((await submitQuotationForApproval(quoteId)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(quoteId)).ok).toBe(true)
      runtime.ctx = ctx
      const setPrimaryRes = await setPrimaryQuotation(quoteId)
      expect(setPrimaryRes.ok).toBe(true)

      const synced = await listOpportunityProducts(funnelId)
      expect(synced.map((r) => ({ desc: r.description, net: r.totalPrice, acc: r.accountId }))).toEqual([
        { desc: "Cloud Suite x2", net: "720.00", acc: subAId },
        { desc: "Onboarding", net: "180.00", acc: null },
      ])
      const originalIds = synced.map((r) => r.id)

      // 5. Post-primary saveFunnelProducts rejects mismatched sum and preserves row IDs when matched
      const mismatchSave = await saveFunnelProductsAction(funnelId, [
        { id: synced[0].id, description: "Edited", quantity: "1", unitPrice: "500", discount: "0" },
      ])
      expect(mismatchSave.ok).toBe(false)

      const matchedSave = await saveFunnelProductsAction(funnelId, [
        { id: synced[0].id, accountId: subAId, productId: productCatalogId, description: "Cloud Suite x2", uom: "Seat", quantity: "2", unitPrice: "400", discount: "0", totalPrice: "720.00" },
        { id: synced[1].id, description: "Onboarding", uom: "Lot", quantity: "1", unitPrice: "200", discount: "0", totalPrice: "180.00" },
      ])
      expect(matchedSave.ok).toBe(true)

      // 6. Sending primary quotation re-syncs ex-tax products cleanly while preserving existing opportunity_products IDs
      expect((await sendQuotation(quoteId)).ok).toBe(true)
      const afterSend = await listOpportunityProducts(funnelId)
      expect(afterSend.map((r) => r.id)).toEqual(originalIds)

      // 7. Won (quotation side only; the Funnel move is covered by quotation-won-db) then Undo Won restores "sent" (still primary eligible -> remains primary)
      await applyQuotationWon(tx as unknown as Tx, { ...mgrCtx, can: () => true } as unknown as ServerContext, quoteId, {
        acceptedOn: toDateString(), note: "PO received", attachmentId: null, noProofReason: null, lapsed: false, validUntil: null, previousStatus: "sent",
      }, { source: "manual", stageOutcome: "already_won" })
      runtime.ctx = mgrCtx
      expect(
        (await undoQuotationWonAction(quoteId, "Wrong date")).ok
      ).toBe(true)
      const [stillPrimary] = await tx.select().from(funnels).where(eq(funnels.id, funnelId))
      expect(stillPrimary.primaryQuotationId).toBe(quoteId)

      // 8. Standalone returnApprovedQuotationToDraft on an approved primary with 0 milestones unsets primary & keeps standalone products
      const altDraft = await createQuotation({
        funnelId,
        taxSettingId: null,
        validUntil: null,
        notes: null,
        billToAccountId: parentId,
        attentionContactId: contactId,
        lines: [{ description: "Alt", quantity: "1", unitPrice: "300", discountAmount: "0" }],
      })
      if (!altDraft.ok) throw new Error(altDraft.error)
      expect((await submitQuotationForApproval(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = ctx
      expect((await setPrimaryQuotation(altDraft.data.id)).ok).toBe(true)
      await tx.update(quotations).set({ status: "void" }).where(eq(quotations.id, quoteId))
      expect((await returnApprovedQuotationToDraft(altDraft.data.id)).ok).toBe(true)

      const [funnelCleared] = await tx.select().from(funnels).where(eq(funnels.id, funnelId))
      expect(funnelCleared.primaryQuotationId).toBeNull()
      const retainedProducts = await tx
        .select()
        .from(opportunityProducts)
        .where(and(eq(opportunityProducts.tenantId, tenant), eq(opportunityProducts.funnelId, funnelId)))
      expect(retainedProducts.length).toBeGreaterThan(0)
      expect(retainedProducts.every((p) => p.quotationId === null && p.quotationLineItemId === null)).toBe(true)

      // Uninvoiced milestones allow returnApprovedQuotationToDraft (Option A+) and detach quotationId
      expect((await submitQuotationForApproval(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = ctx
      expect((await setPrimaryQuotation(altDraft.data.id)).ok).toBe(true)
      const [uninvoicedRow] = await tx.insert(paymentMilestones).values({
        tenantId: tenant,
        funnelId,
        quotationId: altDraft.data.id,
        title: "Uninvoiced milestone allows draft return",
        amount: "300.00",
        expectedInvoiceMonth: "March",
        expectedInvoiceYear: 2027,
      }).returning({ id: paymentMilestones.id })
      expect((await returnApprovedQuotationToDraft(altDraft.data.id)).ok).toBe(true)
      const [detached] = await tx.select({ quotationId: paymentMilestones.quotationId }).from(paymentMilestones).where(eq(paymentMilestones.id, uninvoicedRow.id))
      expect(detached.quotationId).toBeNull()

      // Invoiced milestones block returnApprovedQuotationToDraft on primary
      expect((await submitQuotationForApproval(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(altDraft.data.id)).ok).toBe(true)
      runtime.ctx = ctx
      expect((await setPrimaryQuotation(altDraft.data.id)).ok).toBe(true)
      await tx.update(paymentMilestones).set({ quotationId: altDraft.data.id, status: "invoiced" }).where(eq(paymentMilestones.id, uninvoicedRow.id))
      const blockedReturn = await returnApprovedQuotationToDraft(altDraft.data.id)
      expect(blockedReturn.ok).toBe(false)
      expect(blockedReturn.ok ? "" : blockedReturn.error).toContain("Invoiced or finance-locked")
      // Clear soft check cleanup
      await tx.update(paymentMilestones).set({ deletedAt: new Date() }).where(and(eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
    })
  })
})
