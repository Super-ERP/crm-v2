import { randomUUID, randomBytes } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"

const runtime = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@/db", () => ({ runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({ requireEntitledModule: vi.fn() }))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("@/server/services/tenant-currency", () => ({
  tenantConfiguredCurrency: async () => "MYR",
  tenantCurrencyForRecord: async (_tx: unknown, _tenant: string, req?: string | null, acct?: string | null) =>
    req || acct || "MYR",
}))

import { convertLead, decideLeadConversion } from "@/server/services/conversion"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("lead conversion subaccount & existing parent opportunity in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenant = randomUUID()
  const pipelineId = randomUUID()
  const stageId = randomUUID()
  const parentId = randomUUID()
  const unrelatedId = randomUUID()

  const repCtx: ServerContext = {
    tenantId: tenant,
    memberId: "rep",
    userId: "rep-user",
    isSuperadmin: false,
    permissions: new Set([PERMISSIONS.LEAD_CONVERT, PERMISSIONS.LEAD_VIEW, PERMISSIONS.OPPORTUNITY_VIEW]),
    can: (p: string) =>
      new Set<string>([PERMISSIONS.LEAD_CONVERT, PERMISSIONS.LEAD_VIEW, PERMISSIONS.OPPORTUNITY_VIEW]).has(p),
  } as unknown as ServerContext

  const salesAdminCtx: ServerContext = {
    ...repCtx,
    memberId: "sadmin",
    userId: "sadmin-user",
    permissions: new Set([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERT_APPROVE, PERMISSIONS.ACCOUNT_CODE_MANAGE, PERMISSIONS.RECORDS_MANAGE_ALL]),
    can: (p: string) =>
      new Set<string>([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERT_APPROVE, PERMISSIONS.ACCOUNT_CODE_MANAGE, PERMISSIONS.RECORDS_MANAGE_ALL]).has(p),
  } as unknown as ServerContext

  const managerCtx: ServerContext = {
    ...repCtx,
    memberId: "boss",
    userId: "boss-user",
    isSuperadmin: false,
    permissions: new Set([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE, PERMISSIONS.RECORDS_MANAGE_ALL]),
    can: (p: string) =>
      new Set<string>([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE, PERMISSIONS.RECORDS_MANAGE_ALL]).has(p),
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_subconv_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Subconv Org', ${tenant})`
    for (const [id, uid, name] of [
      ["rep", "rep-user", "Rep"],
      ["sadmin", "sadmin-user", "Sales Admin"],
      ["boss", "boss-user", "Manager"],
    ]) {
      await pg`INSERT INTO "user"(id, name, email) VALUES (${uid}, ${name}, ${uid + "@example.invalid"})`
      await pg`INSERT INTO member(id, organization_id, user_id) VALUES (${id}, ${tenant}, ${uid})`
    }

    const repRoleId = randomUUID()
    const sadminRoleId = randomUUID()
    const bossRoleId = randomUUID()
    await pg`INSERT INTO roles(id, tenant_id, name, is_system) VALUES (${repRoleId}, ${tenant}, 'Rep', true), (${sadminRoleId}, ${tenant}, 'Sales Admin', true), (${bossRoleId}, ${tenant}, 'Manager', true)`
    await pg`INSERT INTO membership_profiles(tenant_id, member_id, manager_member_id, status, role_id) VALUES (${tenant}, 'rep', 'boss', 'active', ${repRoleId}), (${tenant}, 'sadmin', NULL, 'active', ${sadminRoleId}), (${tenant}, 'boss', NULL, 'active', ${bossRoleId})`

    for (const key of [PERMISSIONS.LEAD_CONVERT, PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERT_APPROVE, PERMISSIONS.ACCOUNT_CODE_MANAGE, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE, PERMISSIONS.RECORDS_MANAGE_ALL]) {
      await pg`INSERT INTO permissions(key) VALUES (${key}) ON CONFLICT (key) DO NOTHING`
    }
    const permIds = await pg<{ id: string; key: string }[]>`SELECT id, key FROM permissions`
    const permByKey = new Map(permIds.map((p) => [p.key, p.id]))
    for (const [role, keys] of [
      [repRoleId, [PERMISSIONS.LEAD_CONVERT, PERMISSIONS.LEAD_VIEW]],
      [sadminRoleId, [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERT_APPROVE, PERMISSIONS.ACCOUNT_CODE_MANAGE, PERMISSIONS.RECORDS_MANAGE_ALL]],
      [bossRoleId, [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE, PERMISSIONS.RECORDS_MANAGE_ALL]],
    ] as const) {
      for (const key of keys) {
        const pid = permByKey.get(key)
        if (pid) await pg`INSERT INTO role_permissions(tenant_id, role_id, permission_id) VALUES (${tenant}, ${role}, ${pid}) ON CONFLICT DO NOTHING`
      }
    }
    await pg`INSERT INTO member_roles(tenant_id, member_id, role_id) VALUES (${tenant}, 'rep', ${repRoleId}), (${tenant}, 'sadmin', ${sadminRoleId}), (${tenant}, 'boss', ${bossRoleId})`

    await pg`INSERT INTO tenant_settings(organization_id, entity_code, product_types) VALUES (${tenant}, 'QM', '[{"code":"L","name":"License"}]')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales Funnel', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES (${stageId}, ${tenant}, ${pipelineId}, '0EProspect', '0e', 'OPEN', 0)`

    await pg`INSERT INTO accounts(id, tenant_id, name, code, registration_number, owner_member_id, currency) VALUES
      (${parentId}, ${tenant}, 'Parent Group Sdn Bhd', 'PAR', 'SSM-PARENT-01', 'rep', 'MYR'),
      (${unrelatedId}, ${tenant}, 'Other Corp', 'OTH', 'SSM-OTHER-99', 'rep', 'MYR')`

    runtime.run.mockImplementation(async (_tenant: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => work(tx as unknown as Tx))
    )
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("creates subaccount with inherited SSM, places contact on subaccount, anchors Opportunity & Funnel on Parent, and links follow-up conversion to existing Opportunity", async () => {
    const lead1Id = randomUUID()
    await pg`INSERT INTO leads(id, tenant_id, name, company_name, email, owner_member_id, status)
      VALUES (${lead1Id}, ${tenant}, 'Branch One Lead', 'Parent North Branch', 'branch1@example.invalid', 'rep', 'qualified')`

    // Cross-family SSM conflict fails immediately
    await expect(
      convertLead(repCtx, {
        leadId: lead1Id,
        accountMode: "subaccount",
        parentAccountId: parentId,
        newAccount: { registrationNumber: "SSM-OTHER-99" },
        createOpportunity: true,
        projectNatureCode: "L",
      })
    ).rejects.toThrow("outside this account family")

    // Blank SSM on subaccount succeeds & inherits Parent's SSM on confirmation
    const req1 = await convertLead(repCtx, {
      leadId: lead1Id,
      accountMode: "subaccount",
      parentAccountId: parentId,
      opportunityName: "Group Consolidation Opp",
      funnelName: "North Branch Rollout",
      createOpportunity: true,
      projectNatureCode: "L",
    })
    expect(req1.pending).toBe(true)
    if (!req1.pending) throw new Error("Expected pending")

    await decideLeadConversion(salesAdminCtx, req1.requestId, "confirmed", undefined, {
      accountCode: "PARN",
      parentAccountId: parentId,
      newAccount: { accountType: "client", registrationNumber: "", address: { line1: "North Suite" } },
    })
    const res1 = await decideLeadConversion(managerCtx, req1.requestId, "approved")
    expect(res1.result).toBeTruthy()
    const sub1Id = res1.result!.accountId
    const opp1Id = res1.result!.opportunityId!

    const [sub1] = await pg`SELECT parent_account_id, code, registration_number, owner_member_id FROM accounts WHERE id = ${sub1Id}`
    expect(sub1.parent_account_id).toBe(parentId)
    expect(sub1.code).toBe("PARN")
    expect(sub1.registration_number).toBe("SSM-PARENT-01")
    expect(sub1.owner_member_id).toBe("rep")

    const [person1] = await pg`SELECT account_id FROM persons WHERE id = ${res1.result!.personId}`
    expect(person1.account_id).toBe(sub1Id)

    const [opp1] = await pg`SELECT account_id, primary_person_id FROM opportunities WHERE id = ${opp1Id}`
    expect(opp1.account_id).toBe(parentId)
    expect(opp1.primary_person_id).toBe(res1.result!.personId)

    const [funnel1] = await pg`SELECT account_id, opportunity_id, primary_person_id, name FROM funnels WHERE opportunity_id = ${opp1Id}`
    expect(funnel1.account_id).toBe(parentId)
    expect(funnel1.primary_person_id).toBe(res1.result!.personId)

    // Convert second subaccount attached to the EXISTING parent Opportunity (with own branch SSM)
    const lead2Id = randomUUID()
    await pg`INSERT INTO leads(id, tenant_id, name, company_name, email, owner_member_id, status)
      VALUES (${lead2Id}, ${tenant}, 'Branch Two Lead', 'Parent South Branch', 'branch2@example.invalid', 'rep', 'qualified')`

    const req2 = await convertLead(repCtx, {
      leadId: lead2Id,
      accountMode: "subaccount",
      parentAccountId: parentId,
      existingOpportunityId: opp1Id,
      funnelName: "South Branch Rollout",
      createOpportunity: true,
      projectNatureCode: "L",
    })
    expect(req2.pending).toBe(true)
    if (!req2.pending) throw new Error("Expected pending")

    await decideLeadConversion(salesAdminCtx, req2.requestId, "confirmed", undefined, {
      accountCode: "PARS",
      parentAccountId: parentId,
      newAccount: { accountType: "client", registrationNumber: "SSM-SOUTH-02", address: { line1: "South Suite" } },
    })
    const res2 = await decideLeadConversion(managerCtx, req2.requestId, "approved")
    expect(res2.result!.opportunityId).toBe(opp1Id)

    const allOpps = await pg`SELECT id FROM opportunities WHERE account_id = ${parentId}`
    expect(allOpps).toHaveLength(1)
    const allFunnels = await pg`SELECT name, account_id FROM funnels WHERE opportunity_id = ${opp1Id} ORDER BY created_at ASC`
    expect(allFunnels).toHaveLength(2)
    expect(allFunnels.every((f) => f.account_id === parentId)).toBe(true)
  })
})
