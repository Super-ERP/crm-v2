import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"

vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))

import { saveFunnelProducts, type FunnelProductInput } from "@/server/services/funnel-products"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("BOM save smart quotation auto-revision in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()
  const parentId = randomUUID()
  const subAId = randomUUID()
  const subBId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stageId = randomUUID()
  const prodA = randomUUID()
  const prodB = randomUUID()

  const ctx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: true,
    permissions: new Set(["quotation.manage_any", "opportunity.update"]),
    can: () => true,
  } as unknown as ServerContext

  async function makeFunnel() {
    const id = randomUUID()
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${id}, ${tenant}, ${oppId}, 'BOM Deal', ${parentId}, ${pipelineId}, ${stageId}, 'rep', 'MYR', 'open')`
    return id
  }

  const saveBom = (funnelId: string, rows: FunnelProductInput[]) =>
    drizzle(pg).transaction((tx) => saveFunnelProducts(tx as unknown as Tx, ctx, funnelId, rows))

  async function seedQuoteFromBom(
    funnelId: string,
    opts: { quoteNumber: string; status: string; billToAccountId?: string | null; bomIds: string[] }
  ) {
    const id = randomUUID()
    const bomRows = await pg<{ id: string; account_id: string | null; product_id: string | null; description: string; quantity: string; unit_price: string; discount: string; total_price: string }[]>`
      SELECT id, account_id, product_id, description, quantity::text, unit_price::text, discount::text, total_price::text
      FROM opportunity_products
      WHERE funnel_id = ${funnelId} AND id = ANY(${opts.bomIds}::uuid[])
      ORDER BY sort_order
    `
    const net = bomRows.reduce((s, r) => s + Number(r.total_price), 0)
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, status, bom_version, currency, subtotal, header_discount, discount_total, tax_total, total, bill_to_account_id)
      VALUES (${id}, ${tenant}, ${funnelId}, ${opts.quoteNumber}, ${opts.quoteNumber}, 1, ${opts.status}, 1, 'MYR', ${net}, 0, 0, 0, ${net}, ${opts.billToAccountId ?? parentId})`
    for (const [i, r] of bomRows.entries()) {
      await pg`INSERT INTO quotation_line_items(tenant_id, quotation_id, opportunity_product_id, account_id, product_id, description, quantity, unit_price, discount_percent, line_subtotal, line_tax, line_total, sort_order)
        VALUES (${tenant}, ${id}, ${r.id}, ${r.account_id}, ${r.product_id}, ${r.description}, ${r.quantity}, ${r.unit_price}, ${r.discount}, ${r.total_price}, 0, ${r.total_price}, ${i})`
    }
    return id
  }

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_bom_rev_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'BOM Rev Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@bomrev.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO tenant_settings(organization_id, entity_code, quote_next_number, quote_pad_width, product_types, currencies, default_currency)
      VALUES (${tenant}, 'QM', 100, 4, '[{"code":"L","name":"License"}]', '["MYR"]', 'MYR')`
    await pg`INSERT INTO accounts(id, tenant_id, parent_account_id, name, code, owner_member_id, currency, is_customer) VALUES
      (${parentId}, ${tenant}, NULL, 'HQ', 'HQ', 'rep', 'MYR', true),
      (${subAId}, ${tenant}, ${parentId}, 'Sub A', 'SUBA', 'rep', 'MYR', false),
      (${subBId}, ${tenant}, ${parentId}, 'Sub B', 'SUBB', 'rep', 'MYR', false)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${parentId}, 'rep', 2026, 1, 'OPP-BOM', 'MYR', 'BOM Rev')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES (${stageId}, ${tenant}, ${pipelineId}, '4A', '4a', 'OPEN', 4)`
    await pg`INSERT INTO products(id, tenant_id, name, product_code) VALUES (${prodA}, ${tenant}, 'Training', 'TRN'), (${prodB}, ${tenant}, 'PS', 'PS')`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("revises only the affected split approved quote, preserves the untouched quote, and keeps old status approved", async () => {
    const funnelId = await makeFunnel()
    const init = await saveBom(funnelId, [
      { accountId: subAId, productId: prodA, description: "Sub A Training", quantity: "1", unitPrice: "1000.00", discount: "0" },
      { accountId: subBId, productId: prodB, description: "Sub B PS", quantity: "1", unitPrice: "2000.00", discount: "0" },
    ])
    const [rowA, rowB] = init.rows
    const qA = await seedQuoteFromBom(funnelId, { quoteNumber: "Q-0100-SUBA", status: "approved", billToAccountId: subAId, bomIds: [rowA.id] })
    const qB = await seedQuoteFromBom(funnelId, { quoteNumber: "Q-0101-SUBB", status: "approved", billToAccountId: subBId, bomIds: [rowB.id] })

    // Change only Sub A price -> only qA gets superseded by a new Draft revision.
    const edited = await saveBom(funnelId, [
      { id: rowA.id, accountId: subAId, productId: prodA, description: "Sub A Training", quantity: "1", unitPrice: "1500.00", discount: "0" },
      { id: rowB.id, accountId: subBId, productId: prodB, description: "Sub B PS", quantity: "1", unitPrice: "2000.00", discount: "0" },
    ])
    expect(edited.bomVersion).toBe(3)
    expect(edited.triggeredQuotations).toHaveLength(1)
    const revId = edited.triggeredQuotations[0].id

    const [qAAfter] = await pg`SELECT status::text, bom_superseded_at, bom_superseded_by_id FROM quotations WHERE id = ${qA}`
    expect(qAAfter.status).toBe("approved")
    expect(qAAfter.bom_superseded_at).not.toBeNull()
    expect(qAAfter.bom_superseded_by_id).toBe(revId)

    const [qBAfter] = await pg`SELECT status::text, bom_superseded_at, bom_superseded_by_id FROM quotations WHERE id = ${qB}`
    expect(qBAfter).toEqual({ status: "approved", bom_superseded_at: null, bom_superseded_by_id: null })

    const [revRow] = await pg`SELECT status::text, revision_of_id, subtotal::text, total::text FROM quotations WHERE id = ${revId}`
    expect(revRow).toEqual({ status: "draft", revision_of_id: qA, subtotal: "1500.00", total: "1500.00" })

    // Identical save is a no-op (no version bump, no extra revisions).
    const noop = await saveBom(funnelId, [
      { id: rowA.id, accountId: subAId, productId: prodA, description: "Sub A Training", quantity: "1", unitPrice: "1500.00", discount: "0" },
      { id: rowB.id, accountId: subBId, productId: prodB, description: "Sub B PS", quantity: "1", unitPrice: "2000.00", discount: "0" },
    ])
    expect(noop.bomVersion).toBe(3)
    expect(noop.triggeredQuotations).toHaveLength(0)
  })

  it("detects deleted BOM rows before ON DELETE SET NULL and recalls affected pending_approval quotes to draft", async () => {
    const funnelId = await makeFunnel()
    const init = await saveBom(funnelId, [
      { productId: prodA, description: "Line 1", quantity: "1", unitPrice: "1000.00", discount: "0" },
      { productId: prodB, description: "Line 2", quantity: "1", unitPrice: "2000.00", discount: "0" },
    ])
    const [row1, row2] = init.rows
    const qApproved = await seedQuoteFromBom(funnelId, { quoteNumber: "Q-0200", status: "approved", bomIds: [row1.id, row2.id] })
    const qPending = await seedQuoteFromBom(funnelId, { quoteNumber: "Q-0201", status: "pending_approval", bomIds: [row1.id] })

    // Delete row1 while keeping row2.
    const afterDel = await saveBom(funnelId, [
      { id: row2.id, productId: prodB, description: "Line 2", quantity: "1", unitPrice: "2000.00", discount: "0" },
    ])
    expect(afterDel.triggeredQuotations).toHaveLength(1)
    const [oldApproved] = await pg`SELECT status::text, bom_superseded_at, bom_superseded_by_id FROM quotations WHERE id = ${qApproved}`
    expect(oldApproved.status).toBe("approved")
    expect(oldApproved.bom_superseded_at).not.toBeNull()
    expect(oldApproved.bom_superseded_by_id).toBe(afterDel.triggeredQuotations[0].id)

    const [recalledPending] = await pg`SELECT status::text, subtotal::text FROM quotations WHERE id = ${qPending}`
    expect(recalledPending).toEqual({ status: "draft", subtotal: "0.00" })
  })

  it("leaves won quotations untouched and spawns one new Draft for post-Won BOM additions", async () => {
    const funnelId = await makeFunnel()
    const init = await saveBom(funnelId, [
      { productId: prodA, description: "Core", quantity: "1", unitPrice: "5000.00", discount: "0" },
    ])
    const [row1] = init.rows
    const qWon = await seedQuoteFromBom(funnelId, { quoteNumber: "Q-0300", status: "won", bomIds: [row1.id] })

    const expanded = await saveBom(funnelId, [
      { id: row1.id, productId: prodA, description: "Core", quantity: "1", unitPrice: "5000.00", discount: "0" },
      { productId: prodB, description: "Add-on", quantity: "1", unitPrice: "1200.00", discount: "0" },
    ])
    expect(expanded.triggeredQuotations).toHaveLength(1)

    const [wonAfter] = await pg`SELECT status::text, bom_superseded_at, bom_superseded_by_id FROM quotations WHERE id = ${qWon}`
    expect(wonAfter).toEqual({ status: "won", bom_superseded_at: null, bom_superseded_by_id: null })

    const [addonQuote] = await pg`SELECT status::text, subtotal::text, total::text FROM quotations WHERE id = ${expanded.triggeredQuotations[0].id}`
    expect(addonQuote).toEqual({ status: "draft", subtotal: "1200.00", total: "1200.00" })
  })
})
