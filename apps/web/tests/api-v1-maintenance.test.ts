import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getDeploymentAccess: vi.fn(),
  getServerContext: vi.fn(),
}))

vi.mock("@/lib/deployment-control", () => ({
  getDeploymentAccess: mocks.getDeploymentAccess,
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: vi.fn(),
      setActiveOrganization: vi.fn(),
    },
  },
}))

vi.mock("@/db", () => ({
  db: { execute: vi.fn(), select: vi.fn() },
  runInTenant: vi.fn(),
}))

vi.mock("@/db/schema", () => ({
  user: {},
  member: {},
  membershipProfiles: {},
  memberRoles: {},
  roles: {},
  rolePermissions: {},
  permissions: {},
  organization: {},
  tenantSettings: {},
  attachments: {},
}))

vi.mock("@/lib/api-rate-limit", () => ({
  enforceApiRateLimit: vi.fn(() => null),
}))

vi.mock("@/lib/api-readers", () => ({
  API_RESOURCES: {},
}))

vi.mock("@/lib/api-module-guard", () => ({
  withApiResourceEntitlement: vi.fn(),
}))

vi.mock("@/lib/modules.server", () => ({
  ModuleAccessDeniedError: class ModuleAccessDeniedError extends Error {},
}))

vi.mock("@/lib/storage", () => ({
  storage: { get: vi.fn() },
}))

import { GET as getApiResourceList } from "@/app/api/v1/[resource]/route"

describe("REST API direct maintenance handling", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("returns 503 service_maintenance when getApiContext throws MaintenanceModeError", async () => {
    mocks.getDeploymentAccess.mockResolvedValue({
      mode: "maintenance",
      reason: "Upgrade window",
      maintenanceMessage: "Upgrade window",
      writeAllowed: false,
      seatLimit: null,
      moduleIds: ["advancedRoles", "documentation"],
      revision: 1,
    })

    const req = new Request("https://crm.example.com/api/v1/accounts", {
      headers: { Authorization: "Bearer qdk_testtoken" },
    })
    const res = await getApiResourceList(req, {
      params: Promise.resolve({ resource: "accounts" }),
    })

    expect(res.status).toBe(503)
    await expect(res.json()).resolves.toEqual({
      error: {
        code: "service_maintenance",
        message: "Upgrade window",
      },
    })
  })
})
