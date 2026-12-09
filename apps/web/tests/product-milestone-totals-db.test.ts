import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"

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
import { createFunnelMilestone } from "@/app/(app)/payment-milestones/actions"
import { seedDefaultMilestone } from "@/server/services/quotation-won"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("optional milestone product links in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()
  const accountId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stageId = randomUUID()
  const ctx = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: true,
    permissions: new Set(["payment_milestone.view", "payment_milestone.manage"]),
    can: () => true,
  } as unknown as ServerContext

  /** Funnel at 4a with an approved RM 110,000 Primary and products Training 10,000 + PS 100,000. */
  async function deal(products: { description: string; total: string }[] = [
    { description: "Training", total: "10000" },
    { description: "PS", total: "100000" },
  ]) {
    const funnelId = randomUUID()
    const quoteId = randomUUID()
    const net = products.reduce((sum, p) => sum + Number(p.total), 0)
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'Deal', ${accountId}, ${pipelineId}, ${stageId}, 'rep', 'MYR', 'open')`
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${quoteId}, ${tenant}, ${funnelId}, ${"Q-" + funnelId.slice(0, 8)}, ${"S" + funnelId.slice(0, 8)}, 1, true, 'approved', 'MYR', ${net}, 0, ${net})`
    await pg`UPDATE funnels SET primary_quotation_id = ${quoteId}, amount = ${net} WHERE id = ${funnelId}`
    const ids: string[] = []
    for (const [index, p] of products.entries()) {
      const id = randomUUID()
      ids.push(id)
      await pg`INSERT INTO opportunity_products(id, tenant_id, funnel_id, description, quantity, unit_price, discount, total_price, sort_order)
        VALUES (${id}, ${tenant}, ${funnelId}, ${p.description}, 1, ${p.total}, 0, ${p.total}, ${index})`
    }
    return { funnelId, quoteId, productIds: ids }
  }

  const row = (title: string, amount: string, opportunityProductId: string | null, id?: string) => ({
    ...(id ? { id } : {}), title, amount, opportunityProductId, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027,
  })
  const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
    drizzle(pg).transaction(async tx => {
      runtime.tx = tx as unknown as Tx
      return work(tx as unknown as Tx)
    })

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_product_totals_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Totals Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@totals.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency, is_customer) VALUES (${accountId}, ${tenant}, 'Client', 'CLI', 'rep', 'MYR', true)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${accountId}, 'rep', 2026, 1, 'OPP-TOT', 'MYR', 'Totals')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES (${stageId}, ${tenant}, ${pipelineId}, '4A', '4a', 'OPEN', 4)`
    runtime.ctx = ctx
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("saveBillingSchedule accepts products that don't balance when the deal total matches", async () => {
    const { funnelId, productIds: [training, ps] } = await deal()
    const saved = await inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Training", "20000.00", training), row("PS", "90000.00", ps),
    ] }))
    expect(saved).toHaveLength(2)
  })

  it("saveBillingSchedule accepts a milestone with no product", async () => {
    const { funnelId, productIds: [, ps] } = await deal()
    const saved = await inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Deposit", "10000.00", null), row("PS", "100000.00", ps),
    ] }))
    expect(saved.map(r => r.opportunityProductId)).toEqual([null, ps])
  })

  it("saveBillingSchedule still requires the deal total", async () => {
    const { funnelId, productIds: [training] } = await deal()
    await expect(inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [row("Training", "10000.00", training)] })))
      .rejects.toThrow()
  })

  it("saveBillingSchedule accepts PS split into three", async () => {
    const { funnelId, productIds: [training, ps] } = await deal()
    const saved = await inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Training", "10000.00", training),
      row("PS 1", "30000.00", ps), row("PS 2", "40000.00", ps), row("PS 3", "30000.00", ps),
    ] }))
    expect(saved).toHaveLength(4)
  })

  it("allows linking a product on a locked milestone", async () => {
    const { funnelId, quoteId, productIds: [training, ps] } = await deal()
    const [locked] = await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, title, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnelId}, ${quoteId}, 'Imported training', 10000, 'invoiced', 'March', 2026) RETURNING id`
    const saved = await inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Imported training", "10000.00", training, locked.id), row("PS", "100000.00", ps),
    ] }))
    expect(saved.find(r => r.id === locked.id)).toMatchObject({ opportunityProductId: training, amount: "10000.00", status: "invoiced" })
    await expect(inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Imported training", "9000.00", training, locked.id), row("PS", "101000.00", ps),
    ] }))).rejects.toThrow("Milestones with finance history only allow invoice month and year updates.")
  })

  it("assertBillingScheduleForFunnel passes 4a / Won when products are off but the deal total matches", async () => {
    const { funnelId, quoteId, productIds: [training] } = await deal()
    await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, expected_invoice_month, expected_invoice_year) VALUES
      (${tenant}, ${funnelId}, ${quoteId}, ${training}, 'Training', 20000, 'March', 2027),
      (${tenant}, ${funnelId}, ${quoteId}, null, 'Balance', 90000, 'March', 2027)`
    await expect(inTx(tx => assertBillingScheduleForFunnel(tx, funnelId))).resolves.toBeUndefined()
  })

  it("createFunnelMilestone accepts a milestone with no product and above a product's total", async () => {
    const { funnelId, quoteId, productIds: [training] } = await deal()
    await pg`UPDATE quotations SET status = 'won' WHERE id = ${quoteId}`
    const loose = await inTx(() => createFunnelMilestone({ funnelId, title: "Loose", amount: "5000.00", expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 }))
    expect(loose).toEqual(expect.objectContaining({ ok: true }))
    const over = await inTx(() => createFunnelMilestone({ funnelId, title: "Training", amount: "20000.00", opportunityProductId: training, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 }))
    expect(over).toEqual(expect.objectContaining({ ok: true }))
  })

  it("seeds one whole-deal milestone with no product when the deal has several products", async () => {
    const { funnelId, quoteId } = await deal()
    const seeded = await inTx(tx => seedDefaultMilestone(tx, ctx, funnelId, { id: quoteId, subtotal: "110000", discountTotal: "0" }, "2026-12-04"))
    expect(seeded).toBe(true)
    const rows = await pg`SELECT amount, opportunity_product_id, expected_invoice_month FROM payment_milestones WHERE funnel_id = ${funnelId}`
    expect(rows.map(r => [r.amount, r.opportunity_product_id, r.expected_invoice_month])).toEqual([["110000.00", null, "December"]])
  })

  it("links the seeded milestone when the deal has exactly one product", async () => {
    const { funnelId, quoteId, productIds: [only] } = await deal([{ description: "PS\nDuration: 20 days", total: "100000" }])
    await inTx(tx => seedDefaultMilestone(tx, ctx, funnelId, { id: quoteId, subtotal: "100000", discountTotal: "0" }, "2026-12-04"))
    const rows = await pg`SELECT title, amount, opportunity_product_id FROM payment_milestones WHERE funnel_id = ${funnelId}`
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ amount: "100000.00", opportunity_product_id: only })
    expect(rows[0].title).not.toContain("Duration")
  })
})
