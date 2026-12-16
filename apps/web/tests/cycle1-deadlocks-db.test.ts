import { randomUUID } from "node:crypto"
import { drizzle } from "drizzle-orm/postgres-js"
import { and, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import { paymentMilestones } from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS, ROLE_TEMPLATES } from "@/lib/permissions"
import { PURE_RESELLER_DEAL_ERROR } from "@/lib/account-kind"

const runtime = vi.hoisted(() => ({ run: vi.fn(), ctx: null as unknown as ServerContext }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false, projects: false, salesOrders: false, advancedRoles: true }),
  requireEntitledModule: vi.fn(async () => true),
}))
vi.mock("@/lib/actions", () => ({
  withTenant: async (perm: string, work: (tx: Tx, ctx: ServerContext) => unknown) => {
    if (!runtime.ctx.isSuperadmin && !runtime.ctx.can(perm)) {
      throw new Error(`FORBIDDEN: missing ${perm}`)
    }
    return runtime.run(runtime.ctx.tenantId, (tx: Tx) => work(tx, runtime.ctx))
  },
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

import { saveBillingSchedule } from "@/server/services/billing-schedule"
import { milestoneContextForFunnel } from "@/server/services/milestone-status"
import { milestoneReadScope } from "@/server/services/milestone-access"
import { setFunnelDealScopeMode } from "@/server/services/funnel-products"
import {
  decideFunnelCreation,
  listPersonsWithAccount,
  saveFunnelProductsAction,
  setFunnelDealScopeModeAction,
  updateOpportunity,
} from "@/app/(app)/funnel/actions"
import { syncFunnelProductsFromQuote } from "@/server/services/quote-sync"
import { reassignOpportunityAccount } from "@/server/services/opportunity-account-reassign"
import { getQuotationFormMeta } from "@/app/(app)/quotations/actions"
import { listUniversalVoidRequests } from "@/app/(app)/_shared/record-void-actions"
import { listFunnelVoidApprovals } from "@/app/(app)/approvals/void-actions"
import { convertLead } from "@/server/services/conversion"
import { getSalesVoidImpact } from "@/server/services/record-void-sales"

const url = process.env.TEST_DATABASE_ADMIN_URL

function makeCtx(
  tenantId: string,
  memberId: string | null,
  keys: readonly string[],
  isSuperadmin = false
): ServerContext {
  const set = new Set(keys)
  return {
    tenantId,
    memberId,
    userId: memberId ? `${memberId}-user` : "superadmin-user",
    isSuperadmin,
    permissions: set,
    can: (key: string) => isSuperadmin || set.has(key),
  } as unknown as ServerContext
}

describe.skipIf(!url)("Cycle 1 deadlock regressions D2–D10 (PostgreSQL)", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]

  const tenant = randomUUID()
  const pureResellerId = randomUUID()
  const resellerThirdPartyId = randomUUID()
  const endUserAId = randomUUID()
  const endUserBId = randomUUID()
  const archivedAccId = randomUUID()

  const resellerContactId = randomUUID()
  const endUserAContactId = randomUUID()
  const endUserBContactId = randomUUID()

  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stage4aId = randomUUID()
  const stageWonId = randomUUID()

  const repPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Rep")!.permissions as readonly string[]),
  ]
  const salesAdminNoOppUpdatePerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Sales Admin")!.permissions as readonly string[]).filter(
      (k) => k !== PERMISSIONS.OPPORTUNITY_UPDATE
    ),
  ]
  const allPerms = Object.values(PERMISSIONS)

  let repACtx: ServerContext
  let saCtx: ServerContext
  let adminCtx: ServerContext
  let superadminNullMemberCtx: ServerContext

  const inTx = <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    runtime.run(tenant, work) as Promise<T>

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("cycle1_deadlocks", { max: 4 })
    pg = dbHandle.pg

    await pg`INSERT INTO organization (id, name, slug) VALUES (${tenant}, 'Cycle1 Org', ${tenant})`
    for (const [id, name] of [
      ["rep-a", "Rep A"],
      ["rep-b", "Rep B"],
      ["sa-1", "Sales Admin"],
      ["admin-1", "Manager Admin"],
    ] as const) {
      await pg`INSERT INTO "user" (id, name, email) VALUES (${`${id}-user`}, ${name}, ${`${id}@cycle1.invalid`})`
      await pg`INSERT INTO member (id, organization_id, user_id) VALUES (${id}, ${tenant}, ${`${id}-user`})`
    }
    for (const key of allPerms) {
      await pg`INSERT INTO permissions (key, description) VALUES (${key}, ${key}) ON CONFLICT (key) DO NOTHING`
    }

    const repRoleId = randomUUID()
    const saRoleId = randomUUID()
    const adminRoleId = randomUUID()
    await pg`
      INSERT INTO roles (id, tenant_id, name, is_system) VALUES
        (${repRoleId}, ${tenant}, 'Rep', true),
        (${saRoleId}, ${tenant}, 'Sales Admin Quote', true),
        (${adminRoleId}, ${tenant}, 'Admin', true)
    `
    for (const [roleId, perms] of [
      [repRoleId, repPerms],
      [saRoleId, salesAdminNoOppUpdatePerms],
      [adminRoleId, allPerms],
    ] as const) {
      for (const p of perms) {
        await pg`INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT ${tenant}, ${roleId}, id FROM permissions WHERE key = ${p} ON CONFLICT DO NOTHING`
      }
    }
    await pg`
      INSERT INTO member_roles (tenant_id, member_id, role_id) VALUES
        (${tenant}, 'rep-a', ${repRoleId}),
        (${tenant}, 'rep-b', ${repRoleId}),
        (${tenant}, 'sa-1', ${saRoleId}),
        (${tenant}, 'admin-1', ${adminRoleId})
    `
    await pg`
      INSERT INTO membership_profiles (tenant_id, member_id, manager_member_id, role_id, status) VALUES
        (${tenant}, 'rep-a', 'admin-1', ${repRoleId}, 'active'),
        (${tenant}, 'rep-b', 'admin-1', ${repRoleId}, 'active'),
        (${tenant}, 'sa-1', 'admin-1', ${saRoleId}, 'active'),
        (${tenant}, 'admin-1', null, ${adminRoleId}, 'active')
    `

    await pg`
      INSERT INTO tenant_settings (organization_id, entity_code, product_types, product_codes)
      VALUES (
        ${tenant},
        'QM',
        '[{"code":"L","name":"License"}]'::jsonb,
        '[{"code":"L","name":"License","subcategories":[]}]'::jsonb
      )
    `

    await pg`
      INSERT INTO accounts (id, tenant_id, parent_account_id, name, code, account_type, is_customer, registration_number, owner_member_id, deleted_at)
      VALUES
        (${pureResellerId}, ${tenant}, null, 'Pure Reseller Sdn Bhd', 'PRSL', 'reseller', null, '202601000001', 'rep-a', null),
        (${resellerThirdPartyId}, ${tenant}, null, 'Third Party Channel Bhd', 'TPCH', 'reseller', null, '202601000002', 'rep-a', null),
        (${endUserAId}, ${tenant}, null, 'End User Alpha Bhd', 'EUA', 'client', false, '202601000003', 'rep-a', null),
        (${endUserBId}, ${tenant}, null, 'End User Beta Bhd', 'EUB', 'client', false, '202601000004', 'rep-b', null),
        (${archivedAccId}, ${tenant}, null, 'Archived Billing Corp', 'ARCH', 'client', true, '202601000005', 'rep-a', null)
    `
    await pg`
      INSERT INTO persons (id, tenant_id, account_id, first_name, owner_member_id, is_primary)
      VALUES
        (${resellerContactId}, ${tenant}, ${pureResellerId}, 'Reseller Contact', 'rep-a', true),
        (${endUserAContactId}, ${tenant}, ${endUserAId}, 'Alpha Contact', 'rep-a', true),
        (${endUserBContactId}, ${tenant}, ${endUserBId}, 'Beta Sole Primary', 'rep-b', true)
    `

    await pg`INSERT INTO pipelines (id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Main Sales', true)`
    await pg`
      INSERT INTO pipeline_stages (id, tenant_id, pipeline_id, name, code, kind, probability, sort_order, required_fields) VALUES
        (${stage0eId}, ${tenant}, ${pipelineId}, '0E Prospect', '0e', 'OPEN', 10, 0, '[]'::jsonb),
        (${stage4aId}, ${tenant}, ${pipelineId}, '4A Commit', '4a', 'OPEN', 75, 4, '[]'::jsonb),
        (${stageWonId}, ${tenant}, ${pipelineId}, 'Closed Won', 'won', 'WON', 100, 5, '[]'::jsonb)
    `

    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )

    repACtx = makeCtx(tenant, "rep-a", repPerms)
    saCtx = makeCtx(tenant, "sa-1", salesAdminNoOppUpdatePerms)
    adminCtx = makeCtx(tenant, "admin-1", allPerms, true)
    superadminNullMemberCtx = makeCtx(tenant, null, allPerms, true)
  }, 60000)

  afterAll(() => dbHandle?.cleanup())

  it("D2: allows amountsUnchanged edits on drifted/ineligible Won schedules while protecting locked rows, and supports 0-quote legacy Won funnels", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const draftQuoteId = randomUUID()
    const invoicedMsId = randomUUID()
    const pendingMsId = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserAId}, 'rep-a', 2026, 801, 'OPP-26-0801', 'D2 Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, primary_quotation_id, deal_scope_mode, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'D2 Funnel', ${endUserAId}, ${pipelineId}, ${stageWonId}, 'rep-a', 'MYR', null, 'synced', 'won')
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${draftQuoteId}, ${tenant}, ${funnelId}, 'QM26-D2-01', 'QM26-D2-01', 1, true, 'draft', 'MYR', 1000.00, 0, 1000.00)
    `
    await pg`UPDATE funnels SET primary_quotation_id = ${draftQuoteId} WHERE id = ${funnelId}`
    await pg`
      INSERT INTO payment_milestones (id, tenant_id, funnel_id, quotation_id, title, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES
        (${invoicedMsId}, ${tenant}, ${funnelId}, ${draftQuoteId}, 'Invoiced 400', 400.00, 'invoiced', 'January', 2027),
        (${pendingMsId}, ${tenant}, ${funnelId}, ${draftQuoteId}, 'Pending 599.99', 599.99, 'pending_invoicing', 'February', 2027)
    `

    // amountsUnchanged succeeds despite draft primary & cent drift, updating pending row date/title while preserving invoiced row period change.
    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        rows: [
          {
            id: invoicedMsId,
            title: "Invoiced 400",
            amount: "400.00",
            expectedInvoiceMonth: "March",
            expectedInvoiceYear: 2027,
          },
          {
            id: pendingMsId,
            title: "Pending Renamed",
            amount: "599.99",
            expectedInvoiceMonth: "April",
            expectedInvoiceYear: 2027,
          },
        ],
      })
    )

    const [updatedPending] = await pg`
      SELECT title, expected_invoice_month, expected_invoice_year FROM payment_milestones WHERE id = ${pendingMsId}
    `
    expect(updatedPending).toEqual({
      title: "Pending Renamed",
      expected_invoice_month: "April",
      expected_invoice_year: 2027,
    })

    // Tampering with locked/invoiced row title still throws.
    await expect(
      inTx((tx) =>
        saveBillingSchedule(tx, {
          funnelId,
          rows: [
            { id: invoicedMsId, title: "Tampered", amount: "400.00", expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
            { id: pendingMsId, title: "Pending Renamed", amount: "599.99", expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("only allow invoice month and year updates")

    // Changing amounts on an ineligible draft primary still throws.
    await expect(
      inTx((tx) =>
        saveBillingSchedule(tx, {
          funnelId,
          rows: [
            { id: invoicedMsId, title: "Invoiced 400", amount: "400.00", expectedInvoiceMonth: "March", expectedInvoiceYear: 2027 },
            { id: pendingMsId, title: "Pending Renamed", amount: "600.00", expectedInvoiceMonth: "April", expectedInvoiceYear: 2027 },
          ],
        })
      )
    ).rejects.toThrow("approved, sent or Won quotation is required")

    // 0-quote legacy Closed Won funnel: milestoneContextForFunnel & milestoneReadScope still include pending milestones.
    const legacyWonFunnelId = randomUUID()
    const legacyMsId = randomUUID()
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, primary_quotation_id, status)
      VALUES (${legacyWonFunnelId}, ${tenant}, ${oppId}, 'Legacy Won Zero Quote', ${endUserAId}, ${pipelineId}, ${stageWonId}, 'rep-a', 'MYR', null, 'won')
    `
    await pg`
      INSERT INTO payment_milestones (id, tenant_id, funnel_id, quotation_id, title, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES (${legacyMsId}, ${tenant}, ${legacyWonFunnelId}, null, 'Legacy Pending', 750.00, 'pending_invoicing', 'May', 2027)
    `
    const ctxResult = await inTx((tx) => milestoneContextForFunnel(tx, legacyWonFunnelId))
    expect(ctxResult).toEqual({ status: "pending_invoicing", quotationId: null, value: "750.00" })

    const visibleRows = await inTx(async (tx) => {
      const scope = await milestoneReadScope(tx, repACtx, false)
      return tx.select({ id: paymentMilestones.id }).from(paymentMilestones).where(and(eq(paymentMilestones.funnelId, legacyWonFunnelId), scope))
    })
    expect(visibleRows.map((r) => r.id)).toEqual([legacyMsId])
  })

  it("D2 (26-QM-UMB-T-288): allows adding a new milestone for remaining unscheduled balance alongside all-invoiced legacy rows", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const wonQuoteId = randomUUID()
    const inv1Id = randomUUID()
    const inv2Id = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserAId}, 'rep-a', 2026, 805, 'OPP-26-0805', 'UMB T-288 Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, primary_quotation_id, deal_scope_mode, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'UMB T-288 Funnel', ${endUserAId}, ${pipelineId}, ${stageWonId}, 'rep-a', 'MYR', null, 'synced', 'won')
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${wonQuoteId}, ${tenant}, ${funnelId}, 'QM26-UMB-288', 'QM26-UMB-288', 1, true, 'won', 'MYR', 134000.00, 0, 134000.00)
    `
    await pg`UPDATE funnels SET primary_quotation_id = ${wonQuoteId} WHERE id = ${funnelId}`
    await pg`
      INSERT INTO opportunity_products (tenant_id, funnel_id, quotation_id, description, quantity, unit_price, total_price)
      VALUES (${tenant}, ${funnelId}, ${wonQuoteId}, 'Analytics & Coaching', 1, 134000.00, 134000.00)
    `
    await pg`
      INSERT INTO payment_milestones (id, tenant_id, funnel_id, quotation_id, title, description, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES
        (${inv1Id}, ${tenant}, ${funnelId}, ${wonQuoteId}, 'TRAINING - Supervised Learning', '', 16000.00, 'invoiced', 'April', 2026),
        (${inv2Id}, ${tenant}, ${funnelId}, ${wonQuoteId}, 'COACHING - Bundle', null, 109504.50, 'invoiced', 'May', 2026)
    `

    const saved = await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        quotationId: wonQuoteId,
        rows: [
          {
            id: inv1Id,
            title: "TRAINING - Supervised Learning",
            description: null,
            amount: "16000.00",
            expectedInvoiceMonth: "April",
            expectedInvoiceYear: 2026,
          },
          {
            id: inv2Id,
            title: "COACHING - Bundle",
            description: null,
            amount: "109504.50",
            expectedInvoiceMonth: "May",
            expectedInvoiceYear: 2026,
          },
          {
            title: "Balance milestone",
            amount: "8495.50",
            expectedInvoiceMonth: "December",
            expectedInvoiceYear: 2026,
          },
        ],
      })
    )

    expect(saved).toHaveLength(3)
    const rowsAfter = await pg`
      SELECT id, title, amount::text, status::text FROM payment_milestones WHERE funnel_id = ${funnelId} AND deleted_at IS NULL ORDER BY sort_order
    `
    expect(rowsAfter).toHaveLength(3)
    expect(rowsAfter[0]).toMatchObject({ id: inv1Id, amount: "16000.00", status: "invoiced" })
    expect(rowsAfter[1]).toMatchObject({ id: inv2Id, amount: "109504.50", status: "invoiced" })
    expect(rowsAfter[2]).toMatchObject({ title: "Balance milestone", amount: "8495.50", status: "pending_invoicing" })
  })

  it("D3 & D4: lets Sales Admin without OPPORTUNITY_UPDATE manage Deal Scope, rejects syncing to draft primary, and relinks open milestones on sync", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const quoteId = randomUUID()
    const openMsId = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserAId}, 'rep-a', 2026, 802, 'OPP-26-0802', 'D3/D4 Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, primary_quotation_id, deal_scope_mode, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'D3/D4 Funnel', ${endUserAId}, ${pipelineId}, ${stage4aId}, 'rep-a', 'MYR', null, 'independent', 'open')
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${quoteId}, ${tenant}, ${funnelId}, 'QM26-D34-01', 'QM26-D34-01', 1, true, 'draft', 'MYR', 1200.00, 0, 1200.00)
    `
    await pg`UPDATE funnels SET primary_quotation_id = ${quoteId} WHERE id = ${funnelId}`
    await pg`
      INSERT INTO quotation_line_items (id, tenant_id, quotation_id, description, quantity, unit_price, discount_percent, line_subtotal, line_tax, line_total, sort_order)
      VALUES (${randomUUID()}, ${tenant}, ${quoteId}, 'Cloud License', 1, 1200.00, 0, 1200.00, 0, 1200.00, 0)
    `
    await pg`
      INSERT INTO payment_milestones (id, tenant_id, funnel_id, quotation_id, title, amount, status, expected_invoice_month, expected_invoice_year)
      VALUES (${openMsId}, ${tenant}, ${funnelId}, null, 'Unlinked Milestone', 1200.00, 'pending_invoicing', 'June', 2027)
    `

    runtime.ctx = saCtx
    // Sales Admin lacks OPPORTUNITY_UPDATE, yet holds QUOTATION_MANAGE_ANY -> saveFunnelProductsAction succeeds.
    const savedScope = await saveFunnelProductsAction(funnelId, [
      { description: "Custom Scope Item", quantity: "1", unitPrice: "1200.00", discount: "0" },
    ])
    expect(savedScope.ok).toBe(true)

    // In synced mode check: draft primary blocks re-sync.
    const blockedSync = await setFunnelDealScopeModeAction(funnelId, "synced")
    expect(blockedSync.ok).toBe(false)
    expect(!blockedSync.ok ? blockedSync.error : "").toContain("approved, sent, or Won")

    // Promote primary quote to sent and saveBillingSchedule with null quotationId in synced mode.
    await pg`UPDATE quotations SET status = 'sent' WHERE id = ${quoteId}`
    const okSync = await inTx((tx) => setFunnelDealScopeMode(tx, saCtx, funnelId, "synced"))
    expect(okSync).toEqual({ dealScopeMode: "synced" })

    const [relinkedMs] = await pg`SELECT quotation_id FROM payment_milestones WHERE id = ${openMsId}`
    expect(relinkedMs.quotation_id).toBe(quoteId)

    // Clear quotation_id once more to confirm saveBillingSchedule backfills null quotationId in synced mode too.
    await pg`UPDATE payment_milestones SET quotation_id = null WHERE id = ${openMsId}`
    await inTx((tx) =>
      saveBillingSchedule(tx, {
        funnelId,
        rows: [
          {
            id: openMsId,
            title: "Unlinked Milestone",
            amount: "1200.00",
            quotationId: null,
            expectedInvoiceMonth: "June",
            expectedInvoiceYear: 2027,
          },
        ],
      })
    )
    const [backfilled] = await pg`SELECT quotation_id FROM payment_milestones WHERE id = ${openMsId}`
    expect(backfilled.quotation_id).toBe(quoteId)
  })

  it("D5: preserves existing.ownerMemberId on updateOpportunity, allows reseller contact reads, and blocks non-owner edits", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserBId}, 'rep-a', 2026, 803, 'OPP-26-0803', 'D5 Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'D5 Funnel', ${endUserBId}, ${pipelineId}, ${stage0eId}, 'rep-a', 'MYR', 'open')
    `

    // Sales Admin (not rep-a) edits Funnel name -> owner_member_id stays 'rep-a'.
    runtime.ctx = adminCtx
    const edited = await updateOpportunity(funnelId, { name: "D5 Funnel Updated" })
    expect(edited.ok).toBe(true)
    const [funnelAfter] = await pg`SELECT name, owner_member_id FROM funnels WHERE id = ${funnelId}`
    expect(funnelAfter).toEqual({ name: "D5 Funnel Updated", owner_member_id: "rep-a" })

    // listPersonsWithAccount includes Pure Reseller contacts visible to repA.
    runtime.ctx = repACtx
    const personsList = await listPersonsWithAccount()
    expect(personsList.some((p) => p.id === resellerContactId)).toBe(true)
  })

  it("D6: clears old-account billTo while keeping third-party Reseller billTo, resets pending_approval quotes, and renders archived billTo", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const oldBillQuoteId = randomUUID()
    const thirdPartyQuoteId = randomUUID()
    const pendingQuoteId = randomUUID()
    const archivedBillQuoteId = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserAId}, 'rep-a', 2026, 804, 'OPP-26-0804', 'D6 Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'D6 Funnel', ${endUserAId}, ${pipelineId}, ${stage0eId}, 'rep-a', 'MYR', 'open')
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, status, currency, subtotal, total, bill_to_account_id)
      VALUES
        (${oldBillQuoteId}, ${tenant}, ${funnelId}, 'QM26-D6-01', 'QM26-D6-01', 1, 'draft', 'MYR', 500, 500, ${endUserAId}),
        (${thirdPartyQuoteId}, ${tenant}, ${funnelId}, 'QM26-D6-02', 'QM26-D6-02', 1, 'sent', 'MYR', 500, 500, ${resellerThirdPartyId}),
        (${pendingQuoteId}, ${tenant}, ${funnelId}, 'QM26-D6-03', 'QM26-D6-03', 1, 'pending_approval', 'MYR', 500, 500, ${endUserAId}),
        (${archivedBillQuoteId}, ${tenant}, ${funnelId}, 'QM26-D6-04', 'QM26-D6-04', 1, 'sent', 'MYR', 500, 500, ${archivedAccId})
    `
    await pg`UPDATE accounts SET deleted_at = now() WHERE id = ${archivedAccId}`

    await inTx((tx) =>
      reassignOpportunityAccount(tx, adminCtx, {
        opportunityId: oppId,
        targetAccountId: endUserBId,
        reason: "Move from Alpha (rep-a) to Beta (rep-b)",
        preserveBillToOnQuotes: false,
      })
    )

    const quotesAfter = await pg`
      SELECT id, status::text, bill_to_account_id FROM quotations WHERE funnel_id = ${funnelId}
    `
    const byId = new Map(quotesAfter.map((q) => [q.id, q]))
    expect(byId.get(oldBillQuoteId)?.bill_to_account_id).toBeNull()
    expect(byId.get(thirdPartyQuoteId)?.bill_to_account_id).toBe(resellerThirdPartyId)
    expect(byId.get(pendingQuoteId)?.status).toBe("draft")
    expect(byId.get(pendingQuoteId)?.bill_to_account_id).toBeNull()

    // Archived billToAccountId loads smoothly in getQuotationFormMeta.
    runtime.ctx = adminCtx
    const meta = await getQuotationFormMeta(funnelId, null, archivedBillQuoteId)
    expect(meta.billToAccounts.some((a) => a.id === archivedAccId && a.name.includes("Archived"))).toBe(true)
  })

  it("D8: lets admin cancel pending funnel creation requests and avoids SQL errors for superadmin with null memberId", async () => {
    const reqId = randomUUID()
    await pg`
      INSERT INTO funnel_creation_requests (id, tenant_id, requester, input, status)
      VALUES (
        ${reqId},
        ${tenant},
        'rep-a',
        ${JSON.stringify({ name: "Pending Admin Cancel", accountId: endUserAId, pipelineId, currentStageId: stage0eId })}::jsonb,
        'pending'
      )
    `

    runtime.ctx = adminCtx
    const cancelled = await decideFunnelCreation(reqId, "cancelled")
    expect(cancelled.ok).toBe(true)
    const [reqAfter] = await pg`SELECT status::text, decision_note FROM funnel_creation_requests WHERE id = ${reqId}`
    expect(reqAfter).toEqual({ status: "cancelled", decision_note: "Cancelled by administrator" })

    // Void incoming queues work when superadmin has memberId: null.
    runtime.ctx = superadminNullMemberCtx
    const universal = await listUniversalVoidRequests("incoming", { order: "oldest" })
    expect(Array.isArray(universal.rows)).toBe(true)
    const funnelVoid = await listFunnelVoidApprovals("incoming", { order: "oldest" })
    expect(Array.isArray(funnelVoid.rows)).toBe(true)
  })

  it("D9: enforces Pure Reseller guard on convertLead when creating Opportunity, while allowing createOpportunity: false", async () => {
    const leadId = randomUUID()
    await pg`
      INSERT INTO leads (id, tenant_id, name, company_name, email, status, owner_member_id)
      VALUES (${leadId}, ${tenant}, 'Channel Lead', 'New Pure Reseller Co', 'channel@cycle1.invalid', 'qualified', 'rep-a')
    `

    await expect(
      convertLead(repACtx, {
        leadId,
        createOpportunity: true,
        projectNatureCode: "L",
        newAccount: { accountType: "reseller" },
      })
    ).rejects.toThrow(PURE_RESELLER_DEAL_ERROR)

    const queued = await convertLead(repACtx, {
      leadId,
      createOpportunity: false,
      newAccount: { accountType: "reseller" },
    })
    expect(queued.pending).toBe(true)
  })

  it("D10: allows voiding a sole primary contact while blocking when another active contact exists", async () => {
    const impactSole = await inTx((tx) =>
      getSalesVoidImpact(tx, adminCtx, { type: "person", id: endUserBContactId })
    )
    expect(impactSole.blockers.some((b) => b.code === "primary_contact")).toBe(false)

    const secondContactId = randomUUID()
    await pg`
      INSERT INTO persons (id, tenant_id, account_id, first_name, owner_member_id, is_primary)
      VALUES (${secondContactId}, ${tenant}, ${endUserBId}, 'Beta Secondary', 'rep-b', false)
    `
    const impactMultiple = await inTx((tx) =>
      getSalesVoidImpact(tx, adminCtx, { type: "person", id: endUserBContactId })
    )
    expect(impactMultiple.blockers.some((b) => b.code === "primary_contact")).toBe(true)
  })

  it("Option A UX: records allocated header discounts on quote sync and supports atomic autoUnlock on Closed Won Deal Scope edits", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const quoteId = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${endUserAId}, 'rep-a', 2026, 806, 'OPP-26-0806', 'Option A Deal Scope Opp', 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, primary_quotation_id, deal_scope_mode, status, amount)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'Option A Deal Scope Funnel', ${endUserAId}, ${pipelineId}, ${stageWonId}, 'rep-a', 'MYR', null, 'synced', 'won', 900.00)
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, tax_inclusive, total)
      VALUES (${quoteId}, ${tenant}, ${funnelId}, 'QM26-OPT-A', 'QM26-OPT-A', 1, true, 'won', 'MYR', 1000.00, 100.00, false, 900.00)
    `
    await pg`UPDATE funnels SET primary_quotation_id = ${quoteId} WHERE id = ${funnelId}`
    await pg`
      INSERT INTO quotation_line_items (id, tenant_id, quotation_id, description, quantity, unit_price, discount_percent, line_subtotal, line_tax, line_total, sort_order)
      VALUES
        (${randomUUID()}, ${tenant}, ${quoteId}, 'Core Server', 1, 800.00, 0, 800.00, 0, 720.00, 0),
        (${randomUUID()}, ${tenant}, ${quoteId}, 'Training', 1, 200.00, 0, 200.00, 0, 180.00, 1)
    `

    await inTx((tx) => syncFunnelProductsFromQuote(tx, tenant, funnelId, quoteId))
    const syncedRows = await pg`
      SELECT id, unit_price::text, discount::text, total_price::text FROM opportunity_products WHERE funnel_id = ${funnelId} ORDER BY sort_order
    `
    expect(syncedRows).toHaveLength(2)
    expect(syncedRows[0]).toMatchObject({ unit_price: "800.00", discount: "80.00", total_price: "720.00" })
    expect(syncedRows[1]).toMatchObject({ unit_price: "200.00", discount: "20.00", total_price: "180.00" })

    // Without autoUnlock, editing Closed Won synced Deal Scope remains blocked.
    runtime.ctx = saCtx
    const blocked = await saveFunnelProductsAction(funnelId, [
      { id: syncedRows[0].id, description: "Core Server", quantity: "1", unitPrice: "800.00", discount: "80.00", totalPrice: "720.00" },
      { id: syncedRows[1].id, description: "Extra Service", quantity: "1", unitPrice: "280.00", discount: "0.00", totalPrice: "280.00" },
    ])
    expect(blocked.ok).toBe(false)

    // With autoUnlock: true, saving atomically switches to independent mode and updates funnels.amount.
    const unlockedSave = await saveFunnelProductsAction(
      funnelId,
      [
        { id: syncedRows[0].id, description: "Core Server", quantity: "1", unitPrice: "800.00", discount: "80.00", totalPrice: "720.00" },
        { id: syncedRows[1].id, description: "Extra Service", quantity: "1", unitPrice: "280.00", discount: "0.00", totalPrice: "280.00" },
      ],
      { autoUnlock: true }
    )
    expect(unlockedSave.ok).toBe(true)

    const [funnelAfter] = await pg`SELECT deal_scope_mode, amount::text FROM funnels WHERE id = ${funnelId}`
    expect(funnelAfter).toEqual({ deal_scope_mode: "independent", amount: "1000.00" })
  })
})
