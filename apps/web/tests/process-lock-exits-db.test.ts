import { randomUUID } from "node:crypto"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import type postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"

const runtime = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({ getEntitledModuleMap: async () => ({ finance: false }), requireEntitledModule: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import { assertBillingScheduleForFunnel } from "@/server/services/billing-schedule"
import { markQuotationWon, seedDefaultMilestone } from "@/server/services/quotation-won"

/** Old data and half-finished deals must always leave the salesperson a way forward. */
describe.skipIf(!process.env.TEST_DATABASE_ADMIN_URL)("process locks leave a way forward in PostgreSQL", () => {
  let handle: IsolatedMigratedDb
  let pg: ReturnType<typeof postgres>
  let seq = 0
  const tenant = `lock-${randomUUID()}`
  const account = randomUUID(), parent = randomUUID(), pipeline = randomUUID(), s4a = randomUUID(), sWon = randomUUID()
  const ctx = { tenantId: tenant, memberId: "lock-mgr", userId: "lock-mgr", isSuperadmin: true, permissions: new Set(), can: () => true } as unknown as ServerContext
  const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
    drizzle(pg).transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.current_tenant', ${tenant}, true)`)
      return work(tx as unknown as Tx)
    })

  async function deal(o: { nature?: string; scope?: string | null; milestones?: { amount: string; status?: string }[] } = {}) {
    const funnel = randomUUID(), quote = randomUUID(), line = randomUUID(), product = randomUUID()
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,product_type_code,project_natures,project_code,status)
      values(${funnel},${tenant},${parent},'Deal',${account},${pipeline},${s4a},'lock-mgr','MYR',${o.nature ?? "L"},${JSON.stringify([o.nature ?? "L"])}::text::jsonb,${`C-${++seq}`},'open')`
    await addQuote(funnel, quote, "approved")
    await pg`insert into quotation_line_items(id,tenant_id,quotation_id,description,quantity,unit_price,line_subtotal,line_total,sort_order)
      values(${line},${tenant},${quote},'Licence',1,100,100,108,0)`
    if (o.scope !== null) {
      await pg`insert into opportunity_products(id,tenant_id,funnel_id,description,quantity,unit_price,total_price,quotation_id,quotation_line_item_id)
        values(${product},${tenant},${funnel},'Licence',1,100,${o.scope ?? "100"},${quote},${line})`
    }
    for (const [i, m] of (o.milestones ?? [{ amount: "100" }]).entries()) {
      await pg`insert into payment_milestones(tenant_id,funnel_id,quotation_id,opportunity_product_id,title,amount,status,expected_invoice_month,expected_invoice_year,sort_order)
        values(${tenant},${funnel},${quote},${o.scope === null ? null : product},'Full',${m.amount},${m.status ?? "pending_invoicing"},'January',2027,${i})`
    }
    return { funnel, quote, product }
  }
  async function addQuote(funnel: string, quote: string, status: string) {
    await pg`insert into quotations(id,tenant_id,funnel_id,quote_number,status,subtotal,tax_total,total,currency)
      values(${quote},${tenant},${funnel},${`Q-${++seq}`},${status},100,8,108,'MYR')`
  }

  beforeAll(async () => {
    handle = await createIsolatedMigratedDb("process_locks", { max: 2 }); pg = handle.pg
    await pg`insert into organization(id,name,slug) values(${tenant},'Locks',${tenant})`
    await pg`insert into "user"(id,name,email) values('lock-mgr','Manager','lock-mgr@example.invalid')`
    await pg`insert into member(id,organization_id,user_id) values('lock-mgr',${tenant},'lock-mgr')`
    await pg`insert into tenant_settings(organization_id,entity_code,product_types) values(${tenant},'QM','[{"code":"L","name":"License"}]')`
    await pg`insert into accounts(id,tenant_id,name,code,owner_member_id) values(${account},${tenant},'Customer','ACME','lock-mgr')`
    await pg`insert into opportunities(id,tenant_id,account_id,owner_member_id,opportunity_year,opportunity_number,code,name) values(${parent},${tenant},${account},'lock-mgr',2026,1,'O-1','O-1')`
    const contact = randomUUID()
    await pg`insert into persons(id,tenant_id,account_id,first_name,owner_member_id) values(${contact},${tenant},${account},'Contact','lock-mgr')`
    await pg`update opportunities set owner_contact_id=${contact} where id=${parent}`
    await pg`insert into pipelines(id,tenant_id,name) values(${pipeline},${tenant},'Sales')`
    await pg`insert into pipeline_stages(id,tenant_id,pipeline_id,name,code,kind,sort_order) values
      (${s4a},${tenant},${pipeline},'4A','4a','OPEN',4),(${sWon},${tenant},${pipeline},'Won','won','WON',5)`
    runtime.run.mockImplementation((_t: string, work: (tx: Tx) => Promise<unknown>) => inTx(work))
  }, 60000)
  afterAll(() => handle?.cleanup())

  it("accepts an invoiced RM 0.00 milestone nobody can edit, but not an open one", async () => {
    const locked = await deal({ milestones: [{ amount: "100" }, { amount: "0", status: "invoiced" }] })
    await inTx((tx) => assertBillingScheduleForFunnel(tx, locked.funnel))
    const open = await deal({ milestones: [{ amount: "100" }, { amount: "0" }] })
    await expect(inTx((tx) => assertBillingScheduleForFunnel(tx, open.funnel))).rejects.toThrow("positive amount")
  })

  it("seeds the default milestone from the BOM total", async () => {
    const { funnel, quote } = await deal({ scope: "150", milestones: [] })
    await inTx((tx) => seedDefaultMilestone(tx, ctx, funnel, { id: quote, subtotal: "100", discountTotal: "0" }, "2026-12-01"))
    expect((await pg`select amount::text from payment_milestones where funnel_id=${funnel}`)[0].amount).toBe("150.00")
    await inTx((tx) => assertBillingScheduleForFunnel(tx, funnel))
  })

  it("replaces a Project Nature that is no longer configured when marking Won", async () => {
    const { funnel, quote } = await deal({ nature: "OLD" })
    const result = await inTx((tx) => markQuotationWon(tx, ctx, {
      quotationId: quote, acceptedOn: "2026-12-01", note: "", proof: null, noProofReason: "Old deal", projectNatureCode: "L", source: "manual",
    }))
    expect(result.outcome).toBe("moved")
    expect((await pg`select product_type_code, project_natures from funnels where id=${funnel}`)[0]).toEqual({ product_type_code: "L", project_natures: ["L"] })
  })
})
