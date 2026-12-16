import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { oauthCallbackUrl, safeCallbackUrl, signInPath } from "@/lib/safe-callback-url"

const mocks = vi.hoisted(() => ({ mode: "normal" }))
vi.mock("@/db", () => ({ db: {} }))
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }))
vi.mock("@/lib/deployment-control", () => ({ getDeploymentAccess: async () => ({ mode: mocks.mode }) }))
import { proxy } from "@/proxy"

describe("safeCallbackUrl", () => {
  it.each(["/dashboard", "/funnel/1?tab=products", "/approvals?tab=incoming&kind=stage&id=1", "/search?q=https://x.test", "/a#b"])(
    "keeps the same-origin path %s", value => expect(safeCallbackUrl(value)).toBe(value))

  it.each([
    null, undefined, "", "dashboard", "//evil.test", "///evil.test", "/\\evil.test", "\\\\evil.test", "/a\\b",
    "https://evil.test", "http:/evil.test", "javascript:alert(1)", " /dashboard", "/\t/evil.test", "/\n/evil.test",
    "/a\u0000b", "/a\u007fb", "/./\/evil.test", "/..//evil.test", "/sign-in", "/sign-in?callbackURL=/x",
  ])("falls back to the dashboard for %j", value => expect(safeCallbackUrl(value)).toBe("/dashboard"))

  it("encodes the target into the sign-in path", () => {
    expect(signInPath("/funnel/1?a=1&b=2")).toBe("/sign-in?callbackURL=%2Ffunnel%2F1%3Fa%3D1%26b%3D2")
    expect(signInPath("//evil.test")).toBe("/sign-in")
    expect(signInPath("/")).toBe("/sign-in")
  })
})

describe("oauthCallbackUrl", () => {
  it("encodes query characters the auth library refuses", () => {
    expect(oauthCallbackUrl("/funnel?q=a:b,c~d&x=%20#top")).toBe("/funnel?q=a%3Ab%2Cc%7Ed&x=%20")
    expect(oauthCallbackUrl("/funnel/1?tab=products")).toBe("/funnel/1?tab=products")
    expect(oauthCallbackUrl("//evil.test")).toBe("/dashboard")
    expect(oauthCallbackUrl("/%2fevil.test")).toBe("/dashboard")
  })
})

describe("signed-out redirect", () => {
  beforeEach(() => { mocks.mode = "normal" })
  it.each(["normal", "maintenance"])("keeps the requested page in %s mode", async mode => {
    mocks.mode = mode
    const response = await proxy(new NextRequest("https://crm.test/funnel/1?tab=products"))
    const target = new URL(response.headers.get("location")!)
    expect(target.origin + target.pathname).toBe("https://crm.test/sign-in")
    expect(target.searchParams.get("callbackURL")).toBe("/funnel/1?tab=products")
  })
})
