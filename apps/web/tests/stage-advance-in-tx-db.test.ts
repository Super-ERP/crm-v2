import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import type { WonRequestPayload } from "@/lib/quotation-won"

const runtime = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("@/lib/modules.server", () => ({ getEntitledModuleMap: async () => ({ finance: false }) }))

import { advanceStageInTx, requestStageAdvance, wouldNeedStageApproval, type AdvanceInput } from "@/server/services/stage"
import { assertBillingScheduleForFunnel } from "@/server/services/billing-schedule"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("stage advance inside a caller transaction (JIE-113)", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]
  const tenant = randomUUID(), account = randomUUID(), parent = randomUUID(), pipeline = randomUUID()
  const s0e = randomUUID(), s3 = randomUUID(), s4a = randomUUID(), sWon = randomUUID()

  const repCtx = {
    tenantId: tenant, memberId: "won-rep", userId: "won-rep", isSuperadmin: false,
    can: (key: string) => key !== PERMISSIONS.STAGE_ADVANCE_APPROVE,
  } as unknown as ServerContext
  const mgrCtx = {
    tenantId: tenant, memberId: "won-mgr", userId: "won-mgr", isSuperadmin: false, can: () => true,
  } as unknown as ServerContext

  const payload = (acceptedOn: string): WonRequestPayload => ({
    acceptedOn, note: "Customer signed", attachmentId: null, noProofReason: "Verbal", lapsed: false,
    validUntil: null, previousStatus: "sent",
  })

  async function makeFunnel(stageId: string, quoteStatus: string, owner = "won-rep") {
    const funnel = randomUUID(), quote = randomUUID()
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,product_type_code,project_natures)
      values(${funnel},${tenant},${parent},'Deal',${account},${pipeline},${stageId},${owner},'MYR','L','["L"]')`
    await pg`insert into quotations(id,tenant_id,funnel_id,quote_number,status,subtotal,tax_total,total,currency)
      values(${quote},${tenant},${funnel},${quote},${quoteStatus},100,8,108,'MYR')`
    await pg`update funnels set primary_quotation_id=${quote} where id=${funnel}`
    await pg`insert into payment_milestones(tenant_id,funnel_id,quotation_id,title,amount,expected_invoice_month,expected_invoice_year,sort_order)
      values(${tenant},${funnel},${quote},'Full',100,'January',2027,0)`
    return { funnel, quote }
  }
  const inTx = (ctx: ServerContext, input: AdvanceInput) =>
    runtime.run(tenant, async (tx: Tx) => {
      const { outboxIds: _outboxIds, ...outcome } = await advanceStageInTx(tx, ctx, input)
      return outcome
    }) as Promise<{ moved: boolean; approvalRequestId?: string }>
  const stageOf = async (funnel: string) => (await pg`select current_stage_id from funnels where id=${funnel}`)[0].current_stage_id

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("stage_in_tx"); pg = dbHandle.pg
    await pg`insert into organization(id,name,slug) values(${tenant},'Won test',${tenant})`
    await pg`insert into "user"(id,name,email) values('won-rep','Rep','won-rep@example.invalid'),('won-mgr','Manager','won-mgr@example.invalid')`
    await pg`insert into member(id,organization_id,user_id) values('won-rep',${tenant},'won-rep'),('won-mgr',${tenant},'won-mgr')`
    const mgrRole = randomUUID(), repRole = randomUUID()
    await pg`insert into roles(id,tenant_id,name) values(${mgrRole},${tenant},'Sales Manager'),(${repRole},${tenant},'Salesperson')`
    await pg`insert into permissions(key,description) values(${PERMISSIONS.STAGE_ADVANCE_APPROVE},'Approve stages') on conflict(key) do nothing`
    await pg`insert into role_permissions(tenant_id,role_id,permission_id) select ${tenant},${mgrRole},id from permissions where key=${PERMISSIONS.STAGE_ADVANCE_APPROVE}`
    await pg`insert into member_roles(tenant_id,member_id,role_id) values(${tenant},'won-mgr',${mgrRole}),(${tenant},'won-rep',${repRole})`
    await pg`insert into membership_profiles(tenant_id,member_id,manager_member_id,role_id,status) values
      (${tenant},'won-rep','won-mgr',${repRole},'active'),(${tenant},'won-mgr',null,${mgrRole},'active')`
    await pg`insert into tenant_settings(organization_id,entity_code,product_types) values(${tenant},'QM','[{"code":"L","name":"License"}]')`
    await pg`insert into accounts(id,tenant_id,name,code,owner_member_id) values(${account},${tenant},'Customer','ACME','won-rep')`
    await pg`insert into opportunities(id,tenant_id,account_id,owner_member_id,opportunity_year,opportunity_number,code,name) values(${parent},${tenant},${account},'won-rep',2026,1,'QMOPP-1','QMOPP-1')`
    const contact = randomUUID()
    await pg`insert into persons(id,tenant_id,account_id,first_name,owner_member_id) values(${contact},${tenant},${account},'Contact','won-rep')`
    await pg`update opportunities set owner_contact_id=${contact} where id=${parent}`
    await pg`insert into pipelines(id,tenant_id,name) values(${pipeline},${tenant},'Sales')`
    await pg`insert into pipeline_stages(id,tenant_id,pipeline_id,name,code,kind,sort_order,required_fields) values
      (${s0e},${tenant},${pipeline},'0E Start','0e','OPEN',0,'[]'::jsonb),
      (${s3},${tenant},${pipeline},'3B Propose','3b','OPEN',3,'[]'::jsonb),
      (${s4a},${tenant},${pipeline},'4A Commit','4a','OPEN',4,'[]'::jsonb),
      (${sWon},${tenant},${pipeline},'Closed Won','won','WON',5,'[]'::jsonb)`
    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )
  }, 60000)
  afterAll(() => dbHandle?.cleanup())

  it("advanceStageInTx rolls back with the caller's transaction", async () => {
    const { funnel } = await makeFunnel(s0e, "sent")
    await expect(runtime.run(tenant, async (tx: Tx) => {
      const outcome = await advanceStageInTx(tx, mgrCtx, { funnelId: funnel, targetStageId: s3 })
      expect(outcome).toMatchObject({ moved: true, outboxIds: [] })
      expect((await tx.execute<{ id: string }>(sql`select current_stage_id as id from funnels where id=${funnel}`))[0].id).toBe(s3)
      throw new Error("caller failed")
    })).rejects.toThrow("caller failed")
    expect(await stageOf(funnel)).toBe(s0e)
    expect(await pg`select id from funnel_stage_history where funnel_id=${funnel}`).toHaveLength(0)
    // The wrapper still commits on its own.
    expect(await requestStageAdvance(mgrCtx, { funnelId: funnel, targetStageId: s3 })).toEqual({ moved: true })
    expect(await stageOf(funnel)).toBe(s3)
  })

  it("stores the Won payload on the approval request when approval is needed", async () => {
    const { funnel, quote } = await makeFunnel(s3, "sent")
    const first = await inTx(repCtx, {
      funnelId: funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" },
      source: "quote_won", wonQuotationId: quote, wonRequest: payload("2026-11-30"),
    })
    expect(first.moved).toBe(false)
    if (!first.approvalRequestId) throw new Error("Expected an approval request")
    const [req] = await pg`select won_quotation_id,won_payload,approver_member_id from stage_approval_requests where id=${first.approvalRequestId}`
    expect(req.won_quotation_id).toBe(quote)
    expect(req.won_payload).toMatchObject({ acceptedOn: "2026-11-30", previousStatus: "sent" })
    expect(req.approver_member_id).toBe("won-mgr")
    expect(await stageOf(funnel)).toBe(s3)

    // Re-asking for the same stage reuses the pending request and refreshes the Won data.
    const [{ project_code: code }] = await pg`select project_code from funnels where id=${funnel}`
    const again = await inTx(repCtx, {
      funnelId: funnel, targetStageId: sWon, projectCodeChoice: { mode: "existing", code },
      source: "quote_won", wonQuotationId: quote, wonRequest: payload("2026-12-01"),
    })
    expect(again.approvalRequestId).toBe(first.approvalRequestId)
    const [reused] = await pg`select won_payload from stage_approval_requests where id=${first.approvalRequestId}`
    expect(reused.won_payload.acceptedOn).toBe("2026-12-01")
    expect(await pg`select id from stage_approval_requests where funnel_id=${funnel}`).toHaveLength(1)
  })

  it("checks the billing schedule against the given quotation even when it is a Draft", async () => {
    const { funnel, quote } = await makeFunnel(s3, "draft", "won-mgr")
    const db = drizzle(pg)
    await db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel, { quotationId: quote }))
    await expect(db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel)))
      .rejects.toThrow("primary quotation is required")
    await pg`update funnels set primary_quotation_id=null where id=${funnel}`
    await expect(db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel)))
      .rejects.toThrow("Select a primary quotation")
    await db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel, { quotationId: quote }))
    // The quotation must belong to this Funnel and not be deleted.
    const other = await makeFunnel(s3, "draft", "won-mgr")
    await expect(db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel, { quotationId: other.quote })))
      .rejects.toThrow("This quotation does not belong to the Funnel.")
    await pg`update quotations set deleted_at=now() where id=${quote}`
    await expect(db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel, { quotationId: quote })))
      .rejects.toThrow("This quotation does not belong to the Funnel.")
    await pg`update quotations set deleted_at=null where id=${quote}`
    // Funnel products that don't add up name this quotation, not the primary one.
    const product = randomUUID()
    await pg`insert into opportunity_products(id,tenant_id,funnel_id,total_price) values(${product},${tenant},${funnel},90)`
    await expect(db.transaction((tx) => assertBillingScheduleForFunnel(tx as unknown as Tx, funnel, { quotationId: quote })))
      .rejects.toThrow("The Funnel Product List total must equal this quotation’s net amount.")
    await pg`delete from opportunity_products where id=${product}`
    await pg`update funnels set primary_quotation_id=${quote} where id=${funnel}`

    // Through the advance itself: a direct mover takes a Draft-primary Funnel to Closed Won.
    await expect(requestStageAdvance(mgrCtx, { funnelId: funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" } }))
      .rejects.toThrow("primary quotation is required")
    expect(await inTx(mgrCtx, {
      funnelId: funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" }, source: "quote_won", wonQuotationId: quote,
    })).toEqual({ moved: true })
    expect(await stageOf(funnel)).toBe(sWon)
    expect((await pg`select source from funnel_stage_history where funnel_id=${funnel}`)[0].source).toBe("quote_won")
  })

  it("requestStageAdvance ignores Won fields injected at runtime", async () => {
    const injected = (quote: string) => ({ source: "quote_won", wonQuotationId: quote, wonRequest: payload("2026-11-30") })
    // A Draft primary still fails the primary-eligible check for a direct mover.
    const draft = await makeFunnel(s3, "draft", "won-mgr")
    await expect(requestStageAdvance(mgrCtx, {
      funnelId: draft.funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" }, ...injected(draft.quote),
    } as never)).rejects.toThrow("primary quotation is required")
    expect(await stageOf(draft.funnel)).toBe(s3)

    // An approval request created that way carries no Won data.
    const sent = await makeFunnel(s3, "sent")
    const queued = await requestStageAdvance(repCtx, {
      funnelId: sent.funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" }, ...injected(sent.quote),
    } as never)
    expect(queued.moved).toBe(false)
    const [req] = await pg`select won_quotation_id,won_payload from stage_approval_requests where id=${queued.approvalRequestId!}`
    expect(req).toEqual({ won_quotation_id: null, won_payload: null })

    // A direct move records a manual source, not quote_won.
    const direct = await makeFunnel(s3, "sent", "won-mgr")
    expect(await requestStageAdvance(mgrCtx, {
      funnelId: direct.funnel, targetStageId: sWon, projectCodeChoice: { mode: "new" }, ...injected(direct.quote),
    } as never)).toEqual({ moved: true })
    expect((await pg`select source from funnel_stage_history where funnel_id=${direct.funnel}`)[0].source).toBe("manual")
  })

  it("wouldNeedStageApproval makes the same route decision as the advance", async () => {
    const at3 = await makeFunnel(s3, "sent")
    const at4a = await makeFunnel(s4a, "sent")
    const funnelRow = async (id: string) =>
      (await pg`select current_stage_id as "currentStageId", pipeline_id as "pipelineId" from funnels where id=${id}`)[0] as { currentStageId: string; pipelineId: string }
    const f3 = await funnelRow(at3.funnel), f4a = await funnelRow(at4a.funnel)
    await runtime.run(tenant, async (tx: Tx) => {
      expect(await wouldNeedStageApproval(tx, repCtx, f3, sWon)).toBe(true)
      expect(await wouldNeedStageApproval(tx, mgrCtx, f3, sWon)).toBe(false)
      expect(await wouldNeedStageApproval(tx, repCtx, f4a, sWon)).toBe(false)
    })
  })
})
