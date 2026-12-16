import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  getDeploymentAccess: vi.fn(),
  getSessionCookie: vi.fn(),
  getSession: vi.fn(),
  userLimit: vi.fn(),
}))

vi.mock("@/lib/deployment-control", () => ({
  getDeploymentAccess: harness.getDeploymentAccess,
}))

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: harness.getSessionCookie,
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: harness.getSession,
    },
  },
}))

vi.mock("@/db/schema", () => ({
  user: {
    id: "user.id",
    isSuperadmin: "user.is_superadmin",
    isVendorSupport: "user.is_vendor_support",
  },
}))

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({})),
}))

vi.mock("@/db", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: harness.userLimit,
        })),
      })),
    })),
  },
}))

const MAINTENANCE_ACCESS = {
  mode: "maintenance" as const,
  reason: "Database upgrade in progress",
  maintenanceMessage: "Database upgrade in progress",
  writeAllowed: false,
  seatLimit: null,
  moduleIds: ["advancedRoles", "documentation"] as const,
  revision: 1,
}

describe("proxy maintenance routing", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    harness.getSessionCookie.mockReturnValue(null)
    harness.getSession.mockResolvedValue(null)
    harness.userLimit.mockResolvedValue([])
  })

  it("blocks non-exempt /api routes for non-admins in maintenance mode while allowing auth/health/superadmin and Platform Master", async () => {
    harness.getDeploymentAccess.mockResolvedValue(MAINTENANCE_ACCESS)

    const { proxy } = await import("@/proxy")

    const blockedApi = await proxy(new NextRequest("https://crm.example.com/api/v1/accounts"))
    expect(blockedApi.status).toBe(503)
    await expect(blockedApi.json()).resolves.toEqual({
      error: {
        code: "SERVICE_MAINTENANCE",
        message: "Database upgrade in progress",
      },
    })

    for (const path of ["/api/tenant-logo", "/api/files/1"]) {
      const unauthApi = await proxy(new NextRequest(`https://crm.example.com${path}`))
      expect(unauthApi.status).toBe(503)
    }

    for (const path of [
      "/api/health",
      "/api/auth/sign-in/email",
      "/api/superadmin/active-organization",
      "/sign-in",
      "/maintenance",
    ]) {
      const response = await proxy(new NextRequest(`https://crm.example.com${path}`))
      expect(response.status).toBe(200)
    }

    // Authenticated regular user is still blocked on app API routes and /api/v1/*
    harness.getSessionCookie.mockReturnValue("session-token")
    harness.getSession.mockResolvedValue({ user: { id: "user-1" } })
    harness.userLimit.mockResolvedValue([{ isSuperadmin: false, isVendorSupport: false }])

    expect((await proxy(new NextRequest("https://crm.example.com/api/tenant-logo"))).status).toBe(503)
    expect((await proxy(new NextRequest("https://crm.example.com/api/files/1"))).status).toBe(503)

    // Platform Master passes /api/tenant-logo and /api/files/1, while /api/v1/* stays 503
    harness.getSession.mockResolvedValue({ user: { id: "master-1" } })
    harness.userLimit.mockResolvedValue([{ isSuperadmin: true, isVendorSupport: false }])

    expect((await proxy(new NextRequest("https://crm.example.com/api/tenant-logo"))).status).toBe(200)
    expect((await proxy(new NextRequest("https://crm.example.com/api/files/1"))).status).toBe(200)
    expect((await proxy(new NextRequest("https://crm.example.com/api/v1/accounts"))).status).toBe(503)
  })

  it("routes page and RSC navigation properly during maintenance mode", async () => {
    harness.getDeploymentAccess.mockResolvedValue(MAINTENANCE_ACCESS)

    const { proxy } = await import("@/proxy")

    // Unauthenticated users hitting /dashboard or / redirect to /sign-in
    for (const path of ["/", "/dashboard"]) {
      const res = await proxy(new NextRequest(`https://crm.example.com${path}`))
      expect(res.status).toBe(307)
      expect(res.headers.get("location")).toBe("https://crm.example.com/sign-in")
    }

    // Authenticated non-admin redirects to /maintenance for full pages and soft RSC navigations
    harness.getSessionCookie.mockReturnValue("session-token")
    harness.getSession.mockResolvedValue({ user: { id: "user-1" } })
    harness.userLimit.mockResolvedValue([{ isSuperadmin: false, isVendorSupport: false }])

    for (const url of [
      "https://crm.example.com/",
      "https://crm.example.com/dashboard",
      "https://crm.example.com/leads?_rsc=abc",
    ]) {
      const res = await proxy(new NextRequest(url))
      expect(res.status).toBe(307)
      expect(res.headers.get("location")).toBe("https://crm.example.com/maintenance")
    }

    // Server Action POSTs with next-action header are not redirected to HTML /maintenance
    const actionReq = new NextRequest("https://crm.example.com/dashboard", {
      method: "POST",
      headers: { "next-action": "action-id" },
    })
    expect((await proxy(actionReq)).status).toBe(200)

    // Platform Master passes page routes in maintenance mode
    harness.getSession.mockResolvedValue({ user: { id: "master-1" } })
    harness.userLimit.mockResolvedValue([{ isSuperadmin: true, isVendorSupport: false }])

    expect((await proxy(new NextRequest("https://crm.example.com/"))).status).toBe(200)
    expect((await proxy(new NextRequest("https://crm.example.com/dashboard"))).status).toBe(200)
    expect((await proxy(new NextRequest("https://crm.example.com/admin"))).status).toBe(200)
  })

  it("redirects unauthenticated page requests to /sign-in when active", async () => {
    harness.getDeploymentAccess.mockResolvedValue({
      mode: "active",
      reason: "Service is active",
      maintenanceMessage: null,
      writeAllowed: true,
      seatLimit: null,
      moduleIds: ["advancedRoles", "documentation"],
      revision: 1,
    })

    const { proxy } = await import("@/proxy")
    const response = await proxy(new NextRequest("https://crm.example.com/admin"))
    expect(response.status).toBe(307)
    expect(response.headers.get("location")).toBe("https://crm.example.com/sign-in?callbackURL=%2Fadmin")
  })
})
