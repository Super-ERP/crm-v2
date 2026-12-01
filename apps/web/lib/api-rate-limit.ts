import "server-only"
import { createHash } from "node:crypto"
import { NextResponse } from "next/server"
import { corsHeaders } from "@/lib/api-cors"

export type FixedWindowRateLimiterOptions = {
  maxRequests: number
  windowMs: number
  maxBuckets?: number
  nowMs?: () => number
}

export type RateLimitConsumeResult = {
  allowed: boolean
  limit: number
  remaining: number
  resetAtMs: number
  retryAfterSeconds: number
}

type Bucket = {
  count: number
  resetAtMs: number
}

/**
 * In-memory fixed-window rate limiter with bounded bucket storage and lazy
 * expired-window cleanup so memory stays capped under high key cardinality.
 */
export function createFixedWindowRateLimiter(options: FixedWindowRateLimiterOptions) {
  const maxRequests = Math.max(1, Math.trunc(options.maxRequests))
  const windowMs = Math.max(1, Math.trunc(options.windowMs))
  const maxBuckets = Math.max(1, Math.trunc(options.maxBuckets ?? 10_000))
  const nowMs = options.nowMs ?? (() => Date.now())
  const buckets = new Map<string, Bucket>()

  function evictIfNeeded(now: number): void {
    if (buckets.size < maxBuckets) return
    for (const [key, bucket] of buckets) {
      if (bucket.resetAtMs <= now) {
        buckets.delete(key)
      }
    }
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value
      if (oldestKey === undefined) break
      buckets.delete(oldestKey)
    }
  }

  return {
    get size() {
      return buckets.size
    },

    consume(key: string): RateLimitConsumeResult {
      const now = nowMs()
      const existing = buckets.get(key)

      if (!existing || existing.resetAtMs <= now) {
        buckets.delete(key)
        evictIfNeeded(now)
        const resetAtMs = now + windowMs
        buckets.set(key, { count: 1, resetAtMs })
        return {
          allowed: true,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - 1),
          resetAtMs,
          retryAfterSeconds: 0,
        }
      }

      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          limit: maxRequests,
          remaining: 0,
          resetAtMs: existing.resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000)),
        }
      }

      existing.count += 1
      return {
        allowed: true,
        limit: maxRequests,
        remaining: maxRequests - existing.count,
        resetAtMs: existing.resetAtMs,
        retryAfterSeconds: 0,
      }
    },

    reset(): void {
      buckets.clear()
    },
  }
}

function clampEnvInt(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name] || String(fallback))
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(parsed)))
}

const defaultApiLimiter = createFixedWindowRateLimiter({
  maxRequests: clampEnvInt("API_RATE_LIMIT_MAX", 120, 1, 10_000),
  windowMs: clampEnvInt("API_RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 3_600_000),
})

export function resetApiRateLimiter(): void {
  defaultApiLimiter.reset()
}

function bucketKeyForRequest(
  req: Request,
  ctx: { tenantId: string; memberId: string | null },
): string {
  const auth = req.headers.get("authorization") ?? ""
  const match = auth.match(/^Bearer\s+(qdk_[A-Za-z0-9_-]+)$/i)
  if (match) {
    return `key:${createHash("sha256").update(match[1]).digest("hex")}`
  }
  return `ctx:${ctx.tenantId}:${ctx.memberId ?? "system"}`
}

/**
 * Enforces per-API-key rate limits on `/api/v1/*` handlers, returning a 429
 * NextResponse with CORS and standard `RateLimit` headers when exceeded.
 */
export function enforceApiRateLimit(
  req: Request,
  ctx: { tenantId: string; memberId: string | null },
  limiter = defaultApiLimiter,
): NextResponse | null {
  const result = limiter.consume(bucketKeyForRequest(req, ctx))
  if (result.allowed) return null

  return NextResponse.json(
    { error: { code: "rate_limited", message: "Too many API requests. Please retry later." } },
    {
      status: 429,
      headers: {
        ...corsHeaders(req),
        "Retry-After": String(result.retryAfterSeconds),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(result.resetAtMs / 1000)),
      },
    }
  )
}
