import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, asc, eq, isNull } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { paymentMilestones } from "@/db/schema"

const runtime = vi.hoisted(() => ({ tx: null as unknown as Tx, ctx: null as unknown as ServerContext, run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) => work(runtime.tx, runtime.ctx),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { saveBillingSchedule, assertBillingScheduleForFunnel } from "@/server/services/billing-schedule"
import { revertMilestoneInvoiced, saveFunnelBillingScheduleAction, updateFunnelMilestone } from "@/app/(app)/payment-milestones/actions"
import { setPrimaryQuotation } from "@/app/(app)/quotations/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("JIE-22 flexible milestones, per-row lock & 3-way equality in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenant = randomUUID()
  const parentId = randomUUID()
  const subAId = randomUUID()
  const unrelatedId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stage4aId = randomUUID()
  const funnelId = randomUUID()
  const otherFunnelId = randomUUID()
  const quoteId = randomUUID()
  const prodAId = randomUUID()
  const prodBId = randomUUID()
  const otherProdId = randomUUID()

  const ctx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: true,
    permissions: new Set(["payment_milestone.view", "payment_milestone.manage"]),
    can: () => true,
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_flex_ms_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Flex Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@flex.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO accounts(id, tenant_id, parent_account_id, name, code, owner_member_id, currency, is_customer) VALUES
      (${parentId}, ${tenant}, NULL, 'HQ Corp', 'HQ', 'rep', 'MYR', false),
      (${subAId}, ${tenant}, ${parentId}, 'Sub A', 'SUBA', 'rep', 'MYR', false),
      (${unrelatedId}, ${tenant}, NULL, 'Strangers Ltd', 'STRN', 'rep', 'MYR', false)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${parentId}, 'rep', 2026, 1, 'OPP-FLEX', 'MYR', 'Flex Deal')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order)
      VALUES (${stage4aId}, ${tenant}, ${pipelineId}, '4A', '4a', 'OPEN', 4)`
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status) VALUES
      (${funnelId}, ${tenant}, ${oppId}, 'Flex Funnel', ${parentId}, ${pipelineId}, ${stage4aId}, 'rep', 'MYR', 'open'),
      (${otherFunnelId}, ${tenant}, ${oppId}, 'Other Funnel', ${parentId}, ${pipelineId}, ${stage4aId}, 'rep', 'MYR', 'open')`
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${quoteId}, ${tenant}, ${funnelId}, 'Q-FLEX-1', 'SFLEX', 1, true, 'approved', 'MYR', 1000, 0, 1000)`
    await pg`UPDATE funnels SET primary_quotation_id = ${quoteId}, amount = 1000 WHERE id = ${funnelId}`

    await pg`INSERT INTO opportunity_products(id, tenant_id, funnel_id, account_id, description, quantity, unit_price, discount, total_price, sort_order) VALUES
      (${prodAId}, ${tenant}, ${funnelId}, ${subAId}, 'License', 1, 600, 0, 600, 0),
      (${prodBId}, ${tenant}, ${funnelId}, ${parentId}, 'Services', 1, 350, 0, 350, 1),
      (${otherProdId}, ${tenant}, ${otherFunnelId}, ${parentId}, 'Other Deal Product', 1, 100, 0, 100, 0)`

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

  it("enforces 3-way equality, flexible optional links, and per-row invoiced locking", async () => {
    const db = drizzle(pg)

    // 1. 3-way mismatch rejected (products sum = 950 != quote net 1000)
    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId,
          rows: [
            { title: "Full 100%", amount: "1000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("Deal Scope total must equal")

    // Fix product B to 400 -> products sum = 1000 === quote net
    await pg`UPDATE opportunity_products SET total_price = 400, unit_price = 400 WHERE id = ${prodBId}`

    // 2. Rejects cross-family subaccount and cross-funnel opportunityProductId
    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId,
          rows: [
            { title: "Bad Account", amount: "1000.00", accountId: unrelatedId, expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("account family")

    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId,
          rows: [
            { title: "Bad Product", amount: "1000.00", opportunityProductId: otherProdId, expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("does not belong to this Funnel")

    // 3. Save flexible milestones with NO quotationLineItemId + optional product & subaccount
    const saved = await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      const res = await saveFunnelBillingScheduleAction(funnelId, [
        { title: "Deposit (30%)", amount: "300.00", opportunityProductId: prodAId, accountId: subAId, expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
        { title: "Go-live (70%)", amount: "700.00", opportunityProductId: null, accountId: parentId, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
      ])
      expect(res.ok).toBe(true)
      await assertBillingScheduleForFunnel(tx as unknown as Tx, funnelId)
      return tx
        .select()
        .from(paymentMilestones)
        .where(and(eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
        .orderBy(asc(paymentMilestones.sortOrder))
    })
    expect(saved).toHaveLength(2)
    expect(saved[0]).toMatchObject({ opportunityProductId: prodAId, accountId: subAId, quotationLineItemId: null })
    const [m1, m2] = saved

    // 4. Lock m1 (invoiced + finance_doc), keep m2 unlocked
    await pg`UPDATE payment_milestones SET status = 'invoiced' WHERE id = ${m1.id}`
    await pg`INSERT INTO finance_docs(tenant_id, kind, number, doc_date, currency, amount, milestone_id)
      VALUES (${tenant}, 'invoice', 'INV-001', '2027-01-15', 'MYR', 300, ${m1.id})`

    // Rejects changing locked m1 amount or deleting m1
    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId,
          rows: [
            { id: m1.id, title: m1.title, amount: "350.00", opportunityProductId: prodAId, accountId: subAId, expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
            { id: m2.id, title: m2.title, amount: "650.00", opportunityProductId: null, accountId: parentId, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("only allow")

    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId,
          rows: [
            { id: m2.id, title: m2.title, amount: "1000.00", opportunityProductId: null, accountId: parentId, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("existing rows")

    // Simultaneously update locked m1's forecast month AND split unlocked m2 (700 -> 400 + 300)!
    const splitSaved = await db.transaction((tx) =>
      saveBillingSchedule(tx as unknown as Tx, {
        funnelId,
        rows: [
          { id: m1.id, title: m1.title, amount: "300.00", opportunityProductId: prodAId, accountId: subAId, expectedInvoiceMonth: "February", expectedInvoiceYear: 2028 },
          { id: m2.id, title: "Delivery (40%)", amount: "400.00", opportunityProductId: prodBId, accountId: parentId, expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          { title: "UAT (30%)", amount: "300.00", opportunityProductId: prodAId, accountId: subAId, expectedInvoiceMonth: "May", expectedInvoiceYear: 2027 },
        ],
      })
    )
    expect(splitSaved).toHaveLength(3)
    expect(splitSaved[0]).toMatchObject({ id: m1.id, expectedInvoiceMonth: "February", expectedInvoiceYear: 2028, amount: "300.00" })
    expect(splitSaved[1]).toMatchObject({ id: m2.id, title: "Delivery (40%)", amount: "400.00", opportunityProductId: prodBId })
    expect(splitSaved[2]).toMatchObject({ title: "UAT (30%)", amount: "300.00", accountId: subAId })

    // 5. Individual unlocked milestone detail update (no quotation-line lock error!)
    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      const upd = await updateFunnelMilestone(m2.id, {
        amount: "350.00",
        description: "Updated unlocked milestone directly",
        accountId: subAId,
      })
      expect(upd.ok).toBe(true)
    })

    // Ensure funnel state stayed consistent
    const [fFinal] = await pg`SELECT amount FROM funnels WHERE id = ${funnelId}`
    expect(fFinal.amount).toBe("1000.00")
    expect(await pg`SELECT count(*)::int AS n FROM opportunity_products WHERE funnel_id = ${funnelId}`).toMatchObject([{ n: 2 }])

    // 6. revertMilestoneInvoiced + Primary switch stale quotationLineItemId clearing
    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      runtime.ctx = { ...ctx, can: (k: string) => k !== "finance.reverse" }
      const forbidden = await revertMilestoneInvoiced(m1.id, "Mistaken click")
      expect(forbidden.ok).toBe(false)
      runtime.ctx = ctx
      const blockedDoc = await revertMilestoneInvoiced(m1.id, "Mistaken click")
      expect(blockedDoc.ok).toBe(false)
      await pg`UPDATE finance_docs SET status = 'cancelled' WHERE milestone_id = ${m1.id}`
      const reverted = await revertMilestoneInvoiced(m1.id, "Cancelled invoice allows revert")
      expect(reverted.ok).toBe(true)
    })
    expect((await pg`SELECT status::text FROM payment_milestones WHERE id = ${m1.id}`)[0].status).toBe("pending_invoicing")

    // Tie m1 to a line item on quote 1, then switch Primary to quote 2 and confirm stale quotation_line_item_id is cleared
    const line1Id = randomUUID()
    const quote2Id = randomUUID()
    const line2Id = randomUUID()
    await pg`INSERT INTO quotation_line_items(id, tenant_id, quotation_id, description, unit_price, quantity, line_subtotal, line_total, sort_order)
      VALUES (${line1Id}, ${tenant}, ${quoteId}, 'Line 1', 1000, 1, 1000, 1000, 0)`
    await pg`UPDATE payment_milestones SET quotation_line_item_id = ${line1Id} WHERE id = ${m1.id}`
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, status, is_primary, subtotal, discount_total, tax_total, total, currency)
      VALUES (${quote2Id}, ${tenant}, ${funnelId}, 'Q-FLEX-2', 'sent', false, 1000, 0, 0, 1000, 'MYR')`
    await pg`INSERT INTO quotation_line_items(id, tenant_id, quotation_id, description, unit_price, quantity, line_subtotal, line_total, sort_order)
      VALUES (${line2Id}, ${tenant}, ${quote2Id}, 'Line 2', 1000, 1, 1000, 1000, 0)`

    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx
      runtime.ctx = ctx
      const switched = await setPrimaryQuotation(quote2Id)
      expect(switched.ok).toBe(true)
      const saveAfterSwitch = await saveFunnelBillingScheduleAction(funnelId, [
        { id: m1.id, title: m1.title, amount: "300.00", opportunityProductId: null, accountId: subAId, expectedInvoiceMonth: "February", expectedInvoiceYear: 2028 },
        { id: m2.id, title: "Delivery (40%)", amount: "700.00", opportunityProductId: null, accountId: parentId, expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
      ])
      expect(saveAfterSwitch.ok).toBe(true)
    })
    expect((await pg`SELECT quotation_id, quotation_line_item_id FROM payment_milestones WHERE id = ${m1.id}`)[0])
      .toMatchObject({ quotation_id: quote2Id, quotation_line_item_id: null })
  })

  it("allows saving a payment plan when a legacy invoiced RM 0.00 milestone is locked (KWAP pattern)", async () => {
    const kwapFunnelId = randomUUID()
    const kwapQuoteId = randomUUID()
    const invPosId = randomUUID()
    const invZeroId = randomUUID()
    const pendPosId = randomUUID()
    const pendZeroId = randomUUID()

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${kwapFunnelId}, ${tenant}, ${oppId}, 'KWAP Legacy Funnel', ${parentId}, ${pipelineId}, ${stage4aId}, 'rep', 'MYR', 'won')`
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, realisation_kind, currency, subtotal, discount_total, total)
      VALUES (${kwapQuoteId}, ${tenant}, ${kwapFunnelId}, 'Q-KWAP-1', 'SKWAP', 1, true, 'won', 'full', 'MYR', 1694480, 0, 1694480)`
    await pg`UPDATE funnels SET primary_quotation_id = ${kwapQuoteId}, amount = 1694480 WHERE id = ${kwapFunnelId}`
    await pg`INSERT INTO opportunity_products(tenant_id, funnel_id, account_id, description, quantity, unit_price, discount, total_price, sort_order)
      VALUES (${tenant}, ${kwapFunnelId}, ${parentId}, 'Talend Renewal', 1, 1694480, 0, 1694480, 0)`
    await pg`INSERT INTO payment_milestones(id, tenant_id, funnel_id, quotation_id, title, amount, status, invoice_number, expected_invoice_month, expected_invoice_year, sort_order) VALUES
      (${invPosId}, ${tenant}, ${kwapFunnelId}, ${kwapQuoteId}, '2025 Renewal', 818590.00, 'invoiced', 'QMI-25285', 'December', 2025, 0),
      (${invZeroId}, ${tenant}, ${kwapFunnelId}, ${kwapQuoteId}, '2025 AMS', 0.00, 'invoiced', 'QMI-25285', 'December', 2025, 1),
      (${pendPosId}, ${tenant}, ${kwapFunnelId}, ${kwapQuoteId}, '2026 Renewal', 875890.00, 'pending_invoicing', NULL, 'December', 2026, 2),
      (${pendZeroId}, ${tenant}, ${kwapFunnelId}, ${kwapQuoteId}, '2026 AMS', 0.00, 'pending_invoicing', NULL, 'December', 2026, 3)`

    const db = drizzle(pg)
    // Saving while deleting pending RM 0.00 row & editing pending positive row must succeed even though invZeroId is RM 0.00.
    const saved = await db.transaction((tx) =>
      saveBillingSchedule(tx as unknown as Tx, {
        funnelId: kwapFunnelId,
        rows: [
          { id: invPosId, title: "2025 Renewal", amount: "818590.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2025 },
          { id: invZeroId, title: "2025 AMS", amount: "0.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2026 },
          { id: pendPosId, title: "2026 Renewal Adjusted", amount: "875890.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2026 },
        ],
      })
    )
    expect(saved).toHaveLength(3)
    expect(saved.find((r) => r.id === invZeroId)).toMatchObject({ amount: "0.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2026 })
    expect(saved.find((r) => r.id === pendPosId)).toMatchObject({ title: "2026 Renewal Adjusted", amount: "875890.00" })

    // Still rejects introducing an unlocked/new RM 0.00 row.
    await expect(
      db.transaction((tx) =>
        saveBillingSchedule(tx as unknown as Tx, {
          funnelId: kwapFunnelId,
          rows: [
            { id: invPosId, title: "2025 Renewal", amount: "818590.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2025 },
            { id: invZeroId, title: "2025 AMS", amount: "0.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2025 },
            { id: pendPosId, title: "2026 Renewal Adjusted", amount: "875890.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2026 },
            { title: "New zero row", amount: "0.00", expectedInvoiceMonth: "December", expectedInvoiceYear: 2026 },
          ],
        })
      )
    ).rejects.toThrow("positive amount")
  })
})
