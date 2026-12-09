import { randomUUID } from "node:crypto"
import { drizzle } from "drizzle-orm/postgres-js"
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS, ROLE_TEMPLATES } from "@/lib/permissions"
import { PURE_RESELLER_DEAL_ERROR } from "@/lib/account-kind"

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

import { createOpportunity, updateOpportunity } from "@/app/(app)/funnel/actions"
import {
  getOpportunityReassignImpactAction,
  reassignOpportunityAccountAction,
} from "@/app/(app)/opportunities/actions"
import { createQuotation, approveQuotation, submitQuotationForApproval, sendQuotation } from "@/app/(app)/quotations/actions"
import {
  getOpportunityReassignImpact,
  reassignOpportunityAccount,
} from "@/server/services/opportunity-account-reassign"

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

describe.skipIf(!url)("Reseller guardrail, Funnel account lock & Opportunity End-User reassignment (PostgreSQL)", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]

  const tenant = randomUUID()
  const pureResellerId = randomUUID()
  const resellerSubId = randomUUID()
  const resellerClientId = randomUUID()
  const endUserId = randomUUID()
  const endUserContactId = randomUUID()
  const resellerContactId = randomUUID()
  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stage4aId = randomUUID()

  const repPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Rep")!.permissions as readonly string[]),
  ]
  const salesAdminPerms = [
    ...(ROLE_TEMPLATES.find((r) => r.name === "Sales Admin")!.permissions as readonly string[]),
  ]
  const allPerms = Object.values(PERMISSIONS)

  let repACtx: ServerContext
  let saCtx: ServerContext
  let adminCtx: ServerContext

  const inTx = <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    runtime.run(tenant, work) as Promise<T>

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("opp_reassign", { max: 4 })
    pg = dbHandle.pg

    await pg`INSERT INTO organization (id, name, slug) VALUES (${tenant}, 'Reassign Org', ${tenant})`
    for (const [id, name] of [
      ["rep-a", "Rep A"],
      ["rep-b", "Rep B"],
      ["sa-1", "Sales Admin"],
      ["admin-1", "Owner Admin"],
    ] as const) {
      await pg`INSERT INTO "user" (id, name, email) VALUES (${`${id}-user`}, ${name}, ${`${id}@reassign.invalid`})`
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
        (${saRoleId}, ${tenant}, 'Sales Admin', true),
        (${adminRoleId}, ${tenant}, 'Admin', true)
    `
    for (const [roleId, perms] of [
      [repRoleId, repPerms],
      [saRoleId, salesAdminPerms],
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
        (${tenant}, 'sa-1', null, ${saRoleId}, 'active'),
        (${tenant}, 'admin-1', null, ${adminRoleId}, 'active')
    `

    await pg`
      INSERT INTO tenant_settings (organization_id, entity_code, product_types, product_codes)
      VALUES (${tenant}, 'QM', '[{"code":"L","name":"License"}]'::jsonb, '[{"code":"L","name":"License","subcategories":[]}]'::jsonb)
    `

    await pg`
      INSERT INTO accounts (id, tenant_id, parent_account_id, name, code, account_type, is_customer, owner_member_id)
      VALUES
        (${pureResellerId}, ${tenant}, null, 'Pure Reseller Sdn Bhd', 'RSLR', 'reseller', null, 'rep-a'),
        (${resellerSubId}, ${tenant}, ${pureResellerId}, 'Reseller Branch', 'RBR', 'client', false, 'rep-a'),
        (${resellerClientId}, ${tenant}, null, 'NTT DATA Malaysia', 'NTT', 'reseller', true, 'rep-a'),
        (${endUserId}, ${tenant}, null, 'Actual End User Bhd', 'ENDU', 'client', false, 'rep-b')
    `
    await pg`
      INSERT INTO persons (id, tenant_id, account_id, first_name, owner_member_id)
      VALUES
        (${resellerContactId}, ${tenant}, ${pureResellerId}, 'Reseller PIC', 'rep-a'),
        (${endUserContactId}, ${tenant}, ${endUserId}, 'End User PIC', 'rep-b')
    `

    await pg`INSERT INTO pipelines (id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Main Sales', true)`
    await pg`
      INSERT INTO pipeline_stages (id, tenant_id, pipeline_id, name, code, kind, probability, sort_order, required_fields) VALUES
        (${stage0eId}, ${tenant}, ${pipelineId}, '0E Prospect', '0e', 'OPEN', 10, 0, '[]'::jsonb),
        (${stage4aId}, ${tenant}, ${pipelineId}, '4A Commit', '4a', 'OPEN', 75, 4, '[]'::jsonb)
    `

    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )

    repACtx = makeCtx(tenant, "rep-a", repPerms)
    saCtx = makeCtx(tenant, "sa-1", salesAdminPerms)
    adminCtx = makeCtx(tenant, "admin-1", allPerms, true)
  }, 60000)

  afterAll(() => dbHandle?.cleanup())

  it("blocks pure Reseller on createOpportunity, allows Reseller + Client, and locks Funnel accountId changes", async () => {
    runtime.ctx = saCtx
    const blocked = await createOpportunity({
      name: "Should Block Pure Reseller",
      accountId: pureResellerId,
      pipelineId,
      currentStageId: stage0eId,
      currency: "MYR",
      projectNatureCode: "L",
    })
    expect(blocked.ok).toBe(false)
    expect(!blocked.ok ? blocked.error : "").toBe(PURE_RESELLER_DEAL_ERROR)

    const allowedHybrid = await createOpportunity({
      name: "NTT Direct Buy",
      accountId: resellerClientId,
      pipelineId,
      currentStageId: stage0eId,
      currency: "MYR",
      projectNatureCode: "L",
    })
    expect(allowedHybrid.ok).toBe(true)
    if (allowedHybrid.ok) {
      expect(allowedHybrid.data.pending).toBe(true)
    }

    // Admin creates a real End User funnel directly and verifies direct Funnel accountId mutation is blocked.
    runtime.ctx = adminCtx
    const normalRes = await createOpportunity({
      name: "End User Deal",
      accountId: endUserId,
      pipelineId,
      currentStageId: stage0eId,
      currency: "MYR",
      projectNatureCode: "L",
    })
    if (!normalRes.ok) throw new Error(normalRes.error)
    expect(normalRes.data.pending).toBe(false)
    const editBlocked = await updateOpportunity(normalRes.data.id, {
      accountId: resellerClientId,
    })
    expect(editBlocked.ok).toBe(false)
    expect(!editBlocked.ok ? editBlocked.error : "").toContain("End customer cannot be changed on a Funnel directly")
  })

  it("reassigns a Reseller-created Opportunity + Funnels atomically to End User while keeping Bill To = Reseller & sent quote numbers", async () => {
    const oppId = randomUUID()
    const funnel1Id = randomUUID()
    const funnel2Id = randomUUID()

    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, primary_person_id, owner_contact_id, power_sponsor_contact_id, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${pureResellerId}, 'rep-a', 2026, 701, 'OPP-26-0701', 'Reseller Mistake Opp', ${resellerContactId}, ${resellerContactId}, ${resellerContactId}, 'L', '["L"]'::jsonb)
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, primary_person_id, pipeline_id, current_stage_id, owner_member_id, currency, project_natures, product_type_code, status)
      VALUES
        (${funnel1Id}, ${tenant}, ${oppId}, 'Phase 1', ${pureResellerId}, ${resellerContactId}, ${pipelineId}, ${stage0eId}, 'rep-a', 'MYR', '["L"]'::jsonb, 'L', 'won'),
        (${funnel2Id}, ${tenant}, ${oppId}, 'Phase 2', ${pureResellerId}, ${resellerContactId}, ${pipelineId}, ${stage0eId}, 'rep-a', 'MYR', '["L"]'::jsonb, 'L', 'open')
    `

    // Pending stage approval request under old owner rep-a should be cancelled on owner change.
    const reqId = randomUUID()
    await pg`
      INSERT INTO stage_approval_requests (id, tenant_id, funnel_id, requester_member_id, from_stage_id, target_stage_id, reason, status)
      VALUES (${reqId}, ${tenant}, ${funnel2Id}, 'rep-a', ${stage0eId}, ${stage4aId}, 'Need 4a', 'pending')
    `

    // Create & Send quotation under Funnel 1 with bill_to_account_id = NULL (legacy) + line item referencing resellerSubId.
    runtime.ctx = saCtx
    const createdQuote = await createQuotation({
      funnelId: funnel1Id,
      taxSettingId: null,
      validUntil: null,
      notes: null,
      billToAccountId: null,
      attentionContactId: resellerContactId,
      lines: [
        {
          accountId: resellerSubId,
          description: "Annual Subscription",
          quantity: "1",
          unitPrice: "5000.00",
          discountAmount: "0",
        },
      ],
    })
    if (!createdQuote.ok) throw new Error(createdQuote.error)
    const submit = await submitQuotationForApproval(createdQuote.data.id)
    if (!submit.ok) throw new Error(submit.error)
    if (submit.data.status !== "approved") {
      const app = await approveQuotation(createdQuote.data.id)
      if (!app.ok) throw new Error(app.error)
    }
    const sent = await sendQuotation(createdQuote.data.id)
    if (!sent.ok) throw new Error(sent.error)
    const [{ quote_number: originalQuoteNumber }] = await pg`SELECT quote_number FROM quotations WHERE id = ${createdQuote.data.id}`

    // Also insert one legacy quotation on Funnel 2 with bill_to_account_id = NULL.
    const legacyQuoteId = randomUUID()
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, status, currency, subtotal, total, bill_to_account_id)
      VALUES (${legacyQuoteId}, ${tenant}, ${funnel2Id}, 'Q26-9999', 'Q26-9999', 1, 'draft', 'MYR', 1000.00, 1000.00, null)
    `

    // Stale reseller subaccount references in opportunity_products and payment_milestones.
    await pg`
      INSERT INTO opportunity_products (tenant_id, funnel_id, account_id, description, quantity, unit_price, total_price)
      VALUES (${tenant}, ${funnel1Id}, ${resellerSubId}, 'Annual Subscription', 1, 5000.00, 5000.00)
    `
    await pg`
      INSERT INTO payment_milestones (tenant_id, funnel_id, quotation_id, account_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${funnel1Id}, ${createdQuote.data.id}, ${resellerSubId}, '100% Delivery', 5000.00, 'January', 2027)
    `

    // Regular Rep cannot inspect impact or reassign.
    await expect(
      inTx((tx) => getOpportunityReassignImpact(tx, repACtx, oppId))
    ).rejects.toThrow("FORBIDDEN")
    runtime.ctx = repACtx
    const repActionRes = await getOpportunityReassignImpactAction(oppId)
    expect(repActionRes.ok).toBe(false)

    runtime.ctx = saCtx
    // Pure Reseller destination is rejected.
    await expect(
      inTx((tx) =>
        reassignOpportunityAccount(tx, saCtx, {
          opportunityId: oppId,
          targetAccountId: pureResellerId,
          reason: "Same pure reseller",
        })
      )
    ).rejects.toThrow("Choose a different End User Account")

    // Reassign to Actual End User Bhd via Sales Admin server actions (Sales Admin holds records.manage_all + opportunity.view).
    const impactRes = await getOpportunityReassignImpactAction(oppId)
    if (!impactRes.ok) throw new Error(impactRes.error)
    expect(impactRes.data).toMatchObject({
      currentAccountId: pureResellerId,
      currentAccountIsReseller: true,
      funnelCount: 2,
      quotationCount: 2,
      quotesMissingBillToCount: 1,
      blockers: [],
      requiresProjectCodeAck: false,
    })

    const actionRes = await reassignOpportunityAccountAction({
      opportunityId: oppId,
      targetAccountId: endUserId,
      reason: "Manual quotes keyed under Reseller instead of End User",
      preserveBillToOnQuotes: true,
    })
    if (!actionRes.ok) throw new Error(actionRes.error)
    expect(actionRes.data).toEqual({
      opportunityId: oppId,
      oldAccountId: pureResellerId,
      newAccountId: endUserId,
      newOwnerMemberId: "rep-b",
      funnelsUpdated: 2,
      quotesPreservedBillTo: 1,
      staleSubaccountLinksCleared: 3,
    })

    const [oppAfter] = await pg`
      SELECT account_id, owner_member_id, primary_person_id, owner_contact_id, power_sponsor_contact_id
      FROM opportunities WHERE id = ${oppId}
    `
    expect(oppAfter).toEqual({
      account_id: endUserId,
      owner_member_id: "rep-b",
      primary_person_id: null,
      owner_contact_id: null,
      power_sponsor_contact_id: null,
    })

    const funnelsAfter = await pg`
      SELECT account_id, owner_member_id, primary_person_id
      FROM funnels WHERE opportunity_id = ${oppId}
    `
    expect(funnelsAfter).toHaveLength(2)
    for (const f of funnelsAfter) {
      expect(f).toEqual({ account_id: endUserId, owner_member_id: "rep-b", primary_person_id: null })
    }

    const [quoteAfter] = await pg`
      SELECT quote_number, status::text, bill_to_account_id
      FROM quotations WHERE id = ${createdQuote.data.id}
    `
    expect(quoteAfter).toEqual({
      quote_number: originalQuoteNumber,
      status: "sent",
      bill_to_account_id: pureResellerId,
    })

    const [legacyQuoteAfter] = await pg`
      SELECT quote_number, status::text, bill_to_account_id
      FROM quotations WHERE id = ${legacyQuoteId}
    `
    expect(legacyQuoteAfter).toEqual({
      quote_number: "Q26-9999",
      status: "draft",
      bill_to_account_id: pureResellerId,
    })

    const [reqAfter] = await pg`SELECT status::text FROM stage_approval_requests WHERE id = ${reqId}`
    expect(reqAfter.status).toBe("cancelled")

    const [endUserAfter] = await pg`SELECT is_customer FROM accounts WHERE id = ${endUserId}`
    expect(endUserAfter.is_customer).toBe(true)

    const [auditRow] = await pg`
      SELECT action, entity_id, metadata FROM audit_log
      WHERE tenant_id = ${tenant} AND entity_id = ${oppId} AND action = 'opportunity.account_reassigned'
    `
    expect(auditRow.action).toBe("opportunity.account_reassigned")
    expect(auditRow.metadata).toMatchObject({
      reason: "Manual quotes keyed under Reseller instead of End User",
      funnelsUpdated: 2,
      quotesPreservedBillTo: 1,
      staleSubaccountLinksCleared: 3,
    })
  })

  it("blocks reassignment on linked delivery projects and enforces Project Code acknowledgment", async () => {
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const endUser2 = randomUUID()

    await pg`
      INSERT INTO accounts (id, tenant_id, name, account_type, is_customer, owner_member_id)
      VALUES (${endUser2}, ${tenant}, 'Second End User', 'client', true, 'rep-a')
    `
    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name)
      VALUES (${oppId}, ${tenant}, ${pureResellerId}, 'rep-a', 2026, 702, 'OPP-26-0702', 'Coded Reseller Opp')
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, project_code, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'Coded Funnel', ${pureResellerId}, ${pipelineId}, ${stage4aId}, 'rep-a', 'MYR', '26-QM-RSLR-L-001', 'open')
    `

    // Sales Admin without PROJECT_CODE_RENAME is blocked by existing Project Code.
    const impactSa = await inTx((tx) => getOpportunityReassignImpact(tx, saCtx, oppId))
    expect(impactSa.blockers.map((b) => b.code)).toEqual(["project_code"])

    // Admin with PROJECT_CODE_RENAME sees requiresProjectCodeAck and succeeds once acknowledged.
    const impactAdmin = await inTx((tx) => getOpportunityReassignImpact(tx, adminCtx, oppId))
    expect(impactAdmin.blockers).toEqual([])
    expect(impactAdmin.requiresProjectCodeAck).toBe(true)

    await expect(
      inTx((tx) =>
        reassignOpportunityAccount(tx, adminCtx, {
          opportunityId: oppId,
          targetAccountId: endUser2,
          reason: "Forgot ack",
          acknowledgeProjectCode: false,
        })
      )
    ).rejects.toThrow("Acknowledge the existing Project Code")

    // Linked project blocks even Admin until resolved.
    const projectId = randomUUID()
    await pg`
      INSERT INTO projects (id, tenant_id, project_code, name, account_id, funnel_id, owner_member_id)
      VALUES (${projectId}, ${tenant}, '26-QM-RSLR-L-001', 'Linked Project', ${pureResellerId}, ${funnelId}, 'rep-a')
    `
    const blockedByProject = await inTx((tx) => getOpportunityReassignImpact(tx, adminCtx, oppId))
    expect(blockedByProject.blockers.map((b) => b.code)).toContain("linked_project")

    // Soft-delete project then complete reassignment with ack.
    await pg`UPDATE projects SET deleted_at = now() WHERE id = ${projectId}`
    const ok = await inTx((tx) =>
      reassignOpportunityAccount(tx, adminCtx, {
        opportunityId: oppId,
        targetAccountId: endUser2,
        reason: "Project cleared, move to End User",
        acknowledgeProjectCode: true,
      })
    )
    expect(ok.newAccountId).toBe(endUser2)
  })

  it("handles live Opportunities on soft-deleted accounts cleanly without broken Bill To backfills (CCOPP pattern)", async () => {
    const deletedResellerId = randomUUID()
    const oppId = randomUUID()
    const funnelId = randomUUID()
    const quoteId = randomUUID()

    await pg`
      INSERT INTO accounts (id, tenant_id, name, code, account_type, is_customer, owner_member_id)
      VALUES (${deletedResellerId}, ${tenant}, 'Deleted NTT Account', 'DNTT', 'reseller', null, 'rep-a')
    `
    await pg`
      INSERT INTO opportunities (id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name)
      VALUES (${oppId}, ${tenant}, ${deletedResellerId}, 'rep-a', 2026, 703, 'OPP-26-0703', 'Deleted Account Opp')
    `
    await pg`
      INSERT INTO funnels (id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status)
      VALUES (${funnelId}, ${tenant}, ${oppId}, 'Orphan Account Funnel', ${deletedResellerId}, ${pipelineId}, ${stage0eId}, 'rep-a', 'MYR', 'won')
    `
    await pg`
      INSERT INTO quotations (id, tenant_id, funnel_id, quote_number, series_key, version, status, currency, subtotal, total, bill_to_account_id)
      VALUES (${quoteId}, ${tenant}, ${funnelId}, 'Q26-8888', 'Q26-8888', 1, 'draft', 'MYR', 1000.00, 1000.00, null)
    `
    // Soft-delete the account AFTER the Opportunity/Funnel/Quotation exist (mirrors CCOPP-2026-0006 in prod).
    await pg`UPDATE accounts SET deleted_at = now() WHERE id = ${deletedResellerId}`

    runtime.ctx = saCtx
    const impactRes = await getOpportunityReassignImpactAction(oppId)
    if (!impactRes.ok) throw new Error(impactRes.error)
    expect(impactRes.data).toMatchObject({
      currentAccountId: deletedResellerId,
      currentAccountIsReseller: true,
      currentAccountInactive: true,
      quotesMissingBillToCount: 1,
      blockers: [],
    })

    // Refuses to backfill Bill To onto the deleted account.
    const badRes = await reassignOpportunityAccountAction({
      opportunityId: oppId,
      targetAccountId: endUserId,
      reason: "Try preserving deleted Bill To",
      preserveBillToOnQuotes: true,
    })
    expect(badRes.ok).toBe(false)
    expect(!badRes.ok ? badRes.error : "").toContain("archived or deleted account")

    // Reassignment with preserveBillToOnQuotes: false cleanly repairs the Opportunity & Funnel.
    const okRes = await reassignOpportunityAccountAction({
      opportunityId: oppId,
      targetAccountId: endUserId,
      reason: "Move off soft-deleted NTT account to active End User",
      preserveBillToOnQuotes: false,
    })
    if (!okRes.ok) throw new Error(okRes.error)
    expect(okRes.data).toMatchObject({
      opportunityId: oppId,
      oldAccountId: deletedResellerId,
      newAccountId: endUserId,
      quotesPreservedBillTo: 0,
      funnelsUpdated: 1,
    })

    const [quoteAfter] = await pg`SELECT bill_to_account_id FROM quotations WHERE id = ${quoteId}`
    expect(quoteAfter.bill_to_account_id).toBeNull()
  })
})
