import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Tx } from "@/db"
import { syncFunnelProductsFromQuote } from "@/server/services/quote-sync"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("Product List rows across quotation revisions", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()
  const accountId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stageId = randomUUID()
  const trainingProduct = randomUUID()
  const psProduct = randomUUID()

  async function funnel() {
    const id = randomUUID()
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${id}, ${tenant}, ${oppId}, 'Deal', ${accountId}, ${pipelineId}, ${stageId}, 'rep', 'MYR', 'open')`
    return id
  }
  async function quote(funnelId: string, version: number, lines: { productId: string; description: string; amount: number }[]) {
    const id = randomUUID()
    const net = lines.reduce((s, l) => s + l.amount, 0)
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${id}, ${tenant}, ${funnelId}, ${"Q-" + id.slice(0, 8)}, ${"S" + funnelId.slice(0, 8)}, ${version}, false, 'approved', 'MYR', ${net}, 0, ${net})`
    for (const [i, l] of lines.entries()) {
      await pg`INSERT INTO quotation_line_items(tenant_id, quotation_id, product_id, description, quantity, unit_price, line_subtotal, line_total, sort_order)
        VALUES (${tenant}, ${id}, ${l.productId}, ${l.description}, 1, ${l.amount}, ${l.amount}, ${l.amount}, ${i})`
    }
    return id
  }
  const sync = (funnelId: string, quoteId: string) =>
    drizzle(pg).transaction(tx => syncFunnelProductsFromQuote(tx as unknown as Tx, tenant, funnelId, quoteId))
  const productRows = (funnelId: string) =>
    pg`SELECT id, description, total_price FROM opportunity_products WHERE funnel_id = ${funnelId} ORDER BY sort_order`

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_products_rev_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Rev Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@rev.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency, is_customer) VALUES (${accountId}, ${tenant}, 'Client', 'CLI', 'rep', 'MYR', true)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${accountId}, 'rep', 2026, 1, 'OPP-REV', 'MYR', 'Rev')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES (${stageId}, ${tenant}, ${pipelineId}, '4A', '4a', 'OPEN', 4)`
    await pg`INSERT INTO products(id, tenant_id, name, product_code) VALUES (${trainingProduct}, ${tenant}, 'Training', 'TRN'), (${psProduct}, ${tenant}, 'PS', 'PS')`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("keeps product row ids across a revision", async () => {
    const funnelId = await funnel()
    const q1 = await quote(funnelId, 1, [
      { productId: trainingProduct, description: "Training", amount: 10000 },
      { productId: psProduct, description: "PS", amount: 100000 },
    ])
    await sync(funnelId, q1)
    const before = await productRows(funnelId)
    const q2 = await quote(funnelId, 2, [
      { productId: trainingProduct, description: "Training", amount: 12000 },
      { productId: psProduct, description: "PS", amount: 98000 },
    ])
    await sync(funnelId, q2)
    const after = await productRows(funnelId)
    expect(after.map(r => r.id)).toEqual(before.map(r => r.id))
    expect(after.map(r => r.total_price)).toEqual(["12000.00", "98000.00"])
    const [link] = await pg`SELECT count(*)::int AS n FROM opportunity_products WHERE funnel_id = ${funnelId} AND quotation_id = ${q2}`
    expect(link.n).toBe(2)
  })

  it("keeps one Product List row per line when a same-product line is added above an existing one", async () => {
    const funnelId = await funnel()
    const q1 = await quote(funnelId, 1, [{ productId: psProduct, description: "Support", amount: 1000 }])
    await sync(funnelId, q1)
    const [line1] = await pg`SELECT id FROM quotation_line_items WHERE quotation_id = ${q1}`
    await pg`UPDATE quotation_line_items SET sort_order = 1 WHERE id = ${line1.id}`
    await pg`INSERT INTO quotation_line_items(tenant_id, quotation_id, product_id, description, quantity, unit_price, line_subtotal, line_total, sort_order)
      VALUES (${tenant}, ${q1}, ${psProduct}, 'Support', 1, 500, 500, 500, 0)`
    await pg`UPDATE quotations SET subtotal = 1500, total = 1500 WHERE id = ${q1}`
    await sync(funnelId, q1)
    const rows = await productRows(funnelId)
    expect(rows).toHaveLength(2)
    expect(rows.map(r => r.total_price).sort()).toEqual(["1000.00", "500.00"])
  })

  it("drops a product even when a voided milestone still points at it", async () => {
    const funnelId = await funnel()
    const q1 = await quote(funnelId, 1, [
      { productId: trainingProduct, description: "Training", amount: 10000 },
      { productId: psProduct, description: "PS", amount: 100000 },
    ])
    await sync(funnelId, q1)
    const [training] = await productRows(funnelId)
    const [voided] = await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnelId}, ${q1}, ${training.id}, 'Old training', 10000, 'March', 2027) RETURNING id`
    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, status, reason, impact, requester_member_id)
      VALUES (${tenant}, 'payment_milestone', ${voided.id}, 'approved', 'test', '{}'::jsonb, 'rep')`
    const q2 = await quote(funnelId, 2, [{ productId: psProduct, description: "PS", amount: 110000 }])
    await sync(funnelId, q2)
    expect(await productRows(funnelId)).toHaveLength(1)
    const [after] = await pg`SELECT opportunity_product_id, title FROM payment_milestones WHERE id = ${voided.id}`
    expect(after).toMatchObject({ opportunity_product_id: null, title: "Old training" })
    await expect(pg`UPDATE payment_milestones SET title = 'changed' WHERE id = ${voided.id}`).rejects.toThrow("Voided records are read-only")
  })

  it("drops the product row when the revision removes that product", async () => {
    const funnelId = await funnel()
    const q1 = await quote(funnelId, 1, [
      { productId: trainingProduct, description: "Training", amount: 10000 },
      { productId: psProduct, description: "PS", amount: 100000 },
    ])
    await sync(funnelId, q1)
    const [training, ps] = await productRows(funnelId)
    const [milestone] = await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, opportunity_product_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnelId}, ${q1}, ${training.id}, 'Training', 10000, 'March', 2027) RETURNING id`
    const q2 = await quote(funnelId, 2, [{ productId: psProduct, description: "PS", amount: 110000 }])
    await sync(funnelId, q2)
    expect((await productRows(funnelId)).map(r => r.id)).toEqual([ps.id])
    const [after] = await pg`SELECT opportunity_product_id FROM payment_milestones WHERE id = ${milestone.id}`
    expect(after.opportunity_product_id).toBeNull()
  })
})
