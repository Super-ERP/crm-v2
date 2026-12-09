import { readFileSync } from "node:fs"
import path from "node:path"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres, { type Sql } from "postgres"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { db } from "@/db"
import {
  createDeploymentControlService,
  createPostgresDeploymentControlPersistence,
} from "@/lib/deployment-control"

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL
const appUrl = process.env.TEST_DATABASE_URL
const databaseTestsRequired = process.env.REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS === "1"
const integration =
  adminUrl && appUrl
    ? describe.sequential
    : databaseTestsRequired
      ? describe.sequential
      : describe.skip

const prefix = "local-settings-db-"
const masterId = `${prefix}master`
const regularId = `${prefix}regular`
const supportId = `${prefix}support`
const tenantId = `${prefix}org`

const journal = JSON.parse(
  readFileSync(path.resolve(process.cwd(), "db/migrations/meta/_journal.json"), "utf8")
) as { entries: Array<{ tag: string }> }
const latestMigration = journal.entries.at(-1)!.tag.slice(0, 4)

integration("local deployment_settings PostgreSQL boundary", () => {
  let admin: Sql
  let appA: Sql
  let appB: Sql

  beforeAll(async () => {
    if (!adminUrl || !appUrl) {
      throw new Error(
        "Deployment control PostgreSQL tests require TEST_DATABASE_ADMIN_URL and TEST_DATABASE_URL"
      )
    }
    admin = postgres(adminUrl, { max: 1 })
    appA = postgres(appUrl, { max: 1 })
    appB = postgres(appUrl, { max: 1 })

    await admin`delete from deployment_seat_reservations where normalized_email like ${`${prefix}%`}`
    await admin`delete from "user" where id like ${`${prefix}%`}`
    await admin`delete from organization where id like ${`${prefix}%`}`

    await admin`
      insert into "user" (id, name, email, email_verified, is_superadmin, is_vendor_support, created_at, updated_at)
      values
        (${masterId}, 'Platform Master', ${`${prefix}master@example.com`}, true, true, false, now(), now()),
        (${regularId}, 'Regular User', ${`${prefix}regular@example.com`}, true, false, false, now(), now()),
        (${supportId}, 'Vendor Support', ${`${prefix}support@example.com`}, true, false, true, now(), now())
    `
    await admin`
      insert into organization (id, name, slug, created_at, status)
      values (${tenantId}, 'Local Settings Test Org', ${tenantId}, now(), 'active')
    `
  })

  beforeEach(async () => {
    await admin`delete from pending_invites where tenant_id = ${tenantId}`
    await admin`delete from deployment_seat_reservations where normalized_email like ${`${prefix}%`}`
    await admin`delete from membership_profiles where tenant_id = ${tenantId}`
    await admin`delete from member where organization_id = ${tenantId}`
    await admin`delete from "user" where id like ${`${prefix}seat-%`}`
    await admin`truncate table deployment_settings`
    await admin`
      insert into deployment_settings (
        singleton, service_mode, maintenance_message, seat_limit, module_ids, revision, updated_by, updated_at
      ) values (
        1, 'active', null, null, ARRAY['advancedRoles', 'documentation']::text[], 1, null, now()
      )
    `
  })

  afterAll(async () => {
    if (admin && appA && appB) {
      await admin`delete from pending_invites where tenant_id = ${tenantId}`
      await admin`delete from deployment_seat_reservations where normalized_email like ${`${prefix}%`}`
      await admin`delete from membership_profiles where tenant_id = ${tenantId}`
      await admin`delete from member where organization_id = ${tenantId}`
      await admin`delete from "user" where id like ${`${prefix}%`}`
      await admin`delete from organization where id like ${`${prefix}%`}`
      await admin`truncate table deployment_settings`
      await admin`
        insert into deployment_settings (
          singleton, service_mode, maintenance_message, seat_limit, module_ids, revision, updated_by, updated_at
        ) values (
          1, 'active', null, null, ARRAY['advancedRoles', 'documentation']::text[], 1, null, now()
        )
      `
      await Promise.all([admin.end(), appA.end(), appB.end()])
    }
  })

  it("blocks direct crm_app reads/writes on deployment_settings and exposes FORCE RLS", async () => {
    const [rls] = await admin`
      select relrowsecurity, relforcerowsecurity
      from pg_class where oid = 'deployment_settings'::regclass
    `
    expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    await expect(appA`select * from deployment_settings`).rejects.toThrow(/permission denied/)
    await expect(
      appA`update deployment_settings set service_mode = 'maintenance' where singleton = 1`
    ).rejects.toThrow(/permission denied/)
  })

  it("enforces Platform Master auth and optimistic revision locking on update_deployment_settings", async () => {
    const persistenceA = createPostgresDeploymentControlPersistence(
      drizzle(appA) as unknown as typeof db
    )
    const persistenceB = createPostgresDeploymentControlPersistence(
      drizzle(appB) as unknown as typeof db
    )
    const serviceA = createDeploymentControlService({
      persistence: persistenceA,
      allowUnreleased: () => true,
    })
    const serviceB = createDeploymentControlService({
      persistence: persistenceB,
      allowUnreleased: () => true,
    })

    await expect(
      serviceA.updateDeploymentSettings({
        actorUserId: regularId,
        serviceMode: "maintenance",
        maintenanceMessage: "Nope",
        seatLimit: null,
        moduleIds: ["advancedRoles"],
        expectedRevision: 1,
      })
    ).rejects.toThrow(/platform master authorization required/)

    await admin`update "user" set is_vendor_support = true where id = ${masterId}`
    try {
      await expect(
        serviceA.updateDeploymentSettings({
          actorUserId: masterId,
          serviceMode: "maintenance",
          maintenanceMessage: "Nope",
          seatLimit: null,
          moduleIds: ["advancedRoles"],
          expectedRevision: 1,
        })
      ).rejects.toThrow(/platform master authorization required/)
    } finally {
      await admin`update "user" set is_vendor_support = false where id = ${masterId}`
    }

    await expect(
      serviceA.updateDeploymentSettings({
        actorUserId: supportId,
        serviceMode: "maintenance",
        maintenanceMessage: "Nope",
        seatLimit: null,
        moduleIds: ["advancedRoles"],
        expectedRevision: 1,
      })
    ).rejects.toThrow(/platform master authorization required/)

    const results = await Promise.allSettled([
      serviceA.updateDeploymentSettings({
        actorUserId: masterId,
        serviceMode: "read_only",
        maintenanceMessage: "Year-end close freeze",
        seatLimit: 30,
        moduleIds: ["projects", "salesOrders", "advancedRoles", "documentation"],
        expectedRevision: 1,
      }),
      serviceB.updateDeploymentSettings({
        actorUserId: masterId,
        serviceMode: "maintenance",
        maintenanceMessage: "Concurrent write",
        seatLimit: 10,
        moduleIds: ["advancedRoles"],
        expectedRevision: 1,
      }),
    ])

    const fulfilled = results.filter((r) => r.status === "fulfilled")
    const rejected = results.filter((r) => r.status === "rejected")
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    if (rejected[0].status === "rejected") {
      expect(String(rejected[0].reason)).toMatch(/changed concurrently/)
    }

    const current = await serviceA.getDeploymentSettings()
    expect(current?.revision).toBe(2)
    expect(current?.updatedBy).toBe(masterId)
  })

  it("refuses lowering seat_limit below occupied + reserved seats while allowing unlimited (null)", async () => {
    const persistence = createPostgresDeploymentControlPersistence(
      drizzle(appA) as unknown as typeof db
    )
    const service = createDeploymentControlService({
      persistence,
      allowUnreleased: () => false,
    })

    const occupiedUser = `${prefix}seat-user`
    await admin`
      insert into "user" (id, name, email, email_verified, is_superadmin, is_vendor_support, created_at, updated_at)
      values (${occupiedUser}, 'Occupied User', ${`${prefix}occupied@example.com`}, true, false, false, now(), now())
    `
    await admin`
      insert into member (id, organization_id, user_id, role, created_at)
      values (${`${prefix}seat-member`}, ${tenantId}, ${occupiedUser}, 'member', now())
    `
    await admin`
      insert into membership_profiles (member_id, tenant_id, status, tier_level, created_at, updated_at)
      values (${`${prefix}seat-member`}, ${tenantId}, 'active', 0, now(), now())
    `

    const inviteId = "00000000-0000-4000-8000-000000000901"
    await admin`
      insert into pending_invites (id, tenant_id, email, normalized_email, expires_at, tier_level, created_at, updated_at)
      values (${inviteId}::uuid, ${tenantId}, ${`${prefix}reserved@example.com`}, ${`${prefix}reserved@example.com`}, now() + interval '1 day', 0, now(), now())
    `
    await admin`
      insert into deployment_seat_reservations (invitation_id, normalized_email, status, expires_at, created_at, updated_at)
      values (${inviteId}, ${`${prefix}reserved@example.com`}, 'reserved', now() + interval '1 day', now(), now())
    `

    await expect(
      service.updateDeploymentSettings({
        actorUserId: masterId,
        serviceMode: "active",
        maintenanceMessage: null,
        seatLimit: 1,
        moduleIds: ["advancedRoles", "documentation"],
        expectedRevision: 1,
      })
    ).rejects.toThrow(/cannot be lower than current seat usage/)

    const atCapacity = await service.updateDeploymentSettings({
      actorUserId: masterId,
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: 2,
      moduleIds: ["advancedRoles", "documentation"],
      expectedRevision: 1,
    })
    expect(atCapacity.seatLimit).toBe(2)

    const unlimited = await service.updateDeploymentSettings({
      actorUserId: masterId,
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: null,
      moduleIds: ["advancedRoles", "documentation"],
      expectedRevision: 2,
    })
    expect(unlimited.seatLimit).toBeNull()
  })

  it("reads platform system metadata and revokes invitations across modes as Platform Master", async () => {
    const [meta] = await appA`select * from read_platform_system_metadata(${masterId})`
    expect(meta.migration_version).toBe(latestMigration)
    await expect(
      appA`select * from read_platform_system_metadata(${regularId})`
    ).rejects.toThrow(/platform master authorization required/)

    await admin`update deployment_settings set service_mode = 'maintenance' where singleton = 1`
    const inviteId = "00000000-0000-4000-8000-000000000902"
    await admin`
      insert into pending_invites (id, tenant_id, email, normalized_email, expires_at, tier_level, created_at, updated_at)
      values (${inviteId}::uuid, ${tenantId}, ${`${prefix}revoke@example.com`}, ${`${prefix}revoke@example.com`}, now() + interval '1 day', 0, now(), now())
    `
    await admin`
      insert into deployment_seat_reservations (invitation_id, normalized_email, status, expires_at, created_at, updated_at)
      values (${inviteId}, ${`${prefix}revoke@example.com`}, 'reserved', now() + interval '1 day', now(), now())
    `

    await expect(
      appA`select * from revoke_platform_invitation(${regularId}, ${tenantId}, ${inviteId}::uuid)`
    ).rejects.toThrow(/platform master authorization required/)

    const [revoked] = await appA`
      select * from revoke_platform_invitation(${masterId}, ${tenantId}, ${inviteId}::uuid)
    `
    expect(revoked.allowed).toBe(true)
    expect(revoked.reason).toBe("allowed")
    expect(Number(revoked.reserved_invitation_count)).toBe(0)
    expect(await admin`select id from pending_invites where id = ${inviteId}::uuid`).toHaveLength(0)

    const [replayed] = await appA`
      select * from revoke_platform_invitation(${masterId}, ${tenantId}, ${inviteId}::uuid)
    `
    expect(replayed.reason).toBe("idempotent")
  })
})
