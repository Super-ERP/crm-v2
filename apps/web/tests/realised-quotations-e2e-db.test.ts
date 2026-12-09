import { randomUUID } from "node:crypto"
import { drizzle } from "drizzle-orm/postgres-js"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS, ROLE_TEMPLATES } from "@/lib/permissions"
import { toDateString } from "@/lib/dates"

const runtime = vi.hoisted(() => ({ run: vi.fn(), ctx: null as unknown as ServerContext }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false, projects: false, advancedRoles: true }),
  requireEntitledModule: vi.fn(async () => true),
}))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) =>
    runtime.run(runtime.ctx.tenantId, (tx: Tx) => work(tx, runtime.ctx)),
  requireContext: async () => runtime.ctx,
  assertCan: (ctx: ServerContext, perm: string) => {
    if (!ctx.isSuperadmin && !ctx.can(perm)) {
      throw new Error(`FORBIDDEN: missing ${perm}`)
    }
  },
}))
vi.mock("@/lib/server-context", async (orig) => ({
  ...(await orig<typeof import("@/lib/server-context")>()),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/action-result", () => ({
  runAction: async (fn: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await fn() }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/server/services/mailer", () => ({ scheduleOutboxDrain: vi.fn() }))

import {
  createQuotation,
  updateQuotation,
  submitQuotationForApproval,
  approveQuotation,
  returnApprovedQuotationToDraft,
  sendQuotation,
  setPrimaryQuotation,
} from "@/app/(app)/quotations/actions"
import { saveFunnelProducts, setFunnelDealScopeMode } from "@/server/services/funnel-products"
import { saveBillingSchedule } from "@/server/services/billing-schedule"
import { markQuotationWon, undoQuotationWon, type StoredFile } from "@/server/services/quotation-won"
import { requestStageAdvance, decideApproval } from "@/server/services/stage"
import { recomputeOpportunityTotal } from "@/server/services/opportunity-container"
import { computeQuotation } from "@/server/services/quotation-math"
import { convertLead, decideLeadConversion } from "@/server/services/conversion"
import { updateAccount } from "@/app/(app)/accounts/actions"
import { deleteRole, removeMember, setRolePermissions } from "@/app/(app)/team/actions"
import { saveFunnelBillingScheduleAction } from "@/app/(app)/payment-milestones/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

function makeCtx(
  tenantId: string,
  memberId: string,
  keys: readonly string[],
  isSuperadmin = false
): ServerContext {
  const set = new Set(keys)
  return {
    tenantId,
    memberId,
    userId: `${memberId}-user`,
    isSuperadmin,
    permissions: set,
    can: (key: string) => isSuperadmin || set.has(key),
  } as unknown as ServerContext
}

describe.skipIf(!url)("Realised Quotations, Deal Scope & Cycle 1 Fixes E2E (PostgreSQL)", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]

  const tenant = randomUUID()
  const masterAcc = randomUUID()
  const sub1Acc = randomUUID()
  const sub2Acc = randomUUID()
  const sub3Acc = randomUUID()
  const sub4Acc = randomUUID()
  const sub5Acc = randomUUID()
  const resellerAcc = randomUUID()
  const masterContact = randomUUID()
  const sub1Contact = randomUUID()
  const sub2Contact = randomUUID()
  const pipelineId = randomUUID()
  const s0eId = randomUUID()
  const s3bId = randomUUID()
  const s4aId = randomUUID()
  const sWonId = randomUUID()
  const sLostId = randomUUID()
  const tax8Id = randomUUID()
  const customRoleId = randomUUID()
  const today = toDateString()

  const proof: StoredFile = {
    fileName: "po.pdf",
    contentType: "application/pdf",
    byteSize: 256,
    storageKey: "e2e/po.pdf",
  }

  const allPerms = Object.values(PERMISSIONS)
  const salesAdminPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Sales Admin")!.permissions as readonly string[]),
  ]
  const repPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Rep")!.permissions as readonly string[]),
    PERMISSIONS.QUOTATION_APPROVE,
  ]
  const mgrPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Manager")!.permissions as readonly string[]),
    PERMISSIONS.QUOTATION_APPROVE,
    PERMISSIONS.QUOTATION_MANAGE_ANY,
    PERMISSIONS.STAGE_ADVANCE_APPROVE,
    PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE,
  ]
  const viewerPerms = [
    PERMISSIONS.RECORDS_VIEW_ALL,
    PERMISSIONS.ACCOUNT_VIEW,
    PERMISSIONS.ACCOUNT_UPDATE,
    PERMISSIONS.OPPORTUNITY_VIEW,
    PERMISSIONS.OPPORTUNITY_UPDATE,
    PERMISSIONS.QUOTATION_VIEW,
    PERMISSIONS.QUOTATION_UPDATE,
  ]

  let repACtx: ServerContext
  let repBCtx: ServerContext
  let mgrCtx: ServerContext
  let saCtx: ServerContext
  let viewerCtx: ServerContext
  let superCtx: ServerContext

  let oppSeq = 0
  async function createFreshDeal(opts?: {
    stageId?: string
    ownerMemberId?: string
    projectCode?: string | null
    estimatedAmount?: string | null
  }) {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const num = ++oppSeq
    const code = `E2E-${num}`
    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures, owner_contact_id)
      VALUES (${oppId}, ${tenant}, ${masterAcc}, ${opts?.ownerMemberId ?? "rep-a"}, 2026, ${num}, ${code}, ${code}, 'L', '["L"]'::jsonb, ${masterContact})
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, primary_person_id, pipeline_id, current_stage_id, owner_member_id, currency, project_natures, product_type_code, project_code, estimated_amount, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, ${`Funnel ${code}`}, ${masterAcc}, ${masterContact}, ${pipelineId}, ${opts?.stageId ?? s3bId}, ${opts?.ownerMemberId ?? "rep-a"}, 'MYR', '["L"]'::jsonb, 'L', ${opts?.projectCode === undefined ? `P-${num}` : opts.projectCode}, ${opts?.estimatedAmount ?? null}, 'open')
    `
    return { oppId, funnelId }
  }

  async function buildSentQuotation(
    ctx: ServerContext,
    funnelId: string,
    lines: Array<{ description: string; unitPrice: string; quantity?: string; accountId?: string | null }>,
    opts?: { primary?: boolean; billToAccountId?: string | null; attentionContactId?: string | null; taxSettingId?: string | null }
  ) {
    runtime.ctx = ctx
    const created = await createQuotation({
      funnelId,
      taxSettingId: opts?.taxSettingId ?? null,
      validUntil: null,
      notes: null,
      billToAccountId: opts?.billToAccountId ?? masterAcc,
      attentionContactId: opts?.attentionContactId ?? masterContact,
      lines: lines.map((l) => ({
        accountId: l.accountId ?? null,
        description: l.description,
        quantity: l.quantity ?? "1",
        unitPrice: l.unitPrice,
        discountAmount: "0",
      })),
    })
    if (!created.ok) throw new Error(created.error)

    const prevCtx = runtime.ctx
    runtime.ctx = mgrCtx
    const sub = await submitQuotationForApproval(created.data.id)
    if (!sub.ok) throw new Error(sub.error)
    if (sub.data.status !== "approved") {
      const app = await approveQuotation(created.data.id)
      if (!app.ok) throw new Error(app.error)
    }
    const sent = await sendQuotation(created.data.id)
    if (!sent.ok) throw new Error(sent.error)
    if (opts?.primary) {
      const prim = await setPrimaryQuotation(created.data.id)
      if (!prim.ok) throw new Error(prim.error)
    }
    runtime.ctx = prevCtx
    return created.data.id
  }

  const inTx = <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    runtime.run(tenant, work) as Promise<T>

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("realised_e2e", { max: 4 })
    pg = dbHandle.pg

    await pg`INSERT INTO organization (id, name, slug) VALUES (${tenant}, 'E2E Org', ${tenant})`
    const users = [
      ["rep-a", "Rep A"],
      ["rep-b", "Rep B"],
      ["mgr-1", "Manager One"],
      ["sa-1", "Sales Admin"],
      ["viewer-only", "Viewer Only"],
    ]
    for (const [id, name] of users) {
      await pg`INSERT INTO "user" (id, name, email) VALUES (${`${id}-user`}, ${name}, ${`${id}@e2e.invalid`})`
      await pg`INSERT INTO member (id, organization_id, user_id) VALUES (${id}, ${tenant}, ${`${id}-user`})`
    }

    for (const key of allPerms) {
      await pg`INSERT INTO permissions (key, description) VALUES (${key}, ${key}) ON CONFLICT (key) DO NOTHING`
    }

    const repRoleId = randomUUID()
    const mgrRoleId = randomUUID()
    const saRoleId = randomUUID()
    const viewerRoleId = randomUUID()
    const ownerRoleId = randomUUID()

    await pg`
      INSERT INTO roles (id, tenant_id, name, is_system) VALUES
        (${repRoleId}, ${tenant}, 'Rep', true),
        (${mgrRoleId}, ${tenant}, 'Manager', true),
        (${saRoleId}, ${tenant}, 'Sales Admin', true),
        (${viewerRoleId}, ${tenant}, 'ReadOnlyAuditor', false),
        (${ownerRoleId}, ${tenant}, 'Owner', true),
        (${customRoleId}, ${tenant}, 'CustomSpecialist', false)
    `
    const grantRole = async (roleId: string, keys: readonly string[]) => {
      for (const k of keys) {
        await pg`INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT ${tenant}, ${roleId}, id FROM permissions WHERE key = ${k} ON CONFLICT DO NOTHING`
      }
    }
    await grantRole(repRoleId, repPerms)
    await grantRole(mgrRoleId, mgrPerms)
    await grantRole(saRoleId, salesAdminPerms)
    await grantRole(viewerRoleId, viewerPerms)
    await grantRole(ownerRoleId, allPerms)

    await pg`
      INSERT INTO member_roles (tenant_id, member_id, role_id) VALUES
        (${tenant}, 'rep-a', ${repRoleId}),
        (${tenant}, 'rep-b', ${repRoleId}),
        (${tenant}, 'rep-b', ${customRoleId}),
        (${tenant}, 'mgr-1', ${mgrRoleId}),
        (${tenant}, 'sa-1', ${saRoleId}),
        (${tenant}, 'viewer-only', ${viewerRoleId})
    `
    await pg`
      INSERT INTO membership_profiles (tenant_id, member_id, manager_member_id, role_id, status) VALUES
        (${tenant}, 'rep-a', 'mgr-1', ${repRoleId}, 'active'),
        (${tenant}, 'rep-b', 'mgr-1', ${repRoleId}, 'active'),
        (${tenant}, 'mgr-1', null, ${mgrRoleId}, 'active'),
        (${tenant}, 'sa-1', 'mgr-1', ${saRoleId}, 'active'),
        (${tenant}, 'viewer-only', null, ${viewerRoleId}, 'active')
    `

    await pg`
      INSERT INTO tenant_settings (organization_id, entity_code, product_types, product_codes)
      VALUES (${tenant}, 'E2E', '[{"code":"L","name":"License"},{"code":"S","name":"Services"}]'::jsonb, '[{"code":"L","name":"License","subcategories":[]}]'::jsonb)
    `
    await pg`
      INSERT INTO tax_settings (id, tenant_id, name, rate_percent, is_default)
      VALUES (${tax8Id}, ${tenant}, 'SST 8%', 8.00, true)
    `

    await pg`
      INSERT INTO accounts (id, tenant_id, parent_account_id, name, code, account_type, registration_number, owner_member_id)
      VALUES
        (${masterAcc}, ${tenant}, null, 'Master HoldCo', 'MAST', 'client', 'SSM-MAST-1', 'rep-a'),
        (${sub1Acc}, ${tenant}, ${masterAcc}, 'Subsidiary 1', 'SUB1', 'client', 'SSM-MAST-1', 'rep-a'),
        (${sub2Acc}, ${tenant}, ${masterAcc}, 'Subsidiary 2', 'SUB2', 'client', 'SSM-MAST-1', 'rep-a'),
        (${sub3Acc}, ${tenant}, ${masterAcc}, 'Subsidiary 3', 'SUB3', 'client', 'SSM-MAST-1', 'rep-a'),
        (${sub4Acc}, ${tenant}, ${masterAcc}, 'Subsidiary 4', 'SUB4', 'client', 'SSM-MAST-1', 'rep-a'),
        (${sub5Acc}, ${tenant}, ${masterAcc}, 'Subsidiary 5', 'SUB5', 'client', 'SSM-MAST-1', 'rep-a'),
        (${resellerAcc}, ${tenant}, null, 'Shared Partner Sdn Bhd', 'RSLR', 'reseller', 'SSM-RSLR-1', 'rep-a')
    `
    await pg`
      INSERT INTO persons (id, tenant_id, account_id, first_name, owner_member_id)
      VALUES
        (${masterContact}, ${tenant}, ${masterAcc}, 'Master CFO', 'rep-a'),
        (${sub1Contact}, ${tenant}, ${sub1Acc}, 'Sub 1 Lead', 'rep-a'),
        (${sub2Contact}, ${tenant}, ${sub2Acc}, 'Sub 2 Lead', 'rep-a')
    `

    await pg`
      INSERT INTO location_catalogue (id, kind, country_code, state_code, name)
      VALUES ('MY', 'country', 'MY', '', 'Malaysia')
      ON CONFLICT (id) DO NOTHING
    `
    await pg`INSERT INTO pipelines (id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Main Sales', true)`
    await pg`
      INSERT INTO pipeline_stages (id, tenant_id, pipeline_id, name, code, kind, probability, sort_order, required_fields) VALUES
        (${s0eId}, ${tenant}, ${pipelineId}, '0E Prospect', '0e', 'OPEN', 10, 0, '[]'::jsonb),
        (${s3bId}, ${tenant}, ${pipelineId}, '3B Proposal', '3b', 'OPEN', 50, 3, '[]'::jsonb),
        (${s4aId}, ${tenant}, ${pipelineId}, '4A Commit', '4a', 'OPEN', 75, 4, '["estimate","expectedInvoice"]'::jsonb),
        (${sWonId}, ${tenant}, ${pipelineId}, 'Closed Won', 'won', 'WON', 100, 5, '["expectedInvoice"]'::jsonb),
        (${sLostId}, ${tenant}, ${pipelineId}, 'Closed Lost', 'lost', 'LOST', 0, 6, '[]'::jsonb)
    `

    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )

    repACtx = makeCtx(tenant, "rep-a", repPerms)
    repBCtx = makeCtx(tenant, "rep-b", repPerms)
    mgrCtx = makeCtx(tenant, "mgr-1", mgrPerms)
    saCtx = makeCtx(tenant, "sa-1", salesAdminPerms)
    viewerCtx = makeCtx(tenant, "viewer-only", viewerPerms)
    superCtx = makeCtx(tenant, "mgr-1", allPerms, true)
  }, 60000)

  afterAll(() => dbHandle?.cleanup())

  it("E2E 1: Normal 1-PO deal keeps synced Deal Scope, Full realisation, and Undo reopens at 4a", async () => {
    const { funnelId } = await createFreshDeal({ stageId: s4aId, estimatedAmount: "10000.00" })
    const q1 = await buildSentQuotation(
      repACtx,
      funnelId,
      [
        { description: "License", unitPrice: "6000.00" },
        { description: "Services", unitPrice: "4000.00" },
      ],
      { primary: true }
    )

    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: q1,
        rows: [
          {
            title: "Full delivery",
            amount: "10000.00",
            expectedInvoiceMonth: "March",
            expectedInvoiceYear: 2027,
          },
        ],
      })
    )

    const wonRes = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: q1,
        acceptedOn: today,
        note: "Single PO",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )
    expect(wonRes.outcome).toBe("moved")

    const [qRow] = await pg`SELECT status::text, realisation_kind FROM quotations WHERE id = ${q1}`
    expect(qRow).toEqual({ status: "won", realisation_kind: "full" })
    const [fRow] = await pg`SELECT status::text, amount::text, deal_scope_mode FROM funnels WHERE id = ${funnelId}`
    expect(fRow).toEqual({ status: "won", amount: "10000.00", deal_scope_mode: "synced" })

    const undone = await inTx((tx) =>
      undoQuotationWon(tx, saCtx, { quotationId: q1, reason: "Customer amended PO" })
    )
    expect(undone).toMatchObject({ status: "sent", funnelReopened: true })
    const [qAfter] = await pg`SELECT status::text, realisation_kind FROM quotations WHERE id = ${q1}`
    expect(qAfter).toEqual({ status: "sent", realisation_kind: null })
    const [fAfter] = await pg`SELECT status::text, current_stage_id FROM funnels WHERE id = ${funnelId}`
    expect(fAfter).toEqual({ status: "open", current_stage_id: s4aId })
  })

  it("E2E 2: 5-Subsidiary progressive rollout keeps baseline Primary + RM 500k Deal Scope and supports multi-Realised + staged Undo", async () => {
    const { funnelId } = await createFreshDeal({ stageId: s4aId, estimatedAmount: "500000.00" })
    const masterQ = await buildSentQuotation(
      repACtx,
      funnelId,
      [
        { description: "Sub 1 Bundle", unitPrice: "100000.00", accountId: sub1Acc },
        { description: "Sub 2 Bundle", unitPrice: "100000.00", accountId: sub2Acc },
        { description: "Sub 3 Bundle", unitPrice: "100000.00", accountId: sub3Acc },
        { description: "Sub 4 Bundle", unitPrice: "100000.00", accountId: sub4Acc },
        { description: "Sub 5 Bundle", unitPrice: "100000.00", accountId: sub5Acc },
      ],
      { primary: true }
    )

    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: masterQ,
        rows: [
          { title: "Sub 1 Go-Live", amount: "100000.00", accountId: sub1Acc, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
          { title: "Sub 2 Go-Live", amount: "100000.00", accountId: sub2Acc, expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          { title: "Sub 3 Go-Live", amount: "100000.00", accountId: sub3Acc, expectedInvoiceMonth: "May", expectedInvoiceYear: 2027 },
          { title: "Sub 4 Go-Live", amount: "100000.00", accountId: sub4Acc, expectedInvoiceMonth: "June", expectedInvoiceYear: 2027 },
          { title: "Sub 5 Go-Live", amount: "100000.00", accountId: sub5Acc, expectedInvoiceMonth: "July", expectedInvoiceYear: 2027 },
        ],
      })
    )

    const qSub1 = await buildSentQuotation(
      repACtx,
      funnelId,
      [{ description: "Sub 1 PO", unitPrice: "100000.00", accountId: sub1Acc }],
      { billToAccountId: sub1Acc, attentionContactId: sub1Contact }
    )

    const res1 = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: qSub1,
        acceptedOn: today,
        note: "Sub 1 PO received",
        proof,
        noProofReason: null,
        realisationKind: "partial",
        source: "manual",
      })
    )
    expect(res1.outcome).toBe("moved")

    const [f1] = await pg`
      SELECT status::text, amount::text, deal_scope_mode, primary_quotation_id
      FROM funnels WHERE id = ${funnelId}
    `
    expect(f1).toEqual({
      status: "won",
      amount: "500000.00",
      deal_scope_mode: "independent",
      primary_quotation_id: masterQ,
    })

    const mAfterSub1 = await pg`
      SELECT title, quotation_id FROM payment_milestones
      WHERE funnel_id = ${funnelId} AND deleted_at IS NULL ORDER BY sort_order
    `
    expect(mAfterSub1[0]).toMatchObject({ title: "Sub 1 Go-Live", quotation_id: qSub1 })
    expect(mAfterSub1.slice(1).every((m) => m.quotation_id === masterQ)).toBe(true)

    const qSub2 = await buildSentQuotation(
      repACtx,
      funnelId,
      [{ description: "Sub 2 PO", unitPrice: "100000.00", accountId: sub2Acc }],
      { billToAccountId: sub2Acc, attentionContactId: sub2Contact }
    )

    const res2 = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: qSub2,
        acceptedOn: today,
        note: "Sub 2 PO received",
        proof,
        noProofReason: null,
        realisationKind: "partial",
        source: "manual",
      })
    )
    expect(res2.outcome).toBe("already_won")

    const wonQuotes = await pg`SELECT quote_number, realisation_kind FROM quotations WHERE funnel_id = ${funnelId} AND status = 'won' ORDER BY created_at`
    expect(wonQuotes).toHaveLength(2)

    const mAfterSub2 = await pg`SELECT title, quotation_id FROM payment_milestones WHERE funnel_id = ${funnelId} AND deleted_at IS NULL ORDER BY sort_order`
    expect(mAfterSub2[0].quotation_id).toBe(qSub1)
    expect(mAfterSub2[1].quotation_id).toBe(qSub2)

    // Undo Sub 2: Funnel remains Closed Won (Sub 1 is still Realised); Sub 2 milestone detaches.
    const undo2 = await inTx((tx) =>
      undoQuotationWon(tx, saCtx, { quotationId: qSub2, reason: "Sub 2 deferred" })
    )
    expect(undo2).toMatchObject({ status: "sent", funnelReopened: false })
    expect((await pg`SELECT status::text FROM funnels WHERE id = ${funnelId}`)[0].status).toBe("won")
    expect((await pg`SELECT quotation_id FROM payment_milestones WHERE funnel_id = ${funnelId} AND title = 'Sub 2 Go-Live'`)[0].quotation_id).toBeNull()

    // Undo Sub 1 (last Realised, 0 invoiced): Funnel reopens at 4a.
    const undo1 = await inTx((tx) =>
      undoQuotationWon(tx, saCtx, { quotationId: qSub1, reason: "Sub 1 cancelled" })
    )
    expect(undo1).toMatchObject({ status: "sent", funnelReopened: true })
    expect((await pg`SELECT status::text, current_stage_id FROM funnels WHERE id = ${funnelId}`)[0]).toEqual({
      status: "open",
      current_stage_id: s4aId,
    })
  })

  it("E2E 3: 5-Year contract mid-term cut (Unlock Deal Scope) + Addendum + Undo", async () => {
    const { funnelId } = await createFreshDeal({ stageId: s4aId, estimatedAmount: "500000.00" })
    const q5y = await buildSentQuotation(
      repACtx,
      funnelId,
      [
        { description: "Year 1", unitPrice: "100000.00" },
        { description: "Year 2", unitPrice: "100000.00" },
        { description: "Year 3", unitPrice: "100000.00" },
        { description: "Year 4", unitPrice: "100000.00" },
        { description: "Year 5", unitPrice: "100000.00" },
      ],
      { primary: true }
    )

    const savedSchedule = await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: q5y,
        rows: [
          { title: "Y1 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
          { title: "Y2 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2028 },
          { title: "Y3 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2029 },
          { title: "Y4 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2030 },
          { title: "Y5 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2031 },
        ],
      })
    )

    await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: q5y,
        acceptedOn: today,
        note: "5Y signed",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )

    // Y1 & Y2 invoiced -> RM 200k locked floor.
    await pg`
      UPDATE payment_milestones SET status = 'invoiced'
      WHERE id IN (${savedSchedule[0].id}, ${savedSchedule[1].id})
    `

    // Synced Closed Won Funnel blocks editing Deal Scope before Unlock.
    await expect(
      inTx((tx) =>
        saveFunnelProducts(tx, saCtx, funnelId, [
          { description: "Y1", quantity: "1", unitPrice: "100000.00", discount: "0" },
        ])
      )
    ).rejects.toThrow("Unlock Deal Scope first")

    // Unlock Deal Scope -> switch to independent.
    await inTx((tx) => setFunnelDealScopeMode(tx, saCtx, funnelId, "independent"))

    // Reducing Deal Scope below invoiced RM 200k is blocked.
    await expect(
      inTx((tx) =>
        saveFunnelProducts(tx, saCtx, funnelId, [
          { description: "Too small", quantity: "1", unitPrice: "150000.00", discount: "0" },
        ])
      )
    ).rejects.toThrow("cannot be less than already invoiced milestones")

    // Edit Y3..Y5 down to RM 80k each -> Deal Scope RM 440k.
    const existingRows = await pg`
      SELECT id, description, quotation_id FROM opportunity_products
      WHERE funnel_id = ${funnelId} ORDER BY sort_order
    `
    await inTx((tx) =>
      saveFunnelProducts(
        tx,
        saCtx,
        funnelId,
        existingRows.map((r, i) => ({
          id: r.id,
          description: r.description,
          quantity: "1",
          unitPrice: i < 2 ? "100000.00" : "80000.00",
          discount: "0",
        }))
      )
    )
    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${funnelId}`)[0].amount).toBe("440000.00")

    // Update unlocked Y3..Y5 milestones cleanly using saveFunnelBillingScheduleAction in independent mode.
    runtime.ctx = saCtx
    const scheduleRes = await saveFunnelBillingScheduleAction(funnelId, [
      { id: savedSchedule[0].id, title: "Y1 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2027 },
      { id: savedSchedule[1].id, title: "Y2 Billing", amount: "100000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2028 },
      { id: savedSchedule[2].id, title: "Y3 Billing", amount: "80000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2029 },
      { id: savedSchedule[3].id, title: "Y4 Billing", amount: "80000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2030 },
      { id: savedSchedule[4].id, title: "Y5 Billing", amount: "80000.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2031 },
    ])
    expect(scheduleRes.ok).toBe(true)

    // Realise Addendum RM 30k -> appends Deal Scope + Addendum milestone -> RM 470k total.
    const qAdd = await buildSentQuotation(repACtx, funnelId, [
      { description: "Extra Managed Services", unitPrice: "30000.00" },
    ])
    await inTx((tx) =>
      markQuotationWon(tx, saCtx, {
        quotationId: qAdd,
        acceptedOn: today,
        note: "Mid-term addendum",
        proof,
        noProofReason: null,
        realisationKind: "addendum",
        source: "manual",
      })
    )

    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${funnelId}`)[0].amount).toBe("470000.00")
    expect((await pg`SELECT coalesce(sum(total_price),0)::numeric(14,2)::text AS sum FROM opportunity_products WHERE funnel_id=${funnelId}`)[0].sum).toBe("470000.00")
    expect((await pg`SELECT coalesce(sum(amount),0)::numeric(14,2)::text AS sum FROM payment_milestones WHERE funnel_id=${funnelId} AND deleted_at IS NULL`)[0].sum).toBe("470000.00")

    // Undo Addendum -> removes addendum scope & soft-deletes addendum milestone -> back to RM 440k.
    const undoAdd = await inTx((tx) =>
      undoQuotationWon(tx, saCtx, { quotationId: qAdd, reason: "Addendum superseded" })
    )
    expect(undoAdd.funnelReopened).toBe(false)
    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${funnelId}`)[0].amount).toBe("440000.00")
    expect((await pg`SELECT coalesce(sum(total_price),0)::numeric(14,2)::text AS sum FROM opportunity_products WHERE funnel_id=${funnelId}`)[0].sum).toBe("440000.00")
    expect((await pg`SELECT coalesce(sum(amount),0)::numeric(14,2)::text AS sum FROM payment_milestones WHERE funnel_id=${funnelId} AND deleted_at IS NULL`)[0].sum).toBe("440000.00")
  })

  it("E2E 4: Option A+ milestone auto-sync, 2+ warning preservation, Return-to-Draft rules & below-4a deferred seeding", async () => {
    const { funnelId } = await createFreshDeal({ stageId: s4aId, estimatedAmount: "1000.00" })
    runtime.ctx = repACtx
    const q = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      notes: null,
      billToAccountId: masterAcc,
      attentionContactId: masterContact,
      lines: [{ description: "Core Suite", quantity: "1", unitPrice: "1000.00", discountAmount: "0" }],
    })
    if (!q.ok) throw new Error(q.error)

    runtime.ctx = mgrCtx
    const sub1 = await submitQuotationForApproval(q.data.id)
    expect(sub1.ok).toBe(true)
    if (sub1.ok && sub1.data.status !== "approved") {
      expect((await approveQuotation(q.data.id)).ok).toBe(true)
    }
    expect((await setPrimaryQuotation(q.data.id)).ok).toBe(true)

    // 1 unlocked milestone: editing Approved Primary quotation (via manageAny / Draft return -> edit) auto-syncs the 1 milestone!
    const [mSingle] = await pg`
      INSERT INTO payment_milestones (tenant_id, funnel_id, quotation_id, title, amount, expected_invoice_month, expected_invoice_year, sort_order)
      VALUES (${tenant}, ${funnelId}, ${q.data.id}, 'Single M1', 1000.00, 'April', 2027, 0)
      RETURNING id
    `
    const [firstLine] = await pg`SELECT id FROM quotation_line_items WHERE quotation_id = ${q.data.id} ORDER BY sort_order LIMIT 1`
    runtime.ctx = saCtx
    const cut1 = await updateQuotation(q.data.id, {
      quoteDate: today,
      taxSettingId: null,
      validUntil: null,
      notes: null,
      billToAccountId: masterAcc,
      attentionContactId: masterContact,
      lines: [{ lineId: firstLine.id, description: "Core Suite Updated", quantity: "1", unitPrice: "1500.00", discountAmount: "0" }],
    })
    expect(cut1.ok).toBe(true)
    expect((await pg`SELECT amount::text FROM payment_milestones WHERE id = ${mSingle.id}`)[0].amount).toBe("1500.00")
    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${funnelId}`)[0].amount).toBe("1500.00")

    // Split into 2 unlocked milestones (750 + 750) -> price edit to 1200 leaves both untouched (no crash/block).
    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: q.data.id,
        rows: [
          { title: "Inst 1", amount: "750.00", expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          { title: "Inst 2", amount: "750.00", expectedInvoiceMonth: "May", expectedInvoiceYear: 2027 },
        ],
      })
    )
    const cut2 = await updateQuotation(q.data.id, {
      quoteDate: today,
      taxSettingId: null,
      validUntil: null,
      notes: null,
      billToAccountId: masterAcc,
      attentionContactId: masterContact,
      lines: [{ description: "Core Suite Cut", quantity: "1", unitPrice: "1200.00", discountAmount: "0" }],
    })
    expect(cut2.ok).toBe(true)
    const afterCut2 = await pg`SELECT amount::text FROM payment_milestones WHERE funnel_id=${funnelId} AND deleted_at IS NULL ORDER BY sort_order`
    expect(afterCut2.map((r) => r.amount)).toEqual(["750.00", "750.00"])

    // Return-to-Draft allowed on Approved Primary with 0 invoiced milestones.
    runtime.ctx = repACtx
    const retOk = await returnApprovedQuotationToDraft(q.data.id)
    expect(retOk.ok).toBe(true)

    // Re-approve, set primary, re-link, mark Inst 1 as invoiced -> cutting below 750 or returning to draft must block!
    runtime.ctx = mgrCtx
    const sub2 = await submitQuotationForApproval(q.data.id)
    expect(sub2.ok).toBe(true)
    if (sub2.ok && sub2.data.status !== "approved") {
      expect((await approveQuotation(q.data.id)).ok).toBe(true)
    }
    expect((await setPrimaryQuotation(q.data.id)).ok).toBe(true)
    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: q.data.id,
        rows: [
          { title: "Inst 1", amount: "600.00", expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          { title: "Inst 2", amount: "600.00", expectedInvoiceMonth: "May", expectedInvoiceYear: 2027 },
        ],
      })
    )
    await pg`UPDATE payment_milestones SET status = 'invoiced' WHERE funnel_id = ${funnelId} AND deleted_at IS NULL AND title = 'Inst 1'`

    runtime.ctx = saCtx
    const cutBlocked = await updateQuotation(q.data.id, {
      quoteDate: today,
      taxSettingId: null,
      validUntil: null,
      notes: null,
      billToAccountId: masterAcc,
      attentionContactId: masterContact,
      lines: [{ description: "Too Low", quantity: "1", unitPrice: "500.00", discountAmount: "0" }],
    })
    expect(cutBlocked.ok).toBe(false)
    expect(!cutBlocked.ok ? cutBlocked.error : "").toContain("invoiced")

    const retBlocked = await returnApprovedQuotationToDraft(q.data.id)
    expect(retBlocked.ok).toBe(false)
    expect(!retBlocked.ok ? retBlocked.error : "").toContain("Invoiced or finance-locked")

    // Below-4a Won request: rejection leaves 0 orphan milestones; approval seeds milestone.
    const { funnelId: fBelow } = await createFreshDeal({ stageId: s3bId, estimatedAmount: "2000.00" })
    const qBelow = await buildSentQuotation(
      repACtx,
      fBelow,
      [{ description: "Below 4a Package", unitPrice: "2000.00" }],
      { primary: true }
    )

    const req1 = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: qBelow,
        acceptedOn: today,
        note: "Early PO",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )
    expect(req1.outcome).toBe("approval_requested")
    expect(await pg`SELECT id FROM payment_milestones WHERE funnel_id = ${fBelow} AND deleted_at IS NULL`).toHaveLength(0)

    await decideApproval(mgrCtx, { requestId: req1.approvalRequestId!, decision: "rejected", note: "Wait" })
    expect(await pg`SELECT id FROM payment_milestones WHERE funnel_id = ${fBelow} AND deleted_at IS NULL`).toHaveLength(0)

    const req2 = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: qBelow,
        acceptedOn: today,
        note: "Early PO approved",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )
    await decideApproval(mgrCtx, { requestId: req2.approvalRequestId!, decision: "approved" })
    expect((await pg`SELECT status::text FROM funnels WHERE id = ${fBelow}`)[0].status).toBe("won")
    expect((await pg`SELECT amount::text FROM payment_milestones WHERE funnel_id = ${fBelow} AND deleted_at IS NULL`).map((r) => r.amount)).toEqual(["2000.00"])
  })

  it("E2E 5: RM 0.00 / 100%-FOC quotation advances to 4a and closes Realised with 0 payment milestones", async () => {
    const { funnelId } = await createFreshDeal({ stageId: s3bId, projectCode: null, estimatedAmount: null })
    const qFoc = await buildSentQuotation(
      repACtx,
      funnelId,
      [{ description: "100% FOC Starter Pack", unitPrice: "0.00" }],
      { primary: true }
    )

    // Advance 3b -> 4a with 0 payment milestones on a zero-value deal (passes estimate & expectedInvoice stage gates).
    const adv4a = await requestStageAdvance(mgrCtx, {
      funnelId,
      targetStageId: s4aId,
      projectCodeChoice: { mode: "new" },
      billingSchedule: [],
    })
    expect(adv4a.moved).toBe(true)

    const wonFoc = await inTx((tx) =>
      markQuotationWon(tx, repACtx, {
        quotationId: qFoc,
        acceptedOn: today,
        note: "FOC acceptance",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )
    expect(wonFoc.outcome).toBe("moved")
    expect((await pg`SELECT status::text, amount::text, estimated_amount::text FROM funnels WHERE id = ${funnelId}`)[0]).toEqual({
      status: "won",
      amount: "0.00",
      estimated_amount: "0.00",
    })
    expect(await pg`SELECT id FROM payment_milestones WHERE funnel_id = ${funnelId} AND deleted_at IS NULL`).toHaveLength(0)
  })

  it("E2E 6: RBAC write isolation, Shared Reseller conversion, Container rollup excluding lost, Team multi-role & SST FOC math", async () => {
    // 1. records.view_all is strictly read-only across owners; Sales Admin (records.manage_all) may edit.
    runtime.ctx = viewerCtx
    const deniedWrite = await updateAccount(masterAcc, { name: "Hijack Name", currency: "MYR" })
    expect(deniedWrite.ok).toBe(false)
    expect(!deniedWrite.ok ? deniedWrite.error : "").toContain("FORBIDDEN")

    runtime.ctx = saCtx
    const allowedWrite = await updateAccount(masterAcc, { name: "Master HoldCo", currency: "MYR" })
    expect(allowedWrite.ok).toBe(true)

    // 2. Shared Reseller Lead Conversion: rep-b converts onto rep-a's Reseller as Subaccount.
    const sharedLeadId = randomUUID()
    await pg`
      INSERT INTO leads (id, tenant_id, name, email, company_name, owner_member_id, status)
      VALUES (${sharedLeadId}, ${tenant}, 'End Customer RepB', 'endcust@e2e.invalid', 'EndCust Corp', 'rep-b', 'qualified')
    `
    const submitted = await convertLead(repBCtx, {
      leadId: sharedLeadId,
      createOpportunity: true,
      opportunityName: "Partner Deal",
      funnelName: "Partner Funnel",
      projectNatureCode: "S",
      expectedCloseDate: "2027-06-30",
      accountMode: "subaccount",
      parentAccountId: resellerAcc,
      newAccount: {
        accountType: "client",
        address: { line1: "Suite 10", country: "Malaysia" },
      },
    })
    if (!submitted.pending) throw new Error("Expected pending lead conversion request")
    await decideLeadConversion(saCtx, submitted.requestId, "confirmed", undefined, {
      accountCode: "ENDC",
      registrationChecked: true,
    })
    const approvedConv = await decideLeadConversion(mgrCtx, submitted.requestId, "approved")
    expect(approvedConv.result?.accountId).toBeTruthy()
    expect(approvedConv.result?.opportunityId).toBeTruthy()

    const [parentAfter] = await pg`SELECT owner_member_id FROM accounts WHERE id = ${resellerAcc}`
    expect(parentAfter.owner_member_id).toBe("rep-a")
    const [subAfter] = await pg`SELECT owner_member_id, parent_account_id FROM accounts WHERE id = ${approvedConv.result!.accountId}`
    expect(subAfter).toEqual({ owner_member_id: "rep-b", parent_account_id: resellerAcc })
    const [contactAfter] = await pg`SELECT owner_member_id FROM persons WHERE id = ${approvedConv.result!.personId}`
    expect(contactAfter.owner_member_id).toBe("rep-b")
    const [oppAfter] = await pg`SELECT owner_member_id FROM opportunities WHERE id = ${approvedConv.result!.opportunityId!}`
    expect(oppAfter.owner_member_id).toBe("rep-b")
    const [funnelConv] = await pg`SELECT owner_member_id FROM funnels WHERE opportunity_id = ${approvedConv.result!.opportunityId!}`
    expect(funnelConv.owner_member_id).toBe("rep-b")

    // 3. Unified deal value container rollup COALESCE(amount, estimated_amount) excluding 'lost'.
    const rollupOppId = randomUUID()
    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name)
      VALUES (${rollupOppId}, ${tenant}, ${masterAcc}, 'rep-a', 2026, 999, 'E2E-ROLL', 'Rollup Container')
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, estimated_amount, amount, status) VALUES
        (${randomUUID()}, ${tenant}, ${rollupOppId}, 'Open Est', ${masterAcc}, ${pipelineId}, ${s3bId}, 'rep-a', 'MYR', 500.00, null, 'open'),
        (${randomUUID()}, ${tenant}, ${rollupOppId}, 'Won Contract', ${masterAcc}, ${pipelineId}, ${sWonId}, 'rep-a', 'MYR', 0.00, 1000.00, 'won'),
        (${randomUUID()}, ${tenant}, ${rollupOppId}, 'Lost Excluded', ${masterAcc}, ${pipelineId}, ${sLostId}, 'rep-a', 'MYR', 9999.00, 9999.00, 'lost')
    `
    await inTx((tx) => recomputeOpportunityTotal(tx, tenant, rollupOppId))
    const [rollupOpp] = await pg`SELECT total_estimated_funnel_amount::text FROM opportunities WHERE id = ${rollupOppId}`
    expect(rollupOpp.total_estimated_funnel_amount).toBe("1500.00")

    // 4. Multi-role RBAC guards: deleteRole rejects role in use via member_roles, setRolePermissions blocks self-role edit, removeMember checks ownership.
    runtime.ctx = superCtx
    const delInUse = await deleteRole(customRoleId)
    expect(delInUse.ok).toBe(false)
    expect(!delInUse.ok ? delInUse.error : "").toContain("Role is in use")

    runtime.ctx = repBCtx
    // Even if granted MANAGE_ROLES temporarily in context, member_roles membership blocks editing customRoleId.
    const repBWithManageRoles = makeCtx(tenant, "rep-b", [...repPerms, PERMISSIONS.TENANT_MANAGE_ROLES])
    runtime.ctx = repBWithManageRoles
    const editOwnSecondaryRole = await setRolePermissions(customRoleId, [PERMISSIONS.ACCOUNT_VIEW])
    expect(editOwnSecondaryRole.ok).toBe(false)
    expect(!editOwnSecondaryRole.ok ? editOwnSecondaryRole.error : "").toContain("own role")

    runtime.ctx = superCtx
    const remOwned = await removeMember("rep-a")
    expect(remOwned.ok).toBe(false)
    expect(!remOwned.ok ? remOwned.error : "").toContain("active CRM records")

    // 5. 8% SST FOC + taxInclusive exact math.
    const focSst = computeQuotation({
      lines: [
        { quantity: 1, unitPrice: 100 },
        { quantity: 1, unitPrice: 100 },
        { quantity: 1, unitPrice: 0 },
      ],
      ratePercent: 8,
      headerDiscount: 1,
      taxInclusive: false,
    })
    expect(focSst.lines[2].lineTotal).toBe(0)
    expect(computeQuotation({ lines: [{ quantity: 1, unitPrice: 6.55 }], ratePercent: 8, taxInclusive: true }).total).toBe(6.55)
    expect(computeQuotation({ lines: [{ quantity: 1, unitPrice: 20.05 }], ratePercent: 8, taxInclusive: true }).total).toBe(20.05)
  })
})
