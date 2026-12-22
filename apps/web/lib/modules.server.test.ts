import { ModuleIdSchema } from "@/lib/deployment-control"
import { describe, expect, it, vi } from "vitest"

import {
  COMPILED_MODULE_MAP,
  MODULE_IDS,
  createDisabledModuleMap,
  filterPermissionGroups,
  isDependencyClosed,
  validateModuleComposition,
  type ModuleMap,
} from "@/lib/module-registry"
import {
  ModuleAccessDeniedError,
  createEntitledModuleGate,
} from "@/lib/modules.server"
import type { DeploymentAccess } from "@/lib/deployment-control"
import { withApiResourceEntitlement } from "@/lib/api-module-guard"
import { requireAttachableEntitlement } from "@/lib/access-scope"
import { createModuleRouteGuard } from "@/lib/module-guard"

const allCompiled = Object.fromEntries(
  MODULE_IDS.map((id) => [id, true])
) as ModuleMap

function access(
  moduleIds: DeploymentAccess["moduleIds"],
  mode: DeploymentAccess["mode"] = "active"
): DeploymentAccess {
  return {
    mode,
    reason: "test",
    maintenanceMessage: null,
    writeAllowed: mode === "active",
    seatLimit: 25,
    moduleIds,
    revision: 1,
  }
}

describe("module registry", () => {
  it("matches the deployment-control module schema exactly", () => {
    expect(MODULE_IDS).toEqual(ModuleIdSchema.options)
  })

  it("creates a complete fail-closed map", () => {
    expect(createDisabledModuleMap()).toEqual({
      audit: false,
      advancedRoles: false,
      documentation: false,
    })
  })

  it.each([
    [["audit"], true],
    [["audit", "advancedRoles", "documentation"], true],
  ] as const)("checks dependency closure for %j", (ids, expected) => {
    expect(isDependencyClosed([...ids])).toBe(expected)
  })

  it("filters module-owned permission groups from a serialisable map", () => {
    const groups = [
      { group: "Core" },
      { group: "Audit", module: "audit" as const },
      { group: "Roles", module: "advancedRoles" as const },
    ]
    const modules = { ...createDisabledModuleMap(), audit: true }

    expect(filterPermissionGroups(groups, modules)).toEqual([
      { group: "Core" },
      { group: "Audit", module: "audit" },
    ])
  })

  it("allows a dependency-closed reduced development image", () => {
    const original = COMPILED_MODULE_MAP.documentation
    COMPILED_MODULE_MAP.documentation = false
    try {
      expect(validateModuleComposition()).toEqual([])
    } finally {
      COMPILED_MODULE_MAP.documentation = original
    }
  })
})

describe("runtime module gate", () => {
  it.each(["active", "read_only", "maintenance"] as const)(
    "preserves configured module ownership in %s mode",
    async (mode) => {
      const gate = createEntitledModuleGate(
        async () => access(["audit", "advancedRoles"], mode),
        allCompiled
      )

      await expect(gate.getEntitledModuleMap()).resolves.toMatchObject({
        audit: true,
        advancedRoles: true,
        documentation: false,
      })
    }
  )

  it("fails closed when entitlement state is unavailable", async () => {
    const gate = createEntitledModuleGate(
      async () => {
        throw new Error("database unavailable")
      },
      allCompiled
    )

    await expect(gate.getEntitledModuleMap()).resolves.toEqual(
      createDisabledModuleMap()
    )
  })

  it("never lets build capability create commercial access", async () => {
    const gate = createEntitledModuleGate(async () => access([]), allCompiled)

    expect((await gate.getEntitledModuleMap()).documentation).toBe(false)
  })

  it("makes every signed module available in the standard image", async () => {
    const gate = createEntitledModuleGate(async () => access([...MODULE_IDS]))

    expect(await gate.getEntitledModuleMap()).toEqual(
      Object.fromEntries(MODULE_IDS.map((id) => [id, true]))
    )
  })

  it("degrades gracefully when entitlement module is missing from the image", async () => {
    const compiled = { ...allCompiled, documentation: false }
    const gate = createEntitledModuleGate(
      async () => access(["documentation", "audit"]),
      compiled
    )

    const result = await gate.getEntitledModuleMap()
    expect(result.documentation).toBe(false)
    expect(result.audit).toBe(true)
  })

  it("reads revised ownership again for a fresh entrypoint", async () => {
    let moduleIds: DeploymentAccess["moduleIds"] = ["audit"]
    const gate = createEntitledModuleGate(async () => access(moduleIds), allCompiled)

    expect((await gate.getEntitledModuleMap()).audit).toBe(true)
    moduleIds = []
    expect((await gate.getEntitledModuleMap()).audit).toBe(false)
  })

  it("denies before protected work begins", async () => {
    const work = vi.fn()
    const gate = createEntitledModuleGate(async () => access([]), allCompiled)

    await expect(gate.withEntitledModule("audit", work)).rejects.toEqual(
      new ModuleAccessDeniedError("audit")
    )
    expect(work).not.toHaveBeenCalled()
  })
})

describe("optional REST resources", () => {
  it("denies before tenant resource work starts", async () => {
    const work = vi.fn()
    const deny = vi.fn(async () => {
      throw new ModuleAccessDeniedError("audit")
    })

    await expect(
      withApiResourceEntitlement({ module: "audit" }, work, deny)
    ).rejects.toBeInstanceOf(ModuleAccessDeniedError)
    expect(work).not.toHaveBeenCalled()
  })

  it("does not gate core resources", async () => {
    const requireModule = vi.fn()

    await expect(
      withApiResourceEntitlement({}, async () => "core", requireModule)
    ).resolves.toBe("core")
    expect(requireModule).not.toHaveBeenCalled()
  })
})

describe("module-owned attachments", () => {
  it("does not gate core attachment types", async () => {
    await expect(requireAttachableEntitlement("funnel")).resolves.toBeUndefined()
  })
})

describe("optional page routes", () => {
  it("redirects before rendering a disabled route", async () => {
    const redirect = vi.fn()
    const guard = createModuleRouteGuard(
      async () => {
        throw new ModuleAccessDeniedError("documentation")
      },
      redirect
    )

    await guard("documentation")
    expect(redirect).toHaveBeenCalledWith("/dashboard")
  })
})
