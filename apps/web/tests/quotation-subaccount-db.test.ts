import { randomUUID, randomBytes } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, eq } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { accounts, paymentMilestones } from "@/db/schema"

const runtime = vi.hoisted(() => ({ tx: null as unknown as Tx, ctx: null as unknown as ServerContext, run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) => work(runtime.tx, runtime.ctx),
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
  ...await orig<typeof import("@/server/services/approval-routing")>(),
  findManagerApprover: async () => null,
  requireManagerApprover: async () => "rep",
  resolveApprovalRoute: async () => ({ direct: true, approverMemberId: null }),
}))

import { nextQuoteNumber } from "@/server/services/numbering"
import { createQuotation, getQuotationDocument, getQuotationFormMeta, updateQuotation } from "@/app/(app)/quotations/actions"
import { quotationsList, quotationsFilterOptions } from "@/lib/api-readers"
import { accountReadScope } from "@/lib/access-scope"
import { getSalesVoidImpact } from "@/server/services/record-void-sales"
import { requestStageAdvance } from "@/server/services/stage"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("quotation subaccounts, JIE-18 numbering & family attribution in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenant = randomUUID()
  const parentId = randomUUID()
  const subAId = randomUUID()
  const subBId = randomUUID()
  const subNoCodeId = randomUUID()
  const unrelatedId = randomUUID()
  const contactSubAId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stageWonId = randomUUID()
  const funnelId = randomUUID()

  const ctx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: true,
    permissions: new Set(["quotation.view", "quotation.create", "quotation.update", "account.view", "opportunity.update"]),
    can: () => true,
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_qsub_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'QSub Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@example.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO tenant_settings(organization_id, entity_code, quote_next_number, quote_pad_width, product_types)
      VALUES (${tenant}, 'QM', 100, 4, '[{"code":"L","name":"License"}]')`

    await pg`INSERT INTO accounts(id, tenant_id, parent_account_id, name, code, owner_member_id, currency, is_customer) VALUES
      (${parentId}, ${tenant}, NULL, 'HQ Holdings', 'HQ', 'rep', 'MYR', false),
      (${subAId}, ${tenant}, ${parentId}, 'Branch Alpha', 'ALPH', 'rep', 'MYR', false),
      (${subBId}, ${tenant}, ${parentId}, 'Branch Beta', 'BETA', 'rep', 'MYR', false),
      (${subNoCodeId}, ${tenant}, ${parentId}, 'NoCode Branch', NULL, 'rep', 'MYR', false),
      (${unrelatedId}, ${tenant}, NULL, 'Unrelated Ltd', 'UNRL', 'rep', 'MYR', false)`

    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, email, owner_member_id, is_primary)
      VALUES (${contactSubAId}, ${tenant}, ${subAId}, 'Alice Alpha', 'alice@alpha.invalid', 'rep', true)`

    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES
      (${stage0eId}, ${tenant}, ${pipelineId}, '0E', '0e', 'OPEN', 0),
      (${stageWonId}, ${tenant}, ${pipelineId}, 'Won', 'won', 'WON', 5)`

    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, owner_contact_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${parentId}, 'rep', ${contactSubAId}, 2026, 1, 'OPP-1', 'MYR', 'Enterprise Deal')`
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, product_type_code, project_natures)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'Enterprise Funnel', ${parentId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', 'L', '["L"]')`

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

  it("allocates JIE-18 suffixes via billToAccountId or attentionContactId and enforces family line subaccounts & Won customer sync", async () => {
    const db = drizzle(pg)

    // 1. billToAccountId without attentionContactId appends -SUBCODE
    const n1 = await db.transaction((tx) =>
      nextQuoteNumber(tx as unknown as Tx, ctx, funnelId, { newSeries: true, billToAccountId: subAId })
    )
    expect(n1.quoteNumber).toBe("Q-0100-ALPH")

    // 2. attentionContactId also appends -SUBCODE
    const n2 = await db.transaction((tx) =>
      nextQuoteNumber(tx as unknown as Tx, ctx, funnelId, { newSeries: true, attentionContactId: contactSubAId })
    )
    expect(n2.quoteNumber).toBe("Q-0101-ALPH")

    // 3. subaccount with missing code throws clear error
    await expect(
      db.transaction((tx) =>
        nextQuoteNumber(tx as unknown as Tx, ctx, funnelId, { newSeries: true, billToAccountId: subNoCodeId })
      )
    ).rejects.toThrow("Assign an Account Code")

    // 4. getQuotationFormMeta lists parent + subaccounts in accountFamily & billToAccounts
    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      const meta = await getQuotationFormMeta(funnelId, subAId)
      expect(meta.accountFamily.map((a) => a.id)).toContain(parentId)
      expect(meta.accountFamily.map((a) => a.id)).toContain(subAId)
      expect(meta.accountFamily.map((a) => a.id)).toContain(subBId)
      expect(new Set(meta.billToAccounts.map((b) => b.id)).size).toBe(meta.billToAccounts.length)

      // 5. Rejects cross-family line subaccount
      const cross = await createQuotation({
        funnelId,
        taxSettingId: null,
        validUntil: null,
        notes: null,
        billToAccountId: subAId,
        lines: [{ accountId: unrelatedId, description: "Bad", quantity: "1", unitPrice: "100", discountAmount: "0" }],
      })
      expect(cross.ok).toBe(false)
      if (!cross.ok) expect(cross.error).toContain("account family")
    })

    // 6. Creates quote with subA & subB lines and verifies document, readers, void blockers, and Won customer sync
    let qId = ""
    let line1Id = ""
    let line2Id = ""
    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      const created = await createQuotation({
        funnelId,
        taxSettingId: null,
        validUntil: null,
        notes: null,
        billToAccountId: subAId,
        attentionContactId: contactSubAId,
        lines: [
          { accountId: subAId, description: "Alpha work", quantity: "1", unitPrice: "60", discountAmount: "0" },
          { accountId: subBId, description: "Beta work", quantity: "1", unitPrice: "40", discountAmount: "0" },
        ],
      })
      expect(created.ok).toBe(true)
      if (!created.ok) throw new Error(created.error)
      qId = created.data.id
      expect(created.data.quoteNumber).toMatch(/^Q-\d+-ALPH$/)

      const doc = await getQuotationDocument(qId)
      expect(doc?.lines[0].accountName).toBe("Branch Alpha")
      expect(doc?.lines[1].accountName).toBe("Branch Beta")
      line1Id = doc!.lines[0].id
      line2Id = doc!.lines[1].id

      const listForSubB = await quotationsList(tx as unknown as Tx, ctx, {
        limit: 20,
        offset: 0,
        query: { accountIds: [subBId] },
      })
      expect(listForSubB.rows.some((r) => r.id === qId)).toBe(true)
      const listAll = await quotationsList(tx as unknown as Tx, ctx, { limit: 20, offset: 0 })
      expect(listAll.rows.find((r) => r.id === qId)?.accountId).toBe(subAId)
      const filterOpts = await quotationsFilterOptions(tx as unknown as Tx, ctx)
      expect(filterOpts.accounts.some((a) => a.value === subAId)).toBe(true)

      // Update quote preserves/edits line subaccount
      const upd = await updateQuotation(qId, {
        taxSettingId: null,
        validUntil: null,
        notes: null,
        billToAccountId: subAId,
        attentionContactId: contactSubAId,
        lines: doc!.lines.map((l) => ({
          lineId: l.id,
          accountId: l.accountId,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountAmount: l.discountAmount,
        })),
      })
      expect(upd.ok).toBe(true)

      // Subaccount void is blocked while referenced on active quotation line items
      const impactB = await getSalesVoidImpact(tx as unknown as Tx, ctx, { type: "account", id: subBId })
      expect(impactB.blockers.some((b) => b.message.includes("quotation line items"))).toBe(true)

      // Parent account scope covers child subaccounts
      const scopeSql = accountReadScope(["other-rep"])
      expect(scopeSql).toBeDefined()
      const scopedRows = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.tenantId, tenant), scopeSql!))
      expect(scopedRows).toHaveLength(0)

      await tx.insert(paymentMilestones).values({
        tenantId: tenant,
        funnelId,
        quotationId: qId,
        quotationLineItemId: line1Id,
        accountId: subAId,
        title: "Full",
        amount: "100.00",
        expectedInvoiceMonth: "December",
        expectedInvoiceYear: 2026,
      })
    })

    // Primary quote + move to Won marks parent + subA + subB as isCustomer = true
    await pg`UPDATE funnels SET primary_quotation_id = ${qId}, project_code = '26-QM-HQ-L-001', expected_invoice_month = 'December', expected_invoice_year = 2026, award_date = '2026-11-30', purchase_order_number = 'PO-1', amount = 100.00 WHERE id = ${funnelId}`
    await pg`UPDATE quotations SET status = 'accepted' WHERE id = ${qId}`

    await requestStageAdvance(ctx, {
      funnelId,
      targetStageId: stageWonId,
      projectCodeChoice: { mode: "existing", code: "26-QM-HQ-L-001" },
      billingSchedule: [
        { title: "Alpha", amount: "60.00", quotationLineItemId: line1Id, expectedInvoiceMonth: "December", expectedInvoiceYear: 2026 },
        { title: "Beta", amount: "40.00", quotationLineItemId: line2Id, expectedInvoiceMonth: "December", expectedInvoiceYear: 2026 },
      ],
    })
    const custRows = await pg`SELECT id, is_customer FROM accounts WHERE id IN (${parentId}, ${subAId}, ${subBId}, ${unrelatedId})`
    const byId = new Map(custRows.map((r) => [r.id, r.is_customer]))
    expect(byId.get(parentId)).toBe(true)
    expect(byId.get(subAId)).toBe(true)
    expect(byId.get(subBId)).toBe(true)
    expect(byId.get(unrelatedId)).toBe(false)
  })
})
