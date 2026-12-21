import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, eq } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { opportunityProducts, quotations } from "@/db/schema"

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
} from "@/app/(app)/quotations/actions"
import { undoQuotationWonAction } from "@/app/(app)/quotations/won-actions"
import { applyQuotationWon } from "@/server/services/quotation-won"
import { toDateString } from "@/lib/dates"
import { saveFunnelProductsAction, listOpportunityProducts } from "@/app/(app)/funnel/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("BOM-driven quotations lifecycle in PostgreSQL", () => {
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
    dbName = "crm_bom_life_" + randomBytes(5).toString("hex")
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

  it("enforces BOM-only quotation creation, Funnel currency inheritance, auto-revision on BOM edit, and Won undo to approved", async () => {
    const db = drizzle(pg)
    const funnelId = randomUUID()
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, product_type_code, project_natures)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'P1 Lifecycle Funnel', ${parentId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', 'L', '["L"]')`

    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx

      // 1. Standalone BOM rejects cross-family subaccount, saves valid rows
      const invalidSub = await saveFunnelProductsAction(funnelId, [
        { accountId: unrelatedId, description: "Invalid branch", quantity: "1", unitPrice: "100", discount: "0" },
      ])
      expect(invalidSub.ok).toBe(false)

      const savedBom = await saveFunnelProductsAction(funnelId, [
        { accountId: subAId, productId: productCatalogId, description: "Initial License", uom: "Seat", quantity: "2", unitPrice: "250", discount: "0" },
        { description: "Custom Setup", quantity: "1", unitPrice: "150", discount: "0" },
      ])
      expect(savedBom.ok).toBe(true)
      if (!savedBom.ok) throw new Error(savedBom.error)
      expect(savedBom.data.rows.map((r) => r.totalPrice)).toEqual(["500.00", "150.00"])
      const bomIds = savedBom.data.rows.map((r) => r.id)

      // 2. Creating a draft quotation inherits Funnel currency (ignoring caller currency override)
      const draftRes = await createQuotation({
        funnelId,
        currency: "USD",
        taxSettingId: taxId,
        validUntil: null,
        notes: null,
        billToAccountId: parentId,
        attentionContactId: contactId,
        opportunityProductIds: bomIds,
      })
      expect(draftRes.ok).toBe(true)
      if (!draftRes.ok) throw new Error(draftRes.error)
      const quoteId = draftRes.data.id

      const [qAfterCreate] = await tx.select().from(quotations).where(eq(quotations.id, quoteId))
      expect(qAfterCreate.currency).toBe("MYR")
      expect(qAfterCreate.headerDiscount).toBe("0.00")
      expect(qAfterCreate.subtotal).toBe("650.00")

      // 3. Submit -> approve -> returnApprovedQuotationToDraft keeps BOM intact
      expect((await submitQuotationForApproval(quoteId)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(quoteId)).ok).toBe(true)
      runtime.ctx = ctx
      expect((await returnApprovedQuotationToDraft(quoteId)).ok).toBe(true)
      expect(await listOpportunityProducts(funnelId)).toHaveLength(2)

      // 4. Re-approve, Won, then Undo Won restores "approved" (never "sent")
      expect((await submitQuotationForApproval(quoteId)).ok).toBe(true)
      runtime.ctx = mgrCtx
      expect((await approveQuotation(quoteId)).ok).toBe(true)
      await applyQuotationWon(tx as unknown as Tx, { ...mgrCtx, can: () => true } as unknown as ServerContext, quoteId, {
        acceptedOn: toDateString(), note: "PO received", attachmentId: null, noProofReason: null, lapsed: false, validUntil: null, previousStatus: "approved",
      }, { source: "manual", stageOutcome: "already_won" })
      expect((await undoQuotationWonAction(quoteId, "Wrong date")).ok).toBe(true)
      const [restored] = await tx.select({ status: quotations.status }).from(quotations).where(eq(quotations.id, quoteId))
      expect(restored.status).toBe("approved")

      // 5. Editing BOM after approval spawns a new Draft revision while keeping old quote status = approved
      runtime.ctx = ctx
      const edited = await saveFunnelProductsAction(funnelId, [
        { id: bomIds[0], accountId: subAId, productId: productCatalogId, description: "Initial License", uom: "Seat", quantity: "2", unitPrice: "300", discount: "0" },
        { id: bomIds[1], description: "Custom Setup", quantity: "1", unitPrice: "150", discount: "0" },
      ])
      expect(edited.ok).toBe(true)
      if (!edited.ok) throw new Error(edited.error)
      expect(edited.data.triggeredQuotations).toHaveLength(1)

      const [oldQuote] = await tx.select().from(quotations).where(eq(quotations.id, quoteId))
      expect(oldQuote.status).toBe("approved")
      expect(oldQuote.bomSupersededAt).not.toBeNull()
      expect(oldQuote.bomSupersededById).toBe(edited.data.triggeredQuotations[0].id)

      const keptBom = await tx
        .select()
        .from(opportunityProducts)
        .where(and(eq(opportunityProducts.tenantId, tenant), eq(opportunityProducts.funnelId, funnelId)))
      expect(keptBom).toHaveLength(2)
    })
  })
})
