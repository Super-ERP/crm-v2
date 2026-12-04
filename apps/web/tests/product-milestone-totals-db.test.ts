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

describe.skipIf(!url)("per-product milestone totals in PostgreSQL", () => {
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

  it("saveBillingSchedule rejects a plan whose PS milestones total 90,000", async () => {
    const { funnelId, productIds: [training, ps] } = await deal()
    await expect(inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Training", "20000.00", training), row("PS", "90000.00", ps),
    ] }))).rejects.toThrow("Training: milestones total RM 20,000.00, must equal the product total RM 10,000.00 excluding tax.")
  })

  it("saveBillingSchedule rejects a row with no product when the Funnel has products", async () => {
    const { funnelId, productIds: [, ps] } = await deal()
    await expect(inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Deposit", "10000.00", null), row("PS", "100000.00", ps),
    ] }))).rejects.toThrow('Pick a product for milestone "Deposit".')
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

  it("assertBillingScheduleForFunnel blocks 4a / Won when a product is off", async () => {
    const { funnelId, quoteId, productIds: [training, ps] } = await deal()
    await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, expected_invoice_month, expected_invoice_year) VALUES
      (${tenant}, ${funnelId}, ${quoteId}, ${training}, 'Training', 20000, 'March', 2027),
      (${tenant}, ${funnelId}, ${quoteId}, ${ps}, 'PS', 90000, 'March', 2027)`
    await expect(inTx(tx => assertBillingScheduleForFunnel(tx, funnelId))).rejects.toThrow("Training: milestones total RM 20,000.00")
  })

  it("keeps a deal with invoiced sen-level product drift editable and past the gates", async () => {
    const { funnelId, quoteId, productIds: [training, ps] } = await deal()
    const [inv] = await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnelId}, ${quoteId}, ${training}, 'Training', 10000.02, 'invoiced', 'March', 2026) RETURNING id`
    const [open] = await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnelId}, ${quoteId}, ${ps}, 'PS', 99999.98, 'March', 2027) RETURNING id`
    const saved = await inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Training", "10000.02", training, inv.id), { ...row("PS", "99999.98", ps, open.id), expectedInvoiceMonth: "June" },
    ] }))
    expect(saved.find(r => r.id === open.id)).toMatchObject({ expectedInvoiceMonth: "June" })
    await expect(inTx(tx => assertBillingScheduleForFunnel(tx, funnelId))).resolves.toBeUndefined()
    await expect(inTx(tx => saveBillingSchedule(tx, { funnelId, rows: [
      row("Training", "10000.02", training, inv.id), row("PS", "89999.98", ps, open.id), row("Extra", "10000.00", training),
    ] }))).rejects.toThrow("Training: milestones total RM 20,000.02")
  })

  it("createFunnelMilestone requires a product and rejects exceeding it", async () => {
    const { funnelId, quoteId, productIds: [training] } = await deal()
    await pg`UPDATE quotations SET status = 'won' WHERE id = ${quoteId}`
    const missing = await inTx(() => createFunnelMilestone({ funnelId, title: "Loose", amount: "5000.00", expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 }))
    expect(missing).toMatchObject({ ok: false, error: expect.stringContaining('Pick a product for milestone "Loose".') })
    const over = await inTx(() => createFunnelMilestone({ funnelId, title: "Too much", amount: "10000.01", opportunityProductId: training, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 }))
    expect(over).toMatchObject({ ok: false, error: expect.stringContaining("Milestones for Training would exceed its product total.") })
    const ok = await inTx(() => createFunnelMilestone({ funnelId, title: "Training", amount: "10000.00", opportunityProductId: training, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 }))
    expect(ok).toEqual(expect.objectContaining({ ok: true }))
  })

  it("seeds one milestone per product", async () => {
    const { funnelId, quoteId, productIds: [training, ps] } = await deal()
    const seeded = await inTx(tx => seedDefaultMilestone(tx, ctx, funnelId, { id: quoteId, subtotal: "110000", discountTotal: "0" }, "2026-12-04"))
    expect(seeded).toBe(true)
    const rows = await pg`SELECT title, amount, opportunity_product_id, expected_invoice_month FROM payment_milestones WHERE funnel_id = ${funnelId} ORDER BY sort_order`
    expect(rows.map(r => [r.title, r.amount, r.opportunity_product_id, r.expected_invoice_month])).toEqual([
      ["Training", "10000.00", training, "December"],
      ["PS", "100000.00", ps, "December"],
    ])
  })
})
