import { afterEach, describe, expect, it } from "vitest"
import {
  createFixedWindowRateLimiter,
  enforceApiRateLimit,
  resetApiRateLimiter,
} from "@/lib/api-rate-limit"

describe("createFixedWindowRateLimiter & enforceApiRateLimit", () => {
  afterEach(() => {
    resetApiRateLimiter()
  })

  it("tracks fixed-window counts, denies past limit, and resets after window expires", () => {
    let clock = 10_000
    const limiter = createFixedWindowRateLimiter({
      maxRequests: 2,
      windowMs: 60_000,
      nowMs: () => clock,
    })

    expect(limiter.consume("k1")).toMatchObject({ allowed: true, remaining: 1, limit: 2 })
    clock = 15_000
    expect(limiter.consume("k1")).toMatchObject({ allowed: true, remaining: 0, limit: 2 })

    const blocked = limiter.consume("k1")
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfterSeconds).toBe(55)

    // Advance past resetAtMs (10_000 + 60_000 = 70_000)
    clock = 70_000
    expect(limiter.consume("k1")).toMatchObject({ allowed: true, remaining: 1, limit: 2 })
  })

  it("bounds bucket map size and prunes expired buckets cleanly", () => {
    let clock = 1_000
    const limiter = createFixedWindowRateLimiter({
      maxRequests: 5,
      windowMs: 1_000,
      maxBuckets: 3,
      nowMs: () => clock,
    })

    limiter.consume("a")
    limiter.consume("b")
    limiter.consume("c")
    expect(limiter.size).toBe(3)

    // Within same window, inserting a 4th key evicts oldest without growing past maxBuckets
    limiter.consume("d")
    expect(limiter.size).toBe(3)

    // After window expires, expired entries are pruned before accepting new key
    clock = 2_500
    limiter.consume("e")
    expect(limiter.size).toBe(1)

    limiter.reset()
    expect(limiter.size).toBe(0)
  })

  it("isolates limits per API key and emits 429 with Retry-After, RateLimit, and CORS headers", async () => {
    const customLimiter = createFixedWindowRateLimiter({
      maxRequests: 1,
      windowMs: 60_000,
    })

    const ctx = { tenantId: "tenant-1", memberId: "member-1" }
    const makeReq = (token: string) =>
      new Request("https://erp.example/api/v1/leads", {
        headers: {
          authorization: `Bearer ${token}`,
          origin: "https://docs.quandatics.com",
        },
      })

    expect(enforceApiRateLimit(makeReq("qdk_alpha_token_1"), ctx, customLimiter)).toBeNull()
    expect(enforceApiRateLimit(makeReq("qdk_beta_token_2"), ctx, customLimiter)).toBeNull()

    const denied = enforceApiRateLimit(makeReq("qdk_alpha_token_1"), ctx, customLimiter)
    expect(denied).not.toBeNull()
    expect(denied!.status).toBe(429)
    expect(Number(denied!.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1)
    expect(denied!.headers.get("X-RateLimit-Limit")).toBe("1")
    expect(denied!.headers.get("X-RateLimit-Remaining")).toBe("0")
    expect(Number(denied!.headers.get("X-RateLimit-Reset"))).toBeGreaterThan(0)
    expect(denied!.headers.get("Access-Control-Allow-Origin")).toBe("https://docs.quandatics.com")
    expect(await denied!.json()).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many API requests. Please retry later.",
      },
    })
  })
})
