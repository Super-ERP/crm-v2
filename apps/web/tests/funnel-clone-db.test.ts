import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { and, eq, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import {
  attachments,
  funnels,
  opportunityProducts,
  paymentMilestones,
  quotations,
} from "@/db/schema"

const routeMock = vi.hoisted(() => ({ direct: true, approverMemberId: null as string | null }))
const runtime = vi.hoisted(() => ({ tx: null as unknown as Tx, ctx: null as unknown as ServerContext, run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) => work(runtime.tx, runtime.ctx),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false, projects: false }),
  requireEntitledModule: vi.fn(),
}))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/server/services/tenant-currency", () => ({
  tenantCurrencyForRecord: async (_tx: unknown, _tenant: string, req?: string | null, fallback?: string | null) =>
    req || fallback || "MYR",
}))
vi.mock("@/server/services/approval-routing", async (orig) => ({
  ...(await orig<typeof import("@/server/services/approval-routing")>()),
  findManagerApprover: async () => routeMock.approverMemberId,
  requireManagerApprover: async () => routeMock.approverMemberId ?? "mgr",
  resolveApprovalRoute: async () => ({ direct: routeMock.direct, approverMemberId: routeMock.approverMemberId }),
}))

import {
  cloneFunnel,
  decideFunnelCreation,
  getCloneFunnelPrefill,
} from "@/app/(app)/funnel/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("JIE-19 clone funnel under same opportunity in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenant = randomUUID()
  const accountId = randomUUID()
  const deletedContactId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stageWonId = randomUUID()
  const sourceFunnelId = randomUUID()
  const sourceQuoteId = randomUUID()

  const repCtx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: false,
    permissions: new Set(["opportunity.view", "opportunity.create", "stage.advance_approve"]),
    can: (p: string) => p !== "records.manage_all" && p !== "records.view_all",
  } as unknown as ServerContext

  const mgrCtx: ServerContext = {
    tenantId: tenant,
    memberId: "mgr",
    userId: "mgr-user",
    isSuperadmin: false,
    permissions: new Set(["opportunity.view", "opportunity.create", "stage.advance_approve"]),
    can: (p: string) => p !== "records.manage_all" && p !== "records.view_all",
  } as unknown as ServerContext

  const strangerCtx: ServerContext = {
    tenantId: tenant,
    memberId: "stranger",
    userId: "stranger-user",
    isSuperadmin: false,
    permissions: new Set(["opportunity.view", "opportunity.create"]),
    can: () => false,
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_clone_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Clone Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@c.invalid'), ('mgr-user', 'Mgr', 'mgr@c.invalid'), ('stranger-user', 'Other', 'other@c.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user'), ('mgr', ${tenant}, 'mgr-user'), ('stranger', ${tenant}, 'stranger-user')`
    const repRoleId = randomUUID()
    await pg`INSERT INTO roles(id, tenant_id, name) VALUES (${repRoleId}, ${tenant}, 'Sales Rep')`
    await pg`INSERT INTO permissions(key, description) VALUES ('opportunity.create', 'Create funnel') ON CONFLICT(key) DO NOTHING`
    await pg`INSERT INTO role_permissions(tenant_id, role_id, permission_id)
      SELECT ${tenant}, ${repRoleId}, id FROM permissions WHERE key = 'opportunity.create'`
    await pg`INSERT INTO membership_profiles(tenant_id, member_id, manager_member_id, role_id) VALUES (${tenant}, 'rep', 'mgr', ${repRoleId})`
    await pg`INSERT INTO tenant_settings(organization_id, entity_code, product_types, currencies, default_currency, custom_funnel_fields)
      VALUES (${tenant}, 'QM', '[{"code":"L","name":"License"},{"code":"PS","name":"Professional Services"}]', '["MYR","USD"]'::jsonb, 'MYR', '[{"key":"cf_region","label":"Region","type":"text","requiredAtStages":[]}]')`

    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency)
      VALUES (${accountId}, ${tenant}, 'Acme Bhd', 'ACME', 'rep', 'MYR')`
    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, owner_member_id)
      VALUES (${deletedContactId}, ${tenant}, ${accountId}, 'Gone', 'rep')`

    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, probability, sort_order) VALUES
      (${stage0eId}, ${tenant}, ${pipelineId}, '0E Prospect', '0e', 'OPEN', 10, 0),
      (${stageWonId}, ${tenant}, ${pipelineId}, 'Won', 'won', 'WON', 100, 5)`

    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${accountId}, 'rep', 2026, 1, 'OPP-CLONE', 'MYR', 'Master Pursuit')`

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, primary_person_id, pipeline_id, current_stage_id, owner_member_id, project_code, amount, estimated_amount, recognized_percent, description, project_year, is_renewal, currency, status, product_type_code, project_natures, expected_close_date, custom_fields)
      VALUES (${sourceFunnelId}, ${tenant}, ${oppId}, 'Original Renewal', ${accountId}, ${deletedContactId}, ${pipelineId}, ${stageWonId}, 'rep', '26-QM-ACME-L-001', 5000, 5000, 80, 'Original notes', 2026, true, 'MYR', 'won', 'L', '["L"]', '2026-12-31', '{"cf_region":"APAC"}')`
    await pg`UPDATE persons SET deleted_at = now() WHERE id = ${deletedContactId}`

    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, total)
      VALUES (${sourceQuoteId}, ${tenant}, ${sourceFunnelId}, 'Q-CLONE-1', 'SCL', 1, true, 'accepted', 'MYR', 5000, 0, 5000)`
    await pg`INSERT INTO opportunity_products(tenant_id, funnel_id, description, quantity, unit_price, discount, total_price)
      VALUES (${tenant}, ${sourceFunnelId}, 'License pack', 1, 5000, 0, 5000)`
    await pg`INSERT INTO payment_milestones(tenant_id, funnel_id, quotation_id, title, amount, expected_invoice_month, expected_invoice_year)
      VALUES (${tenant}, ${sourceFunnelId}, ${sourceQuoteId}, '100%', 5000, 'January', 2027)`
    await pg`INSERT INTO attachments(tenant_id, attachable_type, attachable_id, file_name, content_type, byte_size, storage_key)
      VALUES (${tenant}, 'opportunity', ${sourceFunnelId}, 'sow.pdf', 'application/pdf', 120, 'k1')`

    runtime.ctx = repCtx
    runtime.run.mockImplementation(async (_tenant: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        runtime.tx = tx as unknown as Tx
        return work(runtime.tx)
      })
    )
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("prefills cleanly, clones at 0e without copying downstream artifacts, and honors approval routing & access scope", async () => {
    const db = drizzle(pg)
    await db.transaction(async (tx) => {
      runtime.tx = tx as unknown as Tx

      // 1. Access scope blocks stranger
      runtime.ctx = strangerCtx
      const deniedPrefill = await getCloneFunnelPrefill(sourceFunnelId)
      expect(deniedPrefill.ok).toBe(false)

      // 2. Prefill clears inactive contact, estimate, and close date while keeping editable metadata
      runtime.ctx = repCtx
      const prefillRes = await getCloneFunnelPrefill(sourceFunnelId)
      expect(prefillRes.ok).toBe(true)
      if (!prefillRes.ok) throw new Error(prefillRes.error)
      expect(prefillRes.data.prefill).toMatchObject({
        sourceFunnelId,
        opportunityId: oppId,
        name: "Original Renewal (Copy)",
        projectNatures: ["L"],
        currency: "MYR",
        primaryPersonId: "",
        projectYear: "2026",
        isRenewal: true,
        recognizedPercent: "80.00",
        description: "Original notes",
        customFields: { cf_region: "APAC" },
        estimatedAmount: "",
        expectedCloseDate: "",
      })

      // 3. Direct clone creates new funnel at 0e under same opportunity with zero copied quotes/products/milestones/attachments
      routeMock.direct = true
      routeMock.approverMemberId = null
      const directRes = await cloneFunnel(sourceFunnelId, {
        name: "Phase 2 Expansion",
        projectNatures: ["PS"],
        projectNatureCode: "PS",
        currency: "USD",
        projectYear: 2027,
        isRenewal: false,
        recognizedPercent: "100",
        description: "New scope",
        customFields: { cf_region: "SEA" },
      })
      expect(directRes.ok).toBe(true)
      if (!directRes.ok) throw new Error(directRes.error)
      expect(directRes.data.pending).toBe(false)
      const clonedId = directRes.data.id

      const [cloned] = await tx.select().from(funnels).where(eq(funnels.id, clonedId))
      expect(cloned).toMatchObject({
        opportunityId: oppId,
        name: "Phase 2 Expansion",
        currentStageId: stage0eId,
        projectNatureCode: "PS",
        currency: "USD",
        projectYear: 2027,
        isRenewal: false,
        estimatedAmount: null,
        expectedCloseDate: null,
        projectCode: null,
        primaryQuotationId: null,
        amount: null,
        status: "open",
      })
      expect(await tx.select().from(quotations).where(eq(quotations.funnelId, clonedId))).toHaveLength(0)
      expect(await tx.select().from(opportunityProducts).where(eq(opportunityProducts.funnelId, clonedId))).toHaveLength(0)
      expect(await tx.select().from(paymentMilestones).where(eq(paymentMilestones.funnelId, clonedId))).toHaveLength(0)
      expect(
        await tx
          .select()
          .from(attachments)
          .where(and(eq(attachments.attachableType, "opportunity"), eq(attachments.attachableId, clonedId)))
      ).toHaveLength(0)

      // 4. Manager-approval route queues request at 0e and creates upon manager decision
      routeMock.direct = false
      routeMock.approverMemberId = "mgr"
      const queuedRes = await cloneFunnel(sourceFunnelId, {
        name: "Original Renewal (Copy)",
        projectNatures: ["L"],
        projectNatureCode: "L",
        currency: "MYR",
        projectYear: 2027,
        isRenewal: true,
      })
      expect(queuedRes.ok).toBe(true)
      if (!queuedRes.ok) throw new Error(queuedRes.error)
      expect(queuedRes.data.pending).toBe(true)

      runtime.ctx = mgrCtx
      const decided = await decideFunnelCreation(queuedRes.data.id, "approved")
      expect(decided.ok).toBe(true)
      const [reqRow] = await tx.execute<{ funnel_id: string | null }>(
        sql`SELECT funnel_id FROM funnel_creation_requests WHERE id = ${queuedRes.data.id}`
      )
      expect(reqRow?.funnel_id).toBeTruthy()
      const [approvedClone] = await tx.select().from(funnels).where(eq(funnels.id, reqRow.funnel_id!))
      expect(approvedClone).toMatchObject({
        opportunityId: oppId,
        currentStageId: stage0eId,
        isRenewal: true,
        estimatedAmount: null,
        expectedCloseDate: null,
      })
    })
  })
})
