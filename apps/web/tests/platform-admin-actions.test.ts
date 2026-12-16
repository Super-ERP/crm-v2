import { beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  getServerContext: vi.fn(),
  updateDeploymentSettings: vi.fn(),
  flushNonAdminSessions: vi.fn(),
  getSession: vi.fn(),
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}))

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: () => undefined })),
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: harness.getSession,
      setActiveOrganization: vi.fn(),
    },
  },
}))

describe("Platform Admin actions & maintenance boundary", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.doUnmock("@/lib/server-context")
    vi.doUnmock("@/lib/deployment-control")
    vi.doUnmock("@/server/services/platform-admin")
    vi.doUnmock("@/db")
  })

  it("rejects non-superadmin callers and allows Platform Master updates in maintenance mode", async () => {
    vi.doMock("@/lib/server-context", async () => {
      const actual = await vi.importActual<typeof import("@/lib/server-context")>(
        "@/lib/server-context"
      )
      return {
        ...actual,
        getServerContext: harness.getServerContext,
      }
    })
    vi.doMock("@/lib/deployment-control", async () => {
      const actual = await vi.importActual<typeof import("@/lib/deployment-control")>(
        "@/lib/deployment-control"
      )
      return {
        ...actual,
        getDeploymentAccess: vi.fn(async () => ({
          mode: "maintenance" as const,
          reason: "Upgrading DB",
          maintenanceMessage: "Upgrading DB",
          writeAllowed: false,
          seatLimit: null,
          moduleIds: ["advancedRoles", "documentation"] as const,
          revision: 1,
        })),
        updateDeploymentSettings: harness.updateDeploymentSettings,
      }
    })
    vi.doMock("@/server/services/platform-admin", async () => {
      const actual = await vi.importActual<
        typeof import("@/server/services/platform-admin")
      >("@/server/services/platform-admin")
      return {
        ...actual,
        flushNonAdminSessions: harness.flushNonAdminSessions,
      }
    })

    const { savePlatformSettings, revokePlatformUserSessions } = await import(
      "@/app/(app)/admin/actions"
    )

    harness.getServerContext.mockResolvedValueOnce({
      userId: "user-1",
      userName: "Regular User",
      userEmail: "user@example.com",
      isSuperadmin: false,
      tenantId: "org-1",
      memberId: "m-1",
      tierLevel: 100,
      roleName: "Owner",
      status: "active",
      tenantSuspended: false,
      subscriptionInactive: false,
      permissions: new Set(["*"]),
      can: () => true,
    })

    const denied = await savePlatformSettings({
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: 20,
      moduleIds: ["advancedRoles"],
      expectedRevision: 1,
    })
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.error).toMatch(/platform master/i)
    }

    harness.getServerContext.mockResolvedValue({
      userId: "master-1",
      userName: "Platform Master",
      userEmail: "master@example.com",
      isSuperadmin: true,
      tenantId: "",
      memberId: null,
      tierLevel: 0,
      roleName: null,
      status: "active",
      tenantSuspended: false,
      subscriptionInactive: false,
      permissions: new Set(),
      can: () => true,
    })
    harness.updateDeploymentSettings.mockResolvedValueOnce({
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: 50,
      moduleIds: ["advancedRoles", "documentation"],
      revision: 2,
      updatedBy: "master-1",
      updatedAt: new Date("2026-12-07T00:00:00.000Z"),
    })

    const allowed = await savePlatformSettings({
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: 50,
      moduleIds: ["advancedRoles", "documentation"],
      expectedRevision: 1,
    })
    expect(allowed.ok).toBe(true)
    if (allowed.ok) {
      expect(allowed.data.revision).toBe(2)
      expect(allowed.data.seatLimit).toBe(50)
    }

    const selfRevoke = await revokePlatformUserSessions("master-1")
    expect(selfRevoke.ok).toBe(false)
    if (!selfRevoke.ok) {
      expect(selfRevoke.error).toMatch(/own active Platform Master session/i)
    }
  }, 15_000)

  it("enforces module ceiling and dependency closure through savePlatformSettings", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DEPLOYMENT_ENV", "production")
    vi.stubEnv("ALLOW_UNRELEASED_MODULES", "true")

    const mockUpdateDb = vi.fn()
    vi.doMock("@/lib/server-context", async () => {
      const actual = await vi.importActual<typeof import("@/lib/server-context")>(
        "@/lib/server-context"
      )
      return {
        ...actual,
        getServerContext: vi.fn(async () => ({
          userId: "master-1",
          userName: "Platform Master",
          userEmail: "master@example.com",
          isSuperadmin: true,
          tenantId: "",
          memberId: null,
          tierLevel: 0,
          roleName: null,
          status: "active" as const,
          tenantSuspended: false,
          subscriptionInactive: false,
          permissions: new Set<string>(),
          can: () => true,
        })),
      }
    })
    vi.doMock("@/db", () => ({
      db: {
        execute: mockUpdateDb,
      },
      runInTenant: vi.fn(),
    }))

    const { clearDeploymentAccessCache } = await import("@/lib/deployment-control")
    clearDeploymentAccessCache()
    mockUpdateDb.mockResolvedValueOnce([
      {
        service_mode: "active",
        maintenance_message: null,
        seat_limit: null,
        module_ids: ["advancedRoles", "documentation"],
        revision: 1,
        updated_by: null,
        updated_at: new Date(),
      },
    ])

    const { savePlatformSettings } = await import("@/app/(app)/admin/actions")

    // Unreleased modules remain blocked in production even if ALLOW_UNRELEASED_MODULES=true.
    const blockedUnreleased = await savePlatformSettings({
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: null,
      moduleIds: ["projects", "advancedRoles"],
      expectedRevision: 1,
    })
    expect(blockedUnreleased.ok).toBe(false)
    if (!blockedUnreleased.ok) {
      expect(blockedUnreleased.error).toMatch(
        /Unreleased module\(s\) cannot be enabled in production/i
      )
    }

    // Broken dependency graph fails even in staging with ALLOW_UNRELEASED_MODULES=true.
    vi.stubEnv("DEPLOYMENT_ENV", "staging")
    const brokenDeps = await savePlatformSettings({
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: null,
      moduleIds: ["salesOrders"],
      expectedRevision: 1,
    })
    expect(brokenDeps.ok).toBe(false)
    if (!brokenDeps.ok) {
      expect(brokenDeps.error).toMatch(/dependencies/i)
    }
  })

  it("blocks regular users and vendor support during maintenance while letting Platform Master through", async () => {
    const userLimit = vi.fn()
    const memberOrder = vi.fn(async () => [])
    const schema = await import("@/db/schema")

    vi.doMock("@/db", () => ({
      db: {
        select: vi.fn(() => ({
          from: vi.fn((table: unknown) => {
            if (table === schema.user) {
              return { where: () => ({ limit: userLimit }) }
            }
            if (table === schema.member) {
              return { where: () => ({ orderBy: memberOrder }) }
            }
            return { where: async () => [] }
          }),
        })),
      },
      runInTenant: vi.fn(),
    }))
    vi.doMock("@/lib/deployment-control", async () => {
      const actual = await vi.importActual<typeof import("@/lib/deployment-control")>(
        "@/lib/deployment-control"
      )
      return {
        ...actual,
        getDeploymentAccess: vi.fn(async () => ({
          mode: "maintenance" as const,
          reason: "Scheduled upgrade",
          maintenanceMessage: "Scheduled upgrade",
          writeAllowed: false,
          seatLimit: null,
          moduleIds: ["advancedRoles", "documentation"] as const,
          revision: 1,
        })),
      }
    })

    const { getServerContext, MaintenanceModeError } = await import(
      "@/lib/server-context"
    )

    harness.getSession.mockResolvedValue({
      user: { id: "u-1", name: "User", email: "user@example.com" },
      session: { activeOrganizationId: null },
    })

    // Non-superadmin throws MaintenanceModeError
    userLimit.mockResolvedValueOnce([{ isSuperadmin: false, isVendorSupport: false }])
    await expect(getServerContext()).rejects.toBeInstanceOf(MaintenanceModeError)

    // Vendor support flag overrides isSuperadmin for maintenance bypass
    userLimit.mockResolvedValueOnce([{ isSuperadmin: true, isVendorSupport: true }])
    await expect(getServerContext()).rejects.toBeInstanceOf(MaintenanceModeError)

    // True Platform Master bypasses maintenance mode cleanly
    userLimit.mockResolvedValueOnce([{ isSuperadmin: true, isVendorSupport: false }])
    const ctx = await getServerContext()
    expect(ctx).not.toBeNull()
    expect(ctx?.isSuperadmin).toBe(true)
  })

  it("gates remote operations, SQL console, and backups behind Platform Master and blocks vendor support", async () => {
    vi.doMock("@/lib/server-context", async () => {
      const actual = await vi.importActual<typeof import("@/lib/server-context")>(
        "@/lib/server-context"
      )
      return {
        ...actual,
        getServerContext: harness.getServerContext,
      }
    })
    vi.doMock("@/lib/deployment-control", async () => {
      const actual = await vi.importActual<typeof import("@/lib/deployment-control")>(
        "@/lib/deployment-control"
      )
      return {
        ...actual,
        getDeploymentAccess: vi.fn(async () => ({
          mode: "active" as const,
          reason: null,
          maintenanceMessage: null,
          writeAllowed: true,
          seatLimit: null,
          moduleIds: ["advancedRoles", "documentation"] as const,
          revision: 1,
        })),
      }
    })
    vi.doMock("@/server/services/platform-admin-db", () => ({
      writePlatformAudit: vi.fn(async () => undefined),
      executeAdminSql: vi.fn(async () => ({
        mode: "read_only",
        columns: ["ok"],
        rows: [{ ok: 1 }],
        rowCount: 1,
        affectedRows: null,
        truncated: false,
        durationMs: 2,
      })),
      cancelDatabaseQuery: vi.fn(async () => ({ cancelled: true })),
      getDatabaseOverview: vi.fn(),
      listDatabaseTables: vi.fn(),
      inspectDatabaseTable: vi.fn(),
      listPlatformAuditLog: vi.fn(),
    }))
    vi.doMock("@/server/services/platform-backups", () => ({
      BACKUP_FILENAME_RE: /^crm-\d{8}T\d{6}Z\.tar$/,
      triggerBackupNow: vi.fn(async () => ({ queued: true })),
      getBackupStatusSnapshot: vi.fn(),
      triggerRestoreTest: vi.fn(),
      verifyBackupChecksum: vi.fn(),
      deleteBackupArchive: vi.fn(),
      triggerBackupPrune: vi.fn(),
    }))

    const {
      revalidateAppCacheAction,
      resetUserTwoFactorAction,
      executeAdminSqlAction,
      triggerBackupNowAction,
    } = await import("@/app/(app)/admin/actions")

    // Non-superadmin callers (including vendor support, which resolves isSuperadmin=false) must be rejected
    harness.getServerContext.mockResolvedValue({
      userId: "vendor-1",
      userName: "Vendor Support",
      userEmail: "vendor@example.com",
      isSuperadmin: false,
      tenantId: "",
      memberId: null,
      tierLevel: 0,
      roleName: null,
      status: "active",
      tenantSuspended: false,
      subscriptionInactive: false,
      permissions: new Set(),
      can: () => false,
    })

    const vendorDenied = await triggerBackupNowAction()
    expect(vendorDenied.ok).toBe(false)

    // True Platform Master can execute remote operations and SQL queries
    harness.getServerContext.mockResolvedValue({
      userId: "master-1",
      userName: "Platform Master",
      userEmail: "master@example.com",
      isSuperadmin: true,
      tenantId: "",
      memberId: null,
      tierLevel: 0,
      roleName: null,
      status: "active",
      tenantSuspended: false,
      subscriptionInactive: false,
      permissions: new Set(),
      can: () => true,
    })

    const revalRes = await revalidateAppCacheAction()
    expect(revalRes.ok).toBe(true)

    const selfReset2fa = await resetUserTwoFactorAction("master-1")
    expect(selfReset2fa.ok).toBe(false)

    const sqlRes = await executeAdminSqlAction({ sqlText: "SELECT 1 AS ok" })
    expect(sqlRes.ok).toBe(true)

    const backupRes = await triggerBackupNowAction()
    expect(backupRes.ok).toBe(true)
  }, 15_000)
})
