import { afterEach, describe, expect, it, vi } from "vitest"
import { ConcurrencyLimitError, createConcurrencyLimiter } from "@/lib/concurrency-limiter"

vi.mock("@/app/(app)/quotations/actions", () => ({
  getQuotationDocument: vi.fn(async () => ({
    quotation: { quoteNumber: "Q-2026-001" },
  })),
}))

vi.mock("@/lib/server-context", () => ({
  MaintenanceModeError: class MaintenanceModeError extends Error {},
}))

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("createConcurrencyLimiter", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it("caps concurrency, drains waiters in FIFO order, and enforces idempotent release", async () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 2,
      maxQueued: 3,
      queueTimeoutMs: 5_000,
    })
    const order: string[] = []

    const r1 = await limiter.acquire()
    const r2 = await limiter.acquire()
    expect(limiter.activeCount).toBe(2)

    const p3 = limiter.acquire().then((rel) => {
      order.push("waiter-1")
      return rel
    })
    const p4 = limiter.acquire().then((rel) => {
      order.push("waiter-2")
      return rel
    })
    expect(limiter.queuedCount).toBe(2)

    // Calling release twice on slot 1 only frees one slot
    r1()
    r1()
    const r3 = await p3
    expect(order).toEqual(["waiter-1"])
    expect(limiter.activeCount).toBe(2)
    expect(limiter.queuedCount).toBe(1)

    r2()
    const r4 = await p4
    expect(order).toEqual(["waiter-1", "waiter-2"])
    expect(limiter.activeCount).toBe(2)
    expect(limiter.queuedCount).toBe(0)

    r3()
    r4()
    expect(limiter.activeCount).toBe(0)
  })

  it("rejects immediately when the queue is full", async () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueued: 1,
      queueTimeoutMs: 5_000,
    })

    const r1 = await limiter.acquire()
    const queued = limiter.acquire()

    await expect(limiter.acquire()).rejects.toMatchObject({
      name: "ConcurrencyLimitError",
      reason: "queue_full",
    })

    r1()
    const r2 = await queued
    r2()
  })

  it("rejects timed-out queued waiters without leaking slots", async () => {
    vi.useFakeTimers()
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueued: 2,
      queueTimeoutMs: 50,
    })

    const r1 = await limiter.acquire()
    const waiter = limiter.acquire()
    const assertion = expect(waiter).rejects.toMatchObject({
      name: "ConcurrencyLimitError",
      reason: "queue_timeout",
    })

    await vi.advanceTimersByTimeAsync(50)
    await assertion
    expect(limiter.queuedCount).toBe(0)
    expect(limiter.activeCount).toBe(1)

    r1()
    expect(limiter.activeCount).toBe(0)
  })

  it("removes aborted waiters immediately without consuming a slot", async () => {
    const limiter = createConcurrencyLimiter({
      maxConcurrent: 1,
      maxQueued: 2,
      queueTimeoutMs: 5_000,
    })

    const preAborted = new AbortController()
    preAborted.abort()
    await expect(limiter.acquire(preAborted.signal)).rejects.toBeInstanceOf(ConcurrencyLimitError)
    expect(limiter.activeCount).toBe(0)

    const r1 = await limiter.acquire()
    const controller = new AbortController()
    const queued = limiter.acquire(controller.signal)
    expect(limiter.queuedCount).toBe(1)

    controller.abort()
    await expect(queued).rejects.toMatchObject({
      name: "ConcurrencyLimitError",
      reason: "aborted",
    })
    expect(limiter.queuedCount).toBe(0)

    r1()
    expect(limiter.activeCount).toBe(0)
  })

  it("returns 503 with Retry-After when /api/quotations/[id]/pdf renderer capacity is full", async () => {
    vi.stubEnv("GOTENBERG_MAX_CONCURRENT", "1")
    vi.resetModules()

    const fetchDeferreds: Array<ReturnType<typeof createDeferred<Response>>> = []
    const fetchMock = vi.fn(() => {
      const deferred = createDeferred<Response>()
      fetchDeferreds.push(deferred)
      return deferred.promise
    })
    vi.stubGlobal("fetch", fetchMock)

    const { GET } = await import("@/app/api/quotations/[id]/pdf/route")

    const makeRequest = () =>
      GET(new Request("http://localhost:3000/api/quotations/q-1/pdf"), {
        params: Promise.resolve({ id: "q-1" }),
      })

    // 1 active + 12 queued fills Gotenberg limiter capacity (13 in flight)
    const activeAndQueued: Array<Promise<Response>> = []
    for (let i = 0; i < 13; i += 1) {
      activeAndQueued.push(makeRequest())
    }
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    // 14th concurrent request is rejected immediately with 503 + Retry-After
    const busyResponse = await makeRequest()
    expect(busyResponse.status).toBe(503)
    expect(busyResponse.headers.get("Retry-After")).toBe("5")
    expect(busyResponse.headers.get("Cache-Control")).toBe("no-store")
    expect(await busyResponse.json()).toEqual({
      error: "PDF renderer is busy. Please retry shortly.",
    })

    // Release all in-flight renders cleanly
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%%EOF")
    let settledCount = 0
    const allResponses = Promise.all(activeAndQueued)
    while (settledCount < 13) {
      await vi.waitFor(() => expect(fetchDeferreds.length).toBeGreaterThan(settledCount))
      fetchDeferreds[settledCount]!.resolve(new Response(pdfBytes, { status: 200 }))
      settledCount += 1
    }

    const completed = await allResponses
    expect(completed.every((res) => res.status === 200)).toBe(true)
  })
})
