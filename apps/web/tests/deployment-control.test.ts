import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@/db", () => ({
  db: {},
}))

import {
  canAllowUnreleasedModules,
  createDeploymentControlService,
  createPostgresDeploymentControlPersistence,
  type DeploymentControlPersistence,
  type DeploymentSettings,
} from "@/lib/deployment-control"
import { getAllowedModuleMap, toggleModuleWithDependencies } from "@/lib/module-registry"

class MemoryPersistence implements DeploymentControlPersistence {
  settings: DeploymentSettings | null

  constructor(initial?: Partial<DeploymentSettings> | null) {
    this.settings =
      initial === null
        ? null
        : {
            serviceMode: "active",
            maintenanceMessage: null,
            seatLimit: null,
            moduleIds: ["advancedRoles", "documentation"],
            revision: 1,
            updatedBy: null,
            updatedAt: new Date("2026-12-07T00:00:00.000Z"),
            ...initial,
          }
  }

  async getSettings(): Promise<DeploymentSettings | null> {
    return this.settings ? structuredClone(this.settings) : null
  }

  async updateSettings(input: {
    actorUserId: string
    serviceMode: "active" | "read_only" | "maintenance"
    maintenanceMessage: string | null
    seatLimit: number | null
    moduleIds: DeploymentSettings["moduleIds"]
    expectedRevision: number
  }): Promise<DeploymentSettings> {
    if (!this.settings) throw new Error("Missing settings row")
    if (this.settings.revision !== input.expectedRevision) {
      throw new Error("deployment settings changed concurrently")
    }
    this.settings = {
      serviceMode: input.serviceMode,
      maintenanceMessage: input.maintenanceMessage,
      seatLimit: input.seatLimit,
      moduleIds: [...input.moduleIds],
      revision: this.settings.revision + 1,
      updatedBy: input.actorUserId,
      updatedAt: new Date("2026-12-07T01:00:00.000Z"),
    }
    return structuredClone(this.settings)
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("local deployment control service", () => {
  it("fails closed to read_only with zero seats and no modules when uninitialized or unreachable", async () => {
    const missing = createDeploymentControlService({
      persistence: new MemoryPersistence(null),
      allowUnreleased: () => false,
    })
    await expect(missing.getDeploymentAccess()).resolves.toMatchObject({
      mode: "read_only",
      writeAllowed: false,
      seatLimit: 0,
      moduleIds: [],
      revision: null,
    })

    const failing = createDeploymentControlService({
      persistence: {
        async getSettings() {
          throw new Error("connection refused")
        },
        async updateSettings() {
          throw new Error("unreachable")
        },
      },
      allowUnreleased: () => false,
    })
    await expect(failing.getDeploymentAccess()).resolves.toMatchObject({
      mode: "read_only",
      writeAllowed: false,
      seatLimit: 0,
      moduleIds: [],
    })
  })

  it("maps active, read_only, and maintenance modes with custom messages", async () => {
    const persistence = new MemoryPersistence()
    const service = createDeploymentControlService({
      persistence,
      allowUnreleased: () => false,
    })

    await expect(service.getDeploymentAccess()).resolves.toMatchObject({
      mode: "active",
      writeAllowed: true,
      seatLimit: null,
      moduleIds: ["advancedRoles", "documentation"],
    })

    await service.updateDeploymentSettings({
      actorUserId: "master-1",
      serviceMode: "read_only",
      maintenanceMessage: "  Audit freeze in effect  ",
      seatLimit: 25,
      moduleIds: ["documentation"],
      expectedRevision: 1,
    })
    await expect(service.getDeploymentAccess()).resolves.toMatchObject({
      mode: "read_only",
      reason: "Audit freeze in effect",
      maintenanceMessage: "Audit freeze in effect",
      writeAllowed: false,
      seatLimit: 25,
      moduleIds: ["documentation"],
      revision: 2,
    })

    await service.updateDeploymentSettings({
      actorUserId: "master-1",
      serviceMode: "maintenance",
      maintenanceMessage: "   ",
      seatLimit: null,
      moduleIds: ["advancedRoles", "documentation"],
      expectedRevision: 2,
    })
    await expect(service.getDeploymentAccess()).resolves.toMatchObject({
      mode: "maintenance",
      maintenanceMessage: null,
      writeAllowed: false,
      seatLimit: null,
      revision: 3,
    })
  })

  it("enforces module release ceiling", async () => {
    const prodService = createDeploymentControlService({
      persistence: new MemoryPersistence(),
      allowUnreleased: () => false,
    })
    await expect(
      prodService.updateDeploymentSettings({
        actorUserId: "master-1",
        serviceMode: "active",
        maintenanceMessage: null,
        seatLimit: null,
        moduleIds: ["audit", "advancedRoles"],
        expectedRevision: 1,
      })
    ).rejects.toThrow(/Unreleased module\(s\) cannot be enabled in production/)

    const stagingService = createDeploymentControlService({
      persistence: new MemoryPersistence(),
      allowUnreleased: () => true,
    })
    const updated = await stagingService.updateDeploymentSettings({
      actorUserId: "master-1",
      serviceMode: "active",
      maintenanceMessage: null,
      seatLimit: null,
      moduleIds: ["audit", "documentation"],
      expectedRevision: 1,
    })
    expect(updated.moduleIds).toEqual(["audit", "documentation"])
  })

  it("validates seat limit bounds and message length", async () => {
    const service = createDeploymentControlService({
      persistence: new MemoryPersistence(),
      allowUnreleased: () => false,
    })

    await expect(
      service.updateDeploymentSettings({
        actorUserId: "master-1",
        serviceMode: "active",
        maintenanceMessage: null,
        seatLimit: 0,
        moduleIds: ["advancedRoles"],
        expectedRevision: 1,
      })
    ).rejects.toThrow()

    await expect(
      service.updateDeploymentSettings({
        actorUserId: "master-1",
        serviceMode: "active",
        maintenanceMessage: "x".repeat(501),
        seatLimit: 10,
        moduleIds: ["advancedRoles"],
        expectedRevision: 1,
      })
    ).rejects.toThrow()
  })

  it("unlocks unreleased modules only outside production or in dev/test", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("DEPLOYMENT_ENV", "production")
    vi.stubEnv("ALLOW_UNRELEASED_MODULES", "true")
    expect(canAllowUnreleasedModules()).toBe(false)

    vi.stubEnv("DEPLOYMENT_ENV", "staging")
    vi.stubEnv("ALLOW_UNRELEASED_MODULES", "false")
    expect(canAllowUnreleasedModules()).toBe(false)

    vi.stubEnv("ALLOW_UNRELEASED_MODULES", "true")
    expect(canAllowUnreleasedModules()).toBe(true)

    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("DEPLOYMENT_ENV", "production")
    expect(canAllowUnreleasedModules()).toBe(true)
  })

  it("toggles modules cleanly in module-registry helpers", () => {
    const allowedAll = getAllowedModuleMap(true)
    const enabledAudit = toggleModuleWithDependencies([], "audit", true, allowedAll)
    expect(enabledAudit).toEqual(["audit"])

    const disabledAudit = toggleModuleWithDependencies(
      enabledAudit,
      "audit",
      false,
      allowedAll
    )
    expect(disabledAudit).toEqual([])
  })

  it("ignores retired module ids in stored deployment_settings rows", async () => {
    const persistence = createPostgresDeploymentControlPersistence({
      execute: vi.fn(async () => [
        {
          service_mode: "active",
          maintenance_message: null,
          seat_limit: null,
          module_ids: ["projects", "salesOrders", "finance", "forecast", "advancedRoles", "documentation"],
          revision: 3,
          updated_by: null,
          updated_at: "2026-12-07T00:00:00.000Z",
        },
      ]),
    } as never)

    await expect(persistence.getSettings()).resolves.toMatchObject({
      moduleIds: ["advancedRoles", "documentation"],
      revision: 3,
    })
  })
})
