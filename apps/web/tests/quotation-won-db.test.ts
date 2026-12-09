import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS, ROLE_TEMPLATES } from "@/lib/permissions"
import { toDateString } from "@/lib/dates"

const runtime = vi.hoisted(() => ({ run: vi.fn(), ctx: null as unknown as ServerContext }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({ getEntitledModuleMap: async () => ({ finance: false }), requireEntitledModule: vi.fn() }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) => runtime.run(runtime.ctx.tenantId, (tx: Tx) => work(tx, runtime.ctx)),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/action-result", () => ({
  runAction: async (fn: () => Promise<unknown>) => {
    try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: (e as Error).message } }
  },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { undoQuotationWon, applyQuotationWon, getWonPreflight, markQuotationWon, pendingWonRequestFor, QUOTATION_WON, type MarkWonInput, type StoredFile } from "@/server/services/quotation-won"
import { decideApproval, requestStageAdvance } from "@/server/services/stage"
import { sendQuotation, updateQuotation } from "@/app/(app)/quotations/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("Mark as Won service (JIE-113)", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]
  const tenant = randomUUID(), account = randomUUID(), parent = randomUUID(), pipeline = randomUUID()
  const s0e = randomUUID(), s3 = randomUUID(), s4a = randomUUID(), sWon = randomUUID(), sLost = randomUUID()
  const today = toDateString()
  let seq = 0

  // Salesperson: reports to the manager, no stage-approval right, no Sales Admin powers.
  const repCtx = {
    tenantId: tenant, memberId: "won-rep", userId: "won-rep", isSuperadmin: false,
    can: (key: string) => key !== PERMISSIONS.STAGE_ADVANCE_APPROVE && key !== PERMISSIONS.QUOTATION_MANAGE_ANY,
  } as unknown as ServerContext
  // Top manager: approves stages and has no superior, so moves directly.
  const mgrCtx = {
    tenantId: tenant, memberId: "won-mgr", userId: "won-mgr", isSuperadmin: false, can: () => true,
  } as unknown as ServerContext
  // Sales Admin: manage_any, but no stage-approval right (reports to the manager).
  const saCtx = {
    tenantId: tenant, memberId: "won-sa", userId: "won-sa", isSuperadmin: false,
    can: (key: string) => key !== PERMISSIONS.STAGE_ADVANCE_APPROVE,
  } as unknown as ServerContext

  // Sales Admin exactly as the seeded role template grants it (no stage.advance).
  const salesAdminKeys = new Set(ROLE_TEMPLATES.find((role) => role.name === "Sales Admin")!.permissions as string[])
  const templateSaCtx = {
    tenantId: tenant, memberId: "won-sa", userId: "won-sa", isSuperadmin: false,
    can: (key: string) => salesAdminKeys.has(key),
  } as unknown as ServerContext

  const proof: StoredFile = { fileName: "po.pdf", contentType: "application/pdf", byteSize: 12, storageKey: "won/po.pdf" }

  type FunnelOpts = {
    stage: string
    quoteStatus?: string
    nature?: boolean
    code?: string | null
    milestone?: number | null
    primary?: boolean
    funnelStatus?: string
  }
  async function makeFunnel(o: FunnelOpts) {
    const funnel = randomUUID(), quote = randomUUID()
    const number = `QM-${++seq}`
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,product_type_code,project_natures,project_code,status)
      values(${funnel},${tenant},${parent},${`Deal ${number}`},${account},${pipeline},${o.stage},'won-rep','MYR',
        ${o.nature === false ? null : "L"},${o.nature === false ? null : `["L"]`}::jsonb,${o.code ?? null},${o.funnelStatus ?? "open"})`
    await addQuote(funnel, quote, number, o.quoteStatus ?? "sent")
    if (o.primary !== false) await pg`update funnels set primary_quotation_id=${quote} where id=${funnel}`
    if (o.primary !== false) await pg`update quotations set is_primary=true where id=${quote}`
    const amount = o.milestone === undefined ? 100 : o.milestone
    if (amount !== null) {
      await pg`insert into payment_milestones(tenant_id,funnel_id,quotation_id,title,amount,expected_invoice_month,expected_invoice_year,sort_order)
        values(${tenant},${funnel},${quote},'Full',${amount},'January',2027,0)`
    }
    return { funnel, quote, number }
  }
  async function addQuote(funnel: string, quote: string, number: string, status: string) {
    await pg`insert into quotations(id,tenant_id,funnel_id,quote_number,status,subtotal,tax_total,total,currency,quote_date)
      values(${quote},${tenant},${funnel},${number},${status},100,8,108,'MYR',${today})`
  }
  const input = (quotationId: string, extra: Partial<MarkWonInput> = {}): MarkWonInput => ({
    quotationId, acceptedOn: today, note: "Customer PO", proof, noProofReason: null, source: "manual", ...extra,
  })
  const mark = (ctx: ServerContext, i: MarkWonInput) => runtime.run(tenant, (tx: Tx) => markQuotationWon(tx, ctx, i)) as ReturnType<typeof markQuotationWon>
  const quoteRow = async (id: string) => (await pg`select status::text, is_primary, accepted_at from quotations where id=${id}`)[0]
  const funnelRow = async (id: string) => (await pg`select status::text, current_stage_id, project_code, product_type_code, primary_quotation_id from funnels where id=${id}`)[0]
  const wonAudits = async (quote: string) => pg`select metadata, before, after from audit_log where entity_id=${quote} and action=${QUOTATION_WON}`

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("quotation_won", { max: 4 }); pg = dbHandle.pg
    await pg`insert into organization(id,name,slug) values(${tenant},'Won test',${tenant})`
    await pg`insert into "user"(id,name,email) values('won-rep','Rep','won-rep@example.invalid'),('won-mgr','Manager','won-mgr@example.invalid'),('won-sa','Sales Admin','won-sa@example.invalid')`
    await pg`insert into member(id,organization_id,user_id) values('won-rep',${tenant},'won-rep'),('won-mgr',${tenant},'won-mgr'),('won-sa',${tenant},'won-sa')`
    const mgrRole = randomUUID(), repRole = randomUUID()
    await pg`insert into roles(id,tenant_id,name) values(${mgrRole},${tenant},'Sales Manager'),(${repRole},${tenant},'Salesperson')`
    await pg`insert into permissions(key,description) values(${PERMISSIONS.STAGE_ADVANCE_APPROVE},'Approve stages') on conflict(key) do nothing`
    await pg`insert into role_permissions(tenant_id,role_id,permission_id) select ${tenant},${mgrRole},id from permissions where key=${PERMISSIONS.STAGE_ADVANCE_APPROVE}`
    await pg`insert into member_roles(tenant_id,member_id,role_id) values(${tenant},'won-mgr',${mgrRole}),(${tenant},'won-rep',${repRole}),(${tenant},'won-sa',${repRole})`
    await pg`insert into membership_profiles(tenant_id,member_id,manager_member_id,role_id,status) values
      (${tenant},'won-rep','won-mgr',${repRole},'active'),(${tenant},'won-mgr',null,${mgrRole},'active'),(${tenant},'won-sa','won-mgr',${repRole},'active')`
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
      (${sWon},${tenant},${pipeline},'Closed Won','won','WON',5,'[]'::jsonb),
      (${sLost},${tenant},${pipeline},'Closed Lost','lost','LOST',6,'[]'::jsonb)`
    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )
  }, 60000)
  afterAll(() => dbHandle?.cleanup())

  it("salesperson at 4a: quotation Won + Primary, Funnel Closed Won, one audit row", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const result = await mark(repCtx, input(quote))
    expect(result).toMatchObject({ funnelId: funnel, outcome: "moved" })
    expect(await quoteRow(quote)).toMatchObject({ status: "won", is_primary: true })
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon, primary_quotation_id: quote })
    const history = await pg`select source::text from funnel_stage_history where funnel_id=${funnel}`
    expect(history.map((h) => h.source)).toEqual(["quote_won"])
    const audits = await wonAudits(quote)
    expect(audits).toHaveLength(1)
    const [attachment] = await pg`select id from attachments where attachable_type='quotation' and attachable_id=${quote}`
    expect(audits[0].metadata).toMatchObject({ stageOutcome: "moved", previousStatus: "sent", attachmentId: attachment.id, noProofReason: null })
    // The Funnel already held its code: no project-code audit for an unchanged code (ruling R4).
    expect(await pg`select id from audit_log where entity_id=${funnel} and action='funnel.project_code_changed'`).toHaveLength(0)
  })

  it("salesperson below 4a: creates a Won request and leaves the quotation unchanged", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3 })
    const result = await mark(repCtx, input(quote, { projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    expect(result.approvalRequestId).toBeTruthy()
    expect(await quoteRow(quote)).toMatchObject({ status: "sent", accepted_at: null })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s3 })
    const [attachment] = await pg`select id from attachments where attachable_type='quotation' and attachable_id=${quote}`
    expect(attachment).toBeTruthy()
    const [req] = await pg`select won_quotation_id, won_payload, target_stage_id from stage_approval_requests where id=${result.approvalRequestId!}`
    expect(req).toMatchObject({ won_quotation_id: quote, target_stage_id: sWon })
    expect(req.won_payload).toMatchObject({ acceptedOn: today, attachmentId: attachment.id, previousStatus: "sent", note: "Customer PO" })
    expect(await wonAudits(quote)).toHaveLength(0)
  })

  it("fills Project Nature and generates the Project Code inline", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3, nature: false })
    const before = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, mgrCtx, { quotationId: quote, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(before.ask).toEqual({ nature: true, projectCode: true })
    expect(before.outcome).toBe("move")
    const result = await mark(mgrCtx, input(quote, { projectNatureCode: "L", projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("moved")
    const row = await funnelRow(funnel)
    expect(row.product_type_code).toBe("L")
    expect(row.project_code).toBeTruthy()
    expect(row).toMatchObject({ status: "won", current_stage_id: sWon })
    expect(await pg`select id from audit_log where entity_id=${funnel} and action='funnel.project_code_changed'`).toHaveLength(1)
  })

  it("refuses a mismatched billing schedule", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}`, milestone: 90 })
    await expect(mark(repCtx, input(quote))).rejects.toThrow("billing schedule total doesn’t match")
    expect((await quoteRow(quote)).status).toBe("sent")
    expect((await funnelRow(funnel)).current_stage_id).toBe(s4a)
    expect(await pg`select id from attachments where attachable_id=${quote}`).toHaveLength(0)
  })

  it("seeds a 100% milestone when none exist", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}`, milestone: null })
    expect((await mark(repCtx, input(quote))).outcome).toBe("moved")
    const rows = await pg`select amount::text, quotation_id from payment_milestones where funnel_id=${funnel} and deleted_at is null`
    expect(rows).toEqual([{ amount: "100.00", quotation_id: quote }])
  })

  it("already Closed Won funnel: only the quotation changes", async () => {
    const { funnel, quote } = await makeFunnel({ stage: sWon, funnelStatus: "won", code: `ACME-${randomUUID().slice(0, 6)}` })
    const result = await mark(repCtx, input(quote))
    expect(result.outcome).toBe("already_won")
    expect((await quoteRow(quote)).status).toBe("won")
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
    expect(await pg`select id from funnel_stage_history where funnel_id=${funnel}`).toHaveLength(0)
    expect((await wonAudits(quote))[0].metadata).toMatchObject({ stageOutcome: "already_won" })
  })

  it("Sales Admin marks a Draft below 4a Won without stage approval rights: request defers milestone seeding until approval (Option A+)", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3, quoteStatus: "draft", primary: false, milestone: null })
    const result = await mark(saCtx, input(quote, {
      proof: null, noProofReason: "Backfill batch: old deals", projectCodeChoice: { mode: "new" },
    }))
    expect(result.outcome).toBe("approval_requested")
    expect((await quoteRow(quote)).status).toBe("draft")
    expect((await funnelRow(funnel)).current_stage_id).toBe(s3)
    // Decision 2 Option A+: pending approval creates 0 orphan milestones until manager approves.
    const rowsBeforeApproval = await pg`select amount::text, quotation_id from payment_milestones where funnel_id=${funnel} and deleted_at is null`
    expect(rowsBeforeApproval).toEqual([])
    const [req] = await pg`select won_payload from stage_approval_requests where id=${result.approvalRequestId!}`
    expect(req.won_payload).toMatchObject({ previousStatus: "draft", noProofReason: "Backfill batch: old deals", attachmentId: null })
    await decide(mgrCtx, result.approvalRequestId!, "approved")
    const rowsAfterApproval = await pg`select amount::text, quotation_id from payment_milestones where funnel_id=${funnel} and deleted_at is null`
    expect(rowsAfterApproval).toEqual([{ amount: "100.00", quotation_id: quote }])
  })

  it("a backfill or an already Closed Won Funnel seeds no milestone (R17)", async () => {
    // Backfill: old Closed Won deals that Finance may have invoiced outside the CRM.
    const a = await makeFunnel({ stage: sWon, funnelStatus: "won", code: `ACME-${randomUUID().slice(0, 6)}`, milestone: null })
    const backfilled = await mark(saCtx, input(a.quote, { proof: null, noProofReason: "Backfill", source: "backfill", batchId: randomUUID() }))
    expect(backfilled.outcome).toBe("already_won")
    expect((await quoteRow(a.quote)).status).toBe("won")
    expect(await pg`select id from payment_milestones where funnel_id=${a.funnel}`).toHaveLength(0)
    expect((await wonAudits(a.quote))[0].metadata).toMatchObject({ seededMilestone: false, source: "backfill" })
    // A manual Mark as Won on a Funnel that is already Closed Won.
    const b = await makeFunnel({ stage: sWon, funnelStatus: "won", code: `ACME-${randomUUID().slice(0, 6)}`, milestone: null })
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: b.quote, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.checks.map((c) => c.code)).not.toContain("seed_milestone")
    expect((await mark(repCtx, input(b.quote))).outcome).toBe("already_won")
    expect(await pg`select id from payment_milestones where funnel_id=${b.funnel}`).toHaveLength(0)
  })

  it("Sales Admin with the seeded template marks a Sent quotation Won on a 4a Funnel (R16)", async () => {
    expect(salesAdminKeys.has(PERMISSIONS.STAGE_ADVANCE)).toBe(false)
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, templateSaCtx, { quotationId: quote, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.checks.filter((c) => c.level === "blocker")).toEqual([])
    const result = await mark(templateSaCtx, input(quote))
    expect(result.outcome).toBe("moved")
    expect(await quoteRow(quote)).toMatchObject({ status: "won", is_primary: true })
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
  })

  it("Sales Admin with the seeded template below 4a sends a Won request (R16)", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3 })
    const result = await mark(templateSaCtx, input(quote, { projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    expect((await funnelRow(funnel)).current_stage_id).toBe(s3)
  })

  it("Sales Admin with the seeded template can Undo Won (R16)", async () => {
    expect(salesAdminKeys.has(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO)).toBe(true)
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(templateSaCtx, input(quote))
    const result = await runtime.run(tenant, (tx: Tx) => undoQuotationWon(tx, templateSaCtx, { quotationId: quote, reason: "Wrong quotation" })) as Awaited<ReturnType<typeof undoQuotationWon>>
    expect(result).toMatchObject({ status: "sent", funnelReopened: true })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s4a })
  })

  it("0124 grants Undo Won to system Sales Admin roles only", async () => {
    const system = randomUUID(), custom = randomUUID()
    await pg`insert into roles(id,tenant_id,name,is_system) values(${system},${tenant},' Sales admin ',true),(${custom},${tenant},'Sales Admin (custom)',false)`
    const sqlText = readFileSync(resolve(process.cwd(), "db/migrations/0124_sales_admin_won_undo.sql"), "utf8")
    for (const stmt of sqlText.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
      await pg.unsafe(stmt)
      await pg.unsafe(stmt) // idempotent
    }
    const granted = await pg`select rp.role_id from role_permissions rp join permissions p on p.id=rp.permission_id
      where p.key=${PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO} and rp.role_id in (${system},${custom})`
    expect(granted.map((r) => r.role_id)).toEqual([system])
  })

  it("second concurrent Mark as Won on the same Funnel gets the friendly blocker", async () => {
    const { funnel, quote, number } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const second = randomUUID()
    await addQuote(funnel, second, `QM-${++seq}`, "sent")
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let firstDone = false
    const first = runtime.run(tenant, async (tx: Tx) => {
      const out = await markQuotationWon(tx, mgrCtx, input(quote))
      await gate
      return out
    }).then((out: unknown) => { firstDone = true; return out })
    // Let the first transaction take the Funnel lock and write.
    await new Promise((r) => setTimeout(r, 300))
    const secondRun = mark(mgrCtx, input(second, { realisationKind: "full" }))
    const secondSettled = secondRun.then(() => "resolved", (e: Error) => e.message)
    await new Promise((r) => setTimeout(r, 300))
    expect(firstDone).toBe(false)
    release()
    await expect(first).resolves.toMatchObject({ outcome: "moved" })
    const message = await secondSettled
    expect(message).toContain(number)
    expect((await quoteRow(second)).status).toBe("sent")
  })

  it("blocks a second explicit full realisation via applyQuotationWon while allowing multi-realised partial", async () => {
    const { funnel, number } = await makeFunnel({ stage: sWon, funnelStatus: "won", quoteStatus: "won" })
    const second = randomUUID()
    await addQuote(funnel, second, `QM-${++seq}`, "sent")
    const after = await runtime.run(tenant, async (tx: Tx) => {
      await expect(applyQuotationWon(tx, mgrCtx, second, {
        acceptedOn: today, note: "", attachmentId: null, noProofReason: "x", lapsed: false, validUntil: null, previousStatus: "sent", realisationKind: "full",
      }, { source: "manual", stageOutcome: "already_won" })).rejects.toThrow(number)
      return (await tx.execute<{ status: string }>(sql`select status::text from quotations where id=${second}`))[0].status
    })
    expect(after).toBe("sent")

    // Multi-Realised with partial succeeds cleanly.
    const partialRes = await mark(mgrCtx, input(second, { realisationKind: "partial" }))
    expect(partialRes.outcome).toBe("already_won")
    expect((await quoteRow(second)).status).toBe("won")
  })

  it("a Won request replaces a pending request to another stage", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3 })
    const [old] = await pg`insert into stage_approval_requests(tenant_id,funnel_id,requester_member_id,from_stage_id,target_stage_id,reason,status,approver_member_id)
      values(${tenant},${funnel},'won-rep',${s3},${s4a},'Commit','pending','won-mgr') returning id`
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: quote, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.checks.find((c) => c.code === "replace_pending")?.message).toContain("4A Commit")
    const result = await mark(repCtx, input(quote, { projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    expect((await pg`select status::text from stage_approval_requests where id=${old.id}`)[0].status).toBe("cancelled")
    expect((await pg`select status::text from stage_approval_requests where id=${result.approvalRequestId!}`)[0].status).toBe("pending")
  })

  it("Won request on a sent, non-Primary quotation makes it Primary and takes over the milestones (R8)", async () => {
    const { funnel, quote: qy } = await makeFunnel({ stage: s3 })
    const qx = randomUUID(), xNumber = `QM-${++seq}`
    await addQuote(funnel, qx, xNumber, "sent")
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: qx, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.outcome).toBe("approval")
    expect(pre.checks.find((c) => c.code === "becomes_primary")?.message).toBe(`${xNumber} becomes the Primary quotation now.`)
    expect(pre.checks.some((c) => c.level === "blocker")).toBe(false)
    const result = await mark(repCtx, input(qx, { projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    expect(await quoteRow(qx)).toMatchObject({ status: "sent", is_primary: true })
    expect((await quoteRow(qy)).is_primary).toBe(false)
    expect((await funnelRow(funnel)).primary_quotation_id).toBe(qx)
    const rows = await pg`select quotation_id from payment_milestones where funnel_id=${funnel} and deleted_at is null`
    expect(rows.map((r) => r.quotation_id)).toEqual([qx])
  })

  it("Won request on a Draft, non-Primary quotation names the quotation the milestones follow (R8)", async () => {
    const { funnel, number: yNumber } = await makeFunnel({ stage: s3 })
    const qx = randomUUID()
    await addQuote(funnel, qx, `QM-${++seq}`, "draft")
    await expect(mark(saCtx, input(qx, { proof: null, noProofReason: "Backfill", projectCodeChoice: { mode: "new" } })))
      .rejects.toThrow(`Payment milestones are planned against ${yNumber}. Adjust the milestones first.`)
    expect((await quoteRow(qx)).is_primary).toBe(false)
  })

  it("a Won quotation on a 4a Funnel: Mark as Won again closes the Funnel only (R9)", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}`, quoteStatus: "won" })
    await pg`update quotations set accepted_at='2026-11-02T00:00:00+08:00' where id=${quote}`
    const before = await quoteRow(quote)
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: quote, acceptedOn: "", hasProof: false, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.checks.map((c) => c.code)).toContain("funnel_only")
    expect(pre.checks.some((c) => c.level === "blocker")).toBe(false)
    const result = await mark(repCtx, input(quote, { acceptedOn: "", proof }))
    expect(result.outcome).toBe("moved")
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
    expect(await quoteRow(quote)).toEqual(before)
    expect(await pg`select id from attachments where attachable_id=${quote}`).toHaveLength(0)
    const [audit] = await wonAudits(quote)
    expect(audit.metadata).toMatchObject({ funnelOnly: true, stageOutcome: "moved", previousStatus: "won", attachmentId: null })
    expect(audit.after).toMatchObject({ acceptedOn: "2026-11-02" })
  })

  it("salesperson without proof is refused", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await expect(mark(repCtx, input(quote, { proof: null, noProofReason: "Lost the PO" }))).rejects.toThrow("Proof of Purchase")
    expect((await quoteRow(quote)).status).toBe("sent")
  })

  it("Sales Admin without proof records noProofReason in the audit", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const result = await mark(saCtx, input(quote, { proof: null, noProofReason: "Verbal acceptance by phone" }))
    expect(result.outcome).toBe("moved")
    const [audit] = await wonAudits(quote)
    expect(audit.metadata).toMatchObject({ noProofReason: "Verbal acceptance by phone", attachmentId: null, stageOutcome: "moved" })
  })

  it("needs stage.advance to move or request the Funnel", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const noAdvance = { ...repCtx, can: (key: string) => repCtx.can(key) && key !== PERMISSIONS.STAGE_ADVANCE } as ServerContext
    await expect(mark(noAdvance, input(quote))).rejects.toThrow("FORBIDDEN: missing stage.advance")
  })

  it("getWonPreflight reports the checks and writes nothing", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s3 })
    const other = randomUUID()
    await addQuote(funnel, other, "QM-OTHER", "won")
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: quote, acceptedOn: today, hasProof: false, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.outcome).toBe("approval")
    expect(pre.otherWon).toEqual({ id: other, quoteNumber: "QM-OTHER" })
    expect(pre.checks.map((c) => c.code)).toEqual(expect.arrayContaining(["no_proof", "existing_realised", "needs_approval", "project_code"]))
    expect(pre.funnel).toMatchObject({ id: funnel, stageName: "3B Propose", status: "open" })
    expect((await quoteRow(quote)).status).toBe("sent")
    expect(await pg`select id from stage_approval_requests where funnel_id=${funnel}`).toHaveLength(0)
  })
  it("getWonPreflight takes no row lock on the Funnel or the quotation", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await runtime.run(tenant, async (tx: Tx) => {
      await getWonPreflight(tx, repCtx, { quotationId: quote, acceptedOn: today, hasProof: true, noProofReason: null })
      // Another connection can still lock both rows while the preflight transaction is open.
      await pg.begin(async (other) => {
        await other`select id from funnels where id=${funnel} for update nowait`
        await other`select id from quotations where id=${quote} for update nowait`
      })
    })
  })

  it("getWonPreflight blocks up front when the actor can't move stages or the pipeline has no Closed Won stage", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    const noAdvance = { ...repCtx, can: (key: string) => repCtx.can(key) && key !== PERMISSIONS.STAGE_ADVANCE } as ServerContext
    const preflight = (ctx: ServerContext, quotationId: string) => runtime.run(tenant, (tx: Tx) =>
      getWonPreflight(tx, ctx, { quotationId, acceptedOn: today, hasProof: true, noProofReason: null })) as ReturnType<typeof getWonPreflight>
    expect((await preflight(noAdvance, quote)).checks).toContainEqual(expect.objectContaining({ code: "stage_permission", level: "blocker" }))

    const bare = randomUUID(), bareStage = randomUUID()
    await pg`insert into pipelines(id,tenant_id,name) values(${bare},${tenant},'No Won')`
    await pg`insert into pipeline_stages(id,tenant_id,pipeline_id,name,code,kind,sort_order,required_fields) values(${bareStage},${tenant},${bare},'4A Commit','4a','OPEN',4,'[]'::jsonb)`
    const made = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await pg`update funnels set pipeline_id=${bare}, current_stage_id=${bareStage} where id=${made.funnel}`
    const pre = await preflight(repCtx, made.quote)
    expect(pre.checks).toContainEqual(expect.objectContaining({ code: "no_won_stage", level: "blocker" }))
    await expect(mark(repCtx, input(made.quote))).rejects.toThrow("no Closed Won stage")
  })

  // ── Won requests: approve / reject / cancel (Task 5) ──────────────────────
  const decide = (ctx: ServerContext, requestId: string, decision: "approved" | "rejected" | "cancelled", note?: string) =>
    decideApproval(ctx, { requestId, decision, note })
  async function wonRequest(opts: Partial<FunnelOpts> = {}) {
    const made = await makeFunnel({ stage: s3, ...opts })
    const result = await mark(repCtx, input(made.quote, { projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    return { ...made, requestId: result.approvalRequestId! }
  }
  const requestRow = async (id: string) => (await pg`select status::text, decision_note from stage_approval_requests where id=${id}`)[0]

  it("manager approves a Won request: quotation Won and Funnel Closed Won together", async () => {
    const { funnel, quote, requestId } = await wonRequest()
    const outcome = await decide(mgrCtx, requestId, "approved")
    expect(outcome.status).toBe("approved")
    expect(await quoteRow(quote)).toMatchObject({ status: "won", is_primary: true })
    expect((await quoteRow(quote)).accepted_at).toBeTruthy()
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon, primary_quotation_id: quote })
    expect((await requestRow(requestId)).status).toBe("approved")
    const history = await pg`select source::text, approval_request_id from funnel_stage_history where funnel_id=${funnel}`
    expect(history).toEqual([{ source: "quote_won", approval_request_id: requestId }])
    const audits = await wonAudits(quote)
    expect(audits).toHaveLength(1)
    const [attachment] = await pg`select id from attachments where attachable_type='quotation' and attachable_id=${quote}`
    expect(audits[0].metadata).toMatchObject({ source: "approval", stageOutcome: "moved", previousStatus: "sent", attachmentId: attachment.id })
  })

  it("manager approves a Won request on an already Won quotation: only the Funnel moves (R9)", async () => {
    const { funnel, quote, requestId } = await wonRequest({ quoteStatus: "won" })
    expect((await decide(mgrCtx, requestId, "approved")).status).toBe("approved")
    expect((await quoteRow(quote)).status).toBe("won")
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
    expect((await wonAudits(quote))[0].metadata).toMatchObject({ funnelOnly: true, stageOutcome: "moved", source: "approval" })
  })

  it("manager rejects: nothing changes, proof file stays on the quotation", async () => {
    const { funnel, quote, requestId } = await wonRequest()
    const outcome = await decide(mgrCtx, requestId, "rejected", "Wrong PO")
    expect(outcome.status).toBe("rejected")
    expect(await quoteRow(quote)).toMatchObject({ status: "sent", accepted_at: null })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s3 })
    expect(await pg`select id from attachments where attachable_type='quotation' and attachable_id=${quote}`).toHaveLength(1)
    expect(await wonAudits(quote)).toHaveLength(0)
    expect(await pendingWonRequestForRun(quote)).toBeNull()
  })

  it("requester cancels: nothing changes", async () => {
    const { funnel, quote, requestId } = await wonRequest()
    expect((await decide(repCtx, requestId, "cancelled")).status).toBe("cancelled")
    expect((await requestRow(requestId)).status).toBe("cancelled")
    expect(await quoteRow(quote)).toMatchObject({ status: "sent", accepted_at: null })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s3 })
    expect(await wonAudits(quote)).toHaveLength(0)
  })

  it("approving a stale Won request closes it as obsolete and leaves the quotation", async () => {
    // Review Focus 1: the Funnel was moved to Lost after the request.
    const { funnel, quote, requestId } = await wonRequest()
    await pg`update funnels set current_stage_id=${sLost}, status='lost' where id=${funnel}`
    const outcome = await decide(mgrCtx, requestId, "approved")
    expect(outcome.status).toBe("obsolete")
    expect((await requestRow(requestId)).status).toBe("rejected")
    expect(await quoteRow(quote)).toMatchObject({ status: "sent", accepted_at: null })
    expect(await funnelRow(funnel)).toMatchObject({ status: "lost", current_stage_id: sLost })
    expect(await wonAudits(quote)).toHaveLength(0)
  })

  it("approving a Won request whose quotation changed closes it as obsolete", async () => {
    const note = "The quotation changed after the request; request closed."
    // Rejected by the customer after the request.
    const a = await wonRequest()
    await pg`update quotations set status='rejected' where id=${a.quote}`
    expect(await decide(mgrCtx, a.requestId, "approved")).toEqual({ status: "obsolete", message: note })
    expect(await requestRow(a.requestId)).toEqual({ status: "rejected", decision_note: note })
    expect(await funnelRow(a.funnel)).toMatchObject({ status: "open", current_stage_id: s3 })
    // Voided (deleted) after the request.
    const b = await wonRequest()
    await pg`update quotations set status='void', deleted_at=now() where id=${b.quote}`
    expect((await decide(mgrCtx, b.requestId, "approved")).status).toBe("obsolete")
    // Another quotation on the Funnel became Won after the request.
    const c = await wonRequest()
    await addQuote(c.funnel, randomUUID(), `QM-${++seq}`, "won")
    expect((await decide(mgrCtx, c.requestId, "approved")).status).toBe("obsolete")
    expect((await quoteRow(c.quote)).status).toBe("sent")
    expect((await funnelRow(c.funnel)).status).toBe("open")
  })

  it("approving a plain Closed Won request while the Primary quotation isn't Won closes it as obsolete (R18)", async () => {
    const { funnel, quote, number } = await makeFunnel({ stage: s3 })
    const [req] = await pg`insert into stage_approval_requests(tenant_id,funnel_id,requester_member_id,from_stage_id,target_stage_id,reason,status,approver_member_id)
      values(${tenant},${funnel},'won-rep',${s3},${sWon},'Closing','pending','won-mgr') returning id`
    const note = `Use Mark as Won on ${number} to close this Funnel.`
    expect(await decide(mgrCtx, req.id, "approved")).toEqual({ status: "obsolete", message: note })
    expect(await requestRow(req.id)).toEqual({ status: "rejected", decision_note: note })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s3 })
    expect((await quoteRow(quote)).status).toBe("sent")
  })

  it("a quotation with a pending Won request can't be edited or re-sent", async () => {
    const { quote, requestId } = await wonRequest()
    expect(await pendingWonRequestForRun(quote)).toEqual({ id: requestId })
    runtime.ctx = saCtx
    const edited = await updateQuotation(quote, {} as Parameters<typeof updateQuotation>[1])
    expect(edited.ok).toBe(false)
    expect(!edited.ok && edited.error).toContain("waiting for approval")
    const sent = await sendQuotation(quote)
    expect(!sent.ok && sent.error).toContain("waiting for approval")
    // Once the request is cancelled the lock lifts.
    await decide(repCtx, requestId, "cancelled")
    expect(await pendingWonRequestForRun(quote)).toBeNull()
  })

  it("records a seeded milestone on the Won request's approval audit", async () => {
    const { requestId } = await wonRequest({ milestone: null })
    const [audit] = await pg`select metadata from audit_log where entity_id=${requestId} and action='approval.requested'`
    expect(audit.metadata).toMatchObject({ seededMilestone: true })
  })

  it("preflight names the other quotation whose pending Won request will be replaced", async () => {
    const { funnel, number } = await wonRequest()
    const other = randomUUID()
    await addQuote(funnel, other, `QM-${++seq}`, "sent")
    const pre = await runtime.run(tenant, (tx: Tx) => getWonPreflight(tx, repCtx, { quotationId: other, acceptedOn: today, hasProof: true, noProofReason: null })) as Awaited<ReturnType<typeof getWonPreflight>>
    expect(pre.checks.find((c) => c.code === "replace_pending")?.message).toBe(`The pending Won request for ${number} will be replaced.`)
  })

  const undo = (ctx: ServerContext, quotationId: string, reason = "Customer withdrew") =>
    runtime.run(tenant, (tx: Tx) => undoQuotationWon(tx, ctx, { quotationId, reason })) as ReturnType<typeof undoQuotationWon>

  it("restores the previous status and reopens the Funnel at 4a when this Won moved it", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(repCtx, input(quote))
    const result = await undo(saCtx, quote)
    expect(result).toMatchObject({ funnelId: funnel, status: "sent", funnelReopened: true })
    expect(await quoteRow(quote)).toMatchObject({ status: "sent", is_primary: true, accepted_at: null })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s4a })
    const history = await pg`select reason, source::text from funnel_stage_history where funnel_id=${funnel} order by changed_at desc`
    expect(history.some((h) => h.reason === "Customer withdrew" && h.source === "manual")).toBe(true)
    const [audit] = await pg`select metadata from audit_log where entity_id=${quote} and action='quotation.won_undone'`
    expect(audit.metadata).toMatchObject({ reason: "Customer withdrew", funnelReopened: true })
  })

  it("leaves a legacy Closed Won funnel closed", async () => {
    const { funnel, quote } = await makeFunnel({ stage: sWon, funnelStatus: "won", code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(repCtx, input(quote))
    expect((await wonAudits(quote))[0].metadata).toMatchObject({ stageOutcome: "already_won" })
    const result = await undo(saCtx, quote)
    expect(result).toMatchObject({ status: "sent", funnelReopened: false })
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
  })

  it("clears Primary when the restored status is Draft or Expired", async () => {
    for (const status of ["draft", "expired"]) {
      const { funnel, quote } = await makeFunnel({ stage: sWon, funnelStatus: "won", quoteStatus: status, code: `ACME-${randomUUID().slice(0, 6)}`, primary: false })
      await mark(saCtx, input(quote, { noProofReason: "Verbal", proof: null }))
      expect((await quoteRow(quote)).is_primary).toBe(true)
      expect((await undo(saCtx, quote)).status).toBe(status)
      expect(await quoteRow(quote)).toMatchObject({ status, is_primary: false })
      expect((await funnelRow(funnel)).status).toBe("won")
    }
  })

  it("re-mark then undo restores the real previous status and reopens the Funnel", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}`, quoteStatus: "won" })
    await mark(repCtx, input(quote, { acceptedOn: "", proof }))
    // Seed an earlier non-funnel-only Won audit that recorded "sent" as the previous status.
    await pg`insert into audit_log(tenant_id,action,entity_type,entity_id,metadata,created_at) values(${tenant},'quotation.won','quotation',${quote},${JSON.stringify({ previousStatus: "sent", stageOutcome: "already_won", funnelOnly: false })}::jsonb, now() - interval '1 day')`
    const result = await undo(saCtx, quote)
    expect(result).toMatchObject({ status: "sent", funnelReopened: true })
    expect(await funnelRow(funnel)).toMatchObject({ status: "open", current_stage_id: s4a })
  })

  it("is blocked when a Project is linked", async () => {
    const { funnel, quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(repCtx, input(quote))
    const project = randomUUID()
    await pg`insert into projects(id,tenant_id,project_code,name,account_id,funnel_id) values(${project},${tenant},${`P-${project.slice(0, 8)}`},'Proj',${account},${funnel})`
    await expect(undo(saCtx, quote)).rejects.toThrow("Archive or unlink the Project first")
    await pg`update projects set deleted_at=now() where id=${project}`
    await pg`insert into projects(id,tenant_id,project_code,name,account_id,quotation_id) values(${randomUUID()},${tenant},${`P-${randomUUID().slice(0, 8)}`},'Proj2',${account},${quote})`
    await expect(undo(saCtx, quote)).rejects.toThrow("Archive or unlink the Project first")
    expect((await quoteRow(quote)).status).toBe("won")
  })

  it("is blocked when a milestone is invoiced", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(repCtx, input(quote))
    await pg`update payment_milestones set status='invoiced' where quotation_id=${quote}`
    await expect(undo(saCtx, quote)).rejects.toThrow("has been invoiced")
    expect((await quoteRow(quote)).status).toBe("won")
  })

  it("refuses to reopen when the pipeline has no 4a stage", async () => {
    const pl = randomUUID(), a = randomUUID(), w = randomUUID(), funnel = randomUUID(), quote = randomUUID()
    await pg`insert into pipelines(id,tenant_id,name) values(${pl},${tenant},'No4a')`
    await pg`insert into pipeline_stages(id,tenant_id,pipeline_id,name,code,kind,sort_order,required_fields) values
      (${a},${tenant},${pl},'Open','3b','OPEN',0,'[]'::jsonb),(${w},${tenant},${pl},'Closed Won','won','WON',1,'[]'::jsonb)`
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,project_code,status)
      values(${funnel},${tenant},${parent},'No 4a',${account},${pl},${w},'won-rep','MYR','X-1','won')`
    await addQuote(funnel, quote, `QM-${++seq}`, "won")
    await pg`insert into audit_log(tenant_id,action,entity_type,entity_id,metadata) values(${tenant},'quotation.won','quotation',${quote},${JSON.stringify({ previousStatus: "sent", stageOutcome: "moved" })}::jsonb)`
    await expect(undo(saCtx, quote)).rejects.toThrow("This pipeline has no 4a stage to reopen the Funnel at.")
    expect((await quoteRow(quote)).status).toBe("won")
  })

  const pendingWonRequestForRun = (quote: string) =>
    runtime.run(tenant, (tx: Tx) => pendingWonRequestFor(tx, tenant, quote)) as ReturnType<typeof pendingWonRequestFor>

  it("routes Sales Admin with null manager_member_id below 4a to the Funnel owner's manager", async () => {
    const saTop = {
      tenantId: tenant, memberId: "won-sa-top", userId: "won-sa-top", isSuperadmin: false,
      can: (key: string) => key !== PERMISSIONS.STAGE_ADVANCE_APPROVE,
    } as unknown as ServerContext
    await pg`insert into "user"(id,name,email) values('won-sa-top','Top SA','top-sa@example.invalid') on conflict do nothing`
    await pg`insert into member(id,organization_id,user_id) values('won-sa-top',${tenant},'won-sa-top') on conflict do nothing`
    await pg`insert into membership_profiles(tenant_id,member_id,manager_member_id,status) values(${tenant},'won-sa-top',null,'active') on conflict do nothing`
    const { funnel, quote } = await makeFunnel({ stage: s3 })
    const result = await mark(saTop, input(quote, { proof: null, noProofReason: "Top SA Won", projectCodeChoice: { mode: "new" } }))
    expect(result.outcome).toBe("approval_requested")
    const [req] = await pg`select approver_member_id from stage_approval_requests where id=${result.approvalRequestId!}`
    expect(req.approver_member_id).toBe("won-mgr")
    expect(await decide(mgrCtx, result.approvalRequestId!, "approved")).toMatchObject({ status: "approved" })
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
  })

  it("blocks Mark as Won and Primary updateQuotation when currency mismatches the Funnel", async () => {
    const { quote } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await pg`update quotations set currency='USD' where id=${quote}`
    await expect(mark(repCtx, input(quote))).rejects.toThrow("currency (USD) must match the Funnel currency (MYR)")
    await pg`update quotations set currency='MYR', status='draft' where id=${quote}`
    await pg`update tenant_settings set currencies='["MYR","USD"]'::jsonb where organization_id=${tenant}`
    runtime.ctx = saCtx
    const edited = await updateQuotation(quote, { currency: "USD", taxSettingId: null, validUntil: null, notes: null, headerDiscount: "0", lines: [] } as Parameters<typeof updateQuotation>[1])
    expect(edited.ok).toBe(false)
    expect(!edited.ok && edited.error).toContain("Primary quotation currency (USD) must match the Funnel currency (MYR)")
  })

  it("blocks direct Closed Won -> 4a reopen while a won quotation exists", async () => {
    const { funnel, quote, number } = await makeFunnel({ stage: s4a, code: `ACME-${randomUUID().slice(0, 6)}` })
    await mark(repCtx, input(quote))
    await expect(requestStageAdvance(mgrCtx, { funnelId: funnel, targetStageId: s4a, reason: "Bypass Undo Won" }))
      .rejects.toThrow(`Use Undo Won on ${number} to reopen this Closed Won Funnel.`)
    expect(await funnelRow(funnel)).toMatchObject({ status: "won", current_stage_id: sWon })
  })

  it("does not promote plain Reseller or channel Bill-To Reseller accounts on Closed Won", async () => {
    const plainReseller = randomUUID()
    const resellerProspect = randomUUID()
    const endProspect = randomUUID()
    await pg`insert into accounts(id,tenant_id,name,code,account_type,is_customer,owner_member_id) values
      (${plainReseller},${tenant},'Plain Reseller',${`PR-${plainReseller.slice(0, 4)}`},'reseller',null,'won-rep'),
      (${resellerProspect},${tenant},'Reseller Prospect',${`RP-${resellerProspect.slice(0, 4)}`},'reseller',false,'won-rep'),
      (${endProspect},${tenant},'End User Prospect',${`EU-${endProspect.slice(0, 4)}`},'client',false,'won-rep')`

    const funnel1 = randomUUID(), quote1 = randomUUID()
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,product_type_code,project_natures,project_code,status)
      values(${funnel1},${tenant},${parent},'Channel 1',${plainReseller},${pipeline},${s4a},'won-rep','MYR','L','["L"]'::jsonb,${`C1-${randomUUID().slice(0, 6)}`},'open')`
    await addQuote(funnel1, quote1, `QM-${++seq}`, "sent")
    await pg`update funnels set primary_quotation_id=${quote1} where id=${funnel1}`
    await pg`update quotations set is_primary=true, bill_to_account_id=${resellerProspect} where id=${quote1}`
    await pg`insert into payment_milestones(tenant_id,funnel_id,quotation_id,title,amount,expected_invoice_month,expected_invoice_year,sort_order) values(${tenant},${funnel1},${quote1},'Full',100,'January',2027,0)`
    await mark(repCtx, input(quote1))

    const funnel2 = randomUUID(), quote2 = randomUUID()
    await pg`insert into funnels(id,tenant_id,opportunity_id,name,account_id,pipeline_id,current_stage_id,owner_member_id,currency,product_type_code,project_natures,project_code,status)
      values(${funnel2},${tenant},${parent},'Direct 2',${endProspect},${pipeline},${s4a},'won-rep','MYR','L','["L"]'::jsonb,${`C2-${randomUUID().slice(0, 6)}`},'open')`
    await addQuote(funnel2, quote2, `QM-${++seq}`, "sent")
    await pg`update funnels set primary_quotation_id=${quote2} where id=${funnel2}`
    await pg`update quotations set is_primary=true where id=${quote2}`
    await pg`insert into payment_milestones(tenant_id,funnel_id,quotation_id,title,amount,expected_invoice_month,expected_invoice_year,sort_order) values(${tenant},${funnel2},${quote2},'Full',100,'January',2027,0)`
    await mark(repCtx, input(quote2))

    const rows = await pg`select id, is_customer from accounts where id in (${plainReseller},${resellerProspect},${endProspect})`
    const byId = new Map(rows.map((r) => [r.id, r.is_customer]))
    expect(byId.get(plainReseller)).toBeNull()
    expect(byId.get(resellerProspect)).toBe(false)
    expect(byId.get(endProspect)).toBe(true)
  })
})
