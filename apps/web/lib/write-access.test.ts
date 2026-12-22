import { describe, expect, it, vi } from "vitest"

import type { DeploymentAccess } from "@/lib/deployment-control"
import {
  createActionRunner,
  type RunActionOptions,
} from "@/lib/action-result"
import { hasStandingTenantAccess } from "@/lib/server-context"
import {
  LicenseReadOnlyError,
  createRouteWriteGuard,
  createWriteAccessGuard,
} from "@/lib/write-access"

function access(
  mode: DeploymentAccess["mode"],
  writeAllowed: boolean,
  reason = "test entitlement state"
): DeploymentAccess {
  return {
    mode,
    reason,
    maintenanceMessage: null,
    writeAllowed,
    seatLimit: 25,
    moduleIds: ["documentation"],
    revision: 7,
  }
}

describe("commercial write-access boundary", () => {
  it.each([
    ["active", true],
  ] as const)("allows business mutations in %s mode", async (mode, writeAllowed) => {
    const readAccess = vi.fn(async () => access(mode, writeAllowed))
    const guard = createWriteAccessGuard(readAccess)

    await expect(
      guard.assertWriteAllowed({ operation: "business_mutation" })
    ).resolves.toBeUndefined()
    expect(readAccess).toHaveBeenCalledOnce()
  })

  it.each([
    "Subscription is suspended",
    "Subscription is cancelled",
    "Lease grace period has ended",
    "No valid entitlement bundle is available",
    "Entitlement state is unavailable",
  ])("rejects a business mutation when %s", async (reason) => {
    const guard = createWriteAccessGuard(async () =>
      access("read_only", false, reason)
    )

    await expect(
      guard.assertWriteAllowed({ operation: "business_mutation" })
    ).rejects.toMatchObject({
      name: "LicenseReadOnlyError",
      code: "LICENSE_READ_ONLY",
      operation: "business_mutation",
      reason,
      recoveryDeadline: null,
    })
  })

  it.each([
    "export",
    "encrypted_backup",
    "platform_admin",
    "support_diagnostics",
  ] as const)("allows explicit operational operation %s without entitlement lookup", async (operation) => {
    const readAccess = vi.fn(async () => {
      throw new Error("unavailable")
    })
    const guard = createWriteAccessGuard(readAccess)

    await expect(guard.assertWriteAllowed({ operation })).resolves.toBeUndefined()
    expect(readAccess).not.toHaveBeenCalled()
  })

  it("default-denies a new business operation while read-only", async () => {
    const guard = createWriteAccessGuard(async () => access("read_only", false))

    await expect(
      guard.assertWriteAllowed({ operation: "business:future_bulk_mutation" })
    ).rejects.toBeInstanceOf(LicenseReadOnlyError)
  })

  it("fails closed when entitlement lookup throws", async () => {
    const guard = createWriteAccessGuard(async () => {
      throw new Error("database unavailable")
    })

    await expect(
      guard.assertWriteAllowed({ operation: "business_mutation" })
    ).rejects.toMatchObject({
      code: "LICENSE_READ_ONLY",
      reason: "Deployment settings are unavailable",
      recoveryDeadline: null,
    })
  })
})

describe("mutating server entrypoints", () => {
  it("types action-runner options as business operations only", () => {
    const business: RunActionOptions = { operation: "business:bulk_update" }
    const acceptsBusinessOptions = (_options: RunActionOptions) => undefined
    // @ts-expect-error operational exemptions require their explicit boundary
    acceptsBusinessOptions({ operation: "export" })
    // @ts-expect-error platform_admin requires its explicit boundary
    acceptsBusinessOptions({ operation: "platform_admin" })
    // @ts-expect-error diagnostic exemptions require their explicit boundary
    acceptsBusinessOptions({ operation: "support_diagnostics" })
    // @ts-expect-error auth exemptions require their explicit boundary
    acceptsBusinessOptions({ operation: "auth_sign_in" })

    expect(business.operation).toBe("business:bulk_update")
  })

  it.each([
    "export",
    "encrypted_backup",
    "platform_admin",
    "support_diagnostics",
    "auth_sign_in",
  ] as const)("rejects operational capability %s from an untyped action caller", async (operation) => {
    const checkWriteAccess = vi.fn(async () => undefined)
    const runAction = createActionRunner(checkWriteAccess)
    const work = vi.fn(async () => "exported")

    await expect(
      runAction(work, { operation } as unknown as RunActionOptions)
    ).resolves.toEqual({
      ok: false,
      error: "runAction only accepts business write operations",
    })
    expect(checkWriteAccess).not.toHaveBeenCalled()
    expect(work).not.toHaveBeenCalled()
  })

  it("central action runner rejects before business work with typed result", async () => {
    const guard = createWriteAccessGuard(async () =>
      access("read_only", false, "Subscription is suspended")
    )
    const runAction = createActionRunner(guard.assertWriteAllowed)
    const work = vi.fn(async () => "mutated")

    await expect(runAction(work)).resolves.toEqual({
      ok: false,
      code: "LICENSE_READ_ONLY",
      error: "This workspace is currently in read-only mode. Contact your administrator before making changes.",
    })
    expect(work).not.toHaveBeenCalled()
  })

  it("central action runner permits active business work", async () => {
    const guard = createWriteAccessGuard(async () => access("active", true))
    const runAction = createActionRunner(guard.assertWriteAllowed)

    await expect(runAction(async () => "saved")).resolves.toEqual({
      ok: true,
      data: "saved",
    })
  })

  it("direct route guard returns structured LICENSE_READ_ONLY 403", async () => {
    const guard = createWriteAccessGuard(async () =>
      access("read_only", false, "Lease grace period has ended")
    )
    const routeGuard = createRouteWriteGuard(guard.assertWriteAllowed)

    const response = await routeGuard({ operation: "api_business_mutation" })

    expect(response?.status).toBe(403)
    await expect(response?.json()).resolves.toEqual({
      error: {
        code: "LICENSE_READ_ONLY",
        message: "This workspace is currently in read-only mode. Contact your administrator before making changes.",
      },
    })
  })
})

describe("read context remains available", () => {
  it("keeps active membership access when legacy tenant licensing is inactive", () => {
    expect(hasStandingTenantAccess({
      status: "active",
      tenantSuspended: false,
      subscriptionInactive: true,
    })).toBe(true)
  })

  it.each([
    ["invited", false],
    ["disabled", false],
    ["active", true],
  ] as const)("respects %s membership independently of licensing", (status, expected) => {
    expect(hasStandingTenantAccess({
      status,
      tenantSuspended: false,
      subscriptionInactive: false,
    })).toBe(expected)
  })

  it("still denies a suspended tenant", () => {
    expect(hasStandingTenantAccess({
      status: "active",
      tenantSuspended: true,
      subscriptionInactive: false,
    })).toBe(false)
  })
})
