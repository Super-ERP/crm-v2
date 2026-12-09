import { randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import postgres from "postgres"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"

const runtime = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn() }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false }),
}))

import { requestStageAdvance } from "@/server/services/stage"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("JIE-33 stage notifications & RLS in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenantA = randomUUID()
  const tenantB = randomUUID()
  const pipelineId = randomUUID()
  const stage0eId = randomUUID()
  const stage1aId = randomUUID()
  const stage2aId = randomUUID()
  const stage4aId = randomUUID()
  const accountId = randomUUID()
  const oppContainerId = randomUUID()
  const funnelRepOwnedId = randomUUID()
  const funnelMgrOwnedId = randomUUID()

  const managerCtx: ServerContext = {
    tenantId: tenantA,
    memberId: "mgr",
    userId: "mgr-user",
    isSuperadmin: false,
    can: () => true,
  } as unknown as ServerContext

  const actorCtx: ServerContext = {
    tenantId: tenantA,
    memberId: "actor",
    userId: "actor-user",
    isSuperadmin: false,
    can: () => true,
  } as unknown as ServerContext

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_notif_stage_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), {
      migrationsFolder: resolve(process.cwd(), "db/migrations"),
    })
    await pg.unsafe(
      await readFile(resolve(process.cwd(), "db/sql/rls.sql"), "utf8")
    )

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenantA}, 'Org A', ${tenantA}), (${tenantB}, 'Org B', ${tenantB})`
    await pg`INSERT INTO "user"(id, name, email) VALUES
      ('rep-user', 'Sales Rep', 'rep@stage.invalid'),
      ('mgr-user', 'Sales Manager', 'mgr@stage.invalid'),
      ('actor-user', 'Sales Coord', 'actor@stage.invalid'),
      ('tenantb-user', 'Tenant B', 'b@stage.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES
      ('rep', ${tenantA}, 'rep-user'),
      ('mgr', ${tenantA}, 'mgr-user'),
      ('actor', ${tenantA}, 'actor-user'),
      ('b-user', ${tenantB}, 'tenantb-user')`

    const mgrRoleId = randomUUID()
    await pg`INSERT INTO roles(id, tenant_id, name) VALUES (${mgrRoleId}, ${tenantA}, 'Sales Manager')`
    await pg`INSERT INTO permissions(key, description) VALUES (${PERMISSIONS.STAGE_ADVANCE_APPROVE}, 'Approve stages') ON CONFLICT(key) DO NOTHING`
    await pg`INSERT INTO role_permissions(tenant_id, role_id, permission_id)
      SELECT ${tenantA}, ${mgrRoleId}, id FROM permissions WHERE key = ${PERMISSIONS.STAGE_ADVANCE_APPROVE}`
    await pg`INSERT INTO member_roles(tenant_id, member_id, role_id) VALUES (${tenantA}, 'mgr', ${mgrRoleId})`
    await pg`INSERT INTO membership_profiles(tenant_id, member_id, manager_member_id, role_id, status) VALUES
      (${tenantA}, 'rep', 'mgr', ${mgrRoleId}, 'active'),
      (${tenantA}, 'mgr', NULL, ${mgrRoleId}, 'active'),
      (${tenantA}, 'actor', NULL, ${mgrRoleId}, 'active')`

    await pg`INSERT INTO tenant_settings(organization_id, entity_code, product_types, currencies, default_currency)
      VALUES (${tenantA}, 'QM', '[{"code":"L","name":"License"}]', '["MYR"]'::jsonb, 'MYR')`

    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenantA}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, probability, sort_order, required_fields) VALUES
      (${stage0eId}, ${tenantA}, ${pipelineId}, '0E Prospect', '0e', 'OPEN', 5, 0, '[]'::jsonb),
      (${stage1aId}, ${tenantA}, ${pipelineId}, '1D Qualify', '1d', 'OPEN', 10, 1, '[]'::jsonb),
      (${stage2aId}, ${tenantA}, ${pipelineId}, '2C Propose', '2c', 'OPEN', 30, 2, '[]'::jsonb),
      (${stage4aId}, ${tenantA}, ${pipelineId}, '4A Commit', '4a', 'OPEN', 80, 4, '[]'::jsonb)`

    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id)
      VALUES (${accountId}, ${tenantA}, 'Acme', 'ACME', 'rep')`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name)
      VALUES (${oppContainerId}, ${tenantA}, ${accountId}, 'rep', 2026, 1, 'OPP-S1', 'Container')`

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, project_natures)
      VALUES
      (${funnelRepOwnedId}, ${tenantA}, ${oppContainerId}, 'Rep Funnel', ${accountId}, ${pipelineId}, ${stage0eId}, 'rep', 'MYR', '["L"]'::jsonb),
      (${funnelMgrOwnedId}, ${tenantA}, ${oppContainerId}, 'Manager Funnel', ${accountId}, ${pipelineId}, ${stage0eId}, 'mgr', 'MYR', '["L"]'::jsonb)`

    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("alerts owner manager in-app on forward <4a moves, skips email, suppresses self-notify & rollbacks, and enforces RLS", async () => {

    // 1) Coord (actor) moves Rep's funnel forward 0e -> 1a: notifies Rep's manager ('mgr'), in-app only
    const res1 = await requestStageAdvance(actorCtx, {
      funnelId: funnelRepOwnedId,
      targetStageId: stage1aId,
    })
    expect(res1).toEqual({ moved: true })

    const history1 = await pg`
      SELECT notified_manager_id, changed_by_member_id
      FROM funnel_stage_history
      WHERE funnel_id = ${funnelRepOwnedId}
      ORDER BY changed_at DESC
      LIMIT 1
    `
    expect(history1[0].notified_manager_id).toBe("mgr")
    expect(history1[0].changed_by_member_id).toBe("actor")

    const mgrNotifs = await pg`
      SELECT kind, title, body, href, entity_id, read_at
      FROM notifications
      WHERE tenant_id = ${tenantA} AND recipient_member_id = 'mgr'
    `
    expect(mgrNotifs).toHaveLength(1)
    expect(mgrNotifs[0]).toMatchObject({
      kind: "funnel.stage_moved",
      href: `/funnel/${funnelRepOwnedId}`,
      entity_id: funnelRepOwnedId,
      read_at: null,
    })
    expect(mgrNotifs[0].body).toContain("Sales Coord")
    expect(mgrNotifs[0].body).toContain("Rep Funnel")

    const outboxAfterStageMove = await pg`SELECT id FROM email_outbox WHERE tenant_id = ${tenantA}`
    expect(outboxAfterStageMove).toHaveLength(0)

    // 2) Manager moves Rep's funnel forward 1a -> 2a: manager == ctx.memberId, so self-notify is suppressed!
    const res2 = await requestStageAdvance(managerCtx, {
      funnelId: funnelRepOwnedId,
      targetStageId: stage2aId,
    })
    expect(res2).toEqual({ moved: true })

    const history2 = await pg`
      SELECT notified_manager_id
      FROM funnel_stage_history
      WHERE funnel_id = ${funnelRepOwnedId} AND to_stage_id = ${stage2aId}
    `
    expect(history2[0].notified_manager_id).toBeNull()
    expect(
      await pg`SELECT id FROM notifications WHERE tenant_id = ${tenantA} AND recipient_member_id = 'mgr'`
    ).toHaveLength(1)

    // 3) Rollback 2a -> 1a below 4a by Coord: does NOT trigger a forward move alert!
    const res3 = await requestStageAdvance(actorCtx, {
      funnelId: funnelRepOwnedId,
      targetStageId: stage1aId,
    })
    expect(res3).toEqual({ moved: true })

    const history3 = await pg`
      SELECT notified_manager_id
      FROM funnel_stage_history
      WHERE funnel_id = ${funnelRepOwnedId} AND from_stage_id = ${stage2aId} AND to_stage_id = ${stage1aId}
    `
    expect(history3[0].notified_manager_id).toBeNull()
    expect(
      await pg`SELECT id FROM notifications WHERE tenant_id = ${tenantA} AND recipient_member_id = 'mgr'`
    ).toHaveLength(1)

    // 4) RLS isolation check using non-superuser crm_app role
    const tenantBVisibleCount = await pg.begin(async (sqlTx) => {
      await sqlTx.unsafe("SET LOCAL ROLE crm_app")
      await sqlTx`SELECT set_config('app.current_tenant', ${tenantB}, true)`
      const rows = await sqlTx`SELECT id FROM notifications`
      return rows.length
    })
    expect(tenantBVisibleCount).toBe(0)

    const tenantAVisibleCount = await pg.begin(async (sqlTx) => {
      await sqlTx.unsafe("SET LOCAL ROLE crm_app")
      await sqlTx`SELECT set_config('app.current_tenant', ${tenantA}, true)`
      const rows = await sqlTx`SELECT id FROM notifications`
      return rows.length
    })
    expect(tenantAVisibleCount).toBe(1)
  })
})
