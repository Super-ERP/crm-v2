import { beforeEach, describe, expect, it, vi } from "vitest"

const adapter = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: vi.fn(() => ({ GET: adapter.get, POST: adapter.post })),
}))
vi.mock("@/lib/auth", () => ({ auth: { handler: vi.fn() } }))

import { POST } from "@/app/api/auth/[...all]/route"
import { createAuthPostHandler, resolveAuthPostOperation } from "@/app/api/auth/[...all]/post-handler"
import type { DeploymentAccess } from "@/lib/deployment-control"
import {
  createRouteWriteGuard,
  createWriteAccessGuard,
} from "@/lib/write-access"

function access(mode: "active" | "read_only"): DeploymentAccess {
  return {
    mode,
    reason: mode === "active" ? "Service is active" : "Workspace is read-only",
    maintenanceMessage: null,
    writeAllowed: mode === "active",
    seatLimit: 10,
    moduleIds: [],
    revision: 1,
  }
}

function request(path: string): Request {
  return new Request(`https://crm.example.test/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })
}

describe("Better Auth commercial POST boundary", () => {
  const betterAuth = vi.fn(async () => new Response(null, { status: 204 }))

  beforeEach(() => vi.clearAllMocks())

  it.each([
    ["/sign-in/email", "auth_sign_in"],
    ["/sign-in/oauth2", "auth_sign_in"],
    ["/sign-out", "auth_sign_out"],
    ["/request-password-reset", "auth_account_recovery"],
    ["/reset-password", "auth_account_recovery"],
    ["/reset-password/reset-token", "auth_account_recovery"],
    ["/send-verification-email", "auth_account_recovery"],
    ["/verify-password", "auth_account_security"],
    ["/change-password", "auth_account_security"],
    ["/revoke-session", "auth_session_security"],
    ["/revoke-sessions", "auth_session_security"],
    ["/revoke-other-sessions", "auth_session_security"],
    ["/organization/set-active", "auth_session_context"],
  ] as const)("allows %s in read-only as %s", async (path, operation) => {
    const commercial = createWriteAccessGuard(async () => access("read_only"))
    const post = createAuthPostHandler({
      handler: betterAuth,
      guardWrite: createRouteWriteGuard(commercial.assertWriteAllowed),
    })

    expect(resolveAuthPostOperation(path)).toBe(operation)
    await expect(post(request(path))).resolves.toMatchObject({ status: 204 })
    expect(betterAuth).toHaveBeenCalledOnce()
  })

  it("allows the configured Microsoft OAuth POST through the exported route", async () => {
    adapter.post.mockResolvedValueOnce(new Response(null, { status: 204 }))

    await expect(POST(request("/sign-in/oauth2"))).resolves.toMatchObject({
      status: 204,
    })
    expect(adapter.post).toHaveBeenCalledOnce()
  })

  it.each([
    "/organization/update",
    "/organization/invite-member",
    "/update-user",
    "/change-email",
    "/sign-in/social",
    "/unknown-future-mutation",
  ])("default-denies %s before Better Auth while read-only", async (path) => {
    const commercial = createWriteAccessGuard(async () => access("read_only"))
    const post = createAuthPostHandler({
      handler: betterAuth,
      guardWrite: createRouteWriteGuard(commercial.assertWriteAllowed),
    })

    const response = await post(request(path))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "LICENSE_READ_ONLY",
        message: "This workspace is currently in read-only mode. Contact your administrator before making changes.",
      },
    })
    expect(betterAuth).not.toHaveBeenCalled()
  })

  it("allows default-denied auth mutations while commercial writes are active", async () => {
    const commercial = createWriteAccessGuard(async () => access("active"))
    const post = createAuthPostHandler({
      handler: betterAuth,
      guardWrite: createRouteWriteGuard(commercial.assertWriteAllowed),
    })

    await expect(post(request("/organization/update"))).resolves.toMatchObject({
      status: 204,
    })
    expect(betterAuth).toHaveBeenCalledOnce()
  })
})
