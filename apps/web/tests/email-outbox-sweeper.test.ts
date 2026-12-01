import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { startEmailOutboxSweeper } from "@/server/services/mailer"

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("startEmailOutboxSweeper", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("sweeps periodically, prevents overlapping runs, recovers after errors, and stops cleanly", async () => {
    const first = createDeferred()
    let calls = 0
    const sweep = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        await first.promise
        return
      }
      if (calls === 2) {
        throw new Error("Simulated transient DB failure")
      }
    })
    vi.spyOn(console, "error").mockImplementation(() => undefined)

    const sweeper = startEmailOutboxSweeper({ intervalMs: 50, sweep })

    // Tick 1 starts first sweep (blocked on deferred promise)
    await vi.advanceTimersByTimeAsync(50)
    expect(sweep).toHaveBeenCalledTimes(1)

    // Tick 2 fires while tick 1 is still in-flight -> skipped by single-flight guard
    await vi.advanceTimersByTimeAsync(50)
    expect(sweep).toHaveBeenCalledTimes(1)

    // Complete tick 1, then advance to tick 3 (errors are caught)
    first.resolve()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(50)
    expect(sweep).toHaveBeenCalledTimes(2)

    // Continues sweeping after an error
    await vi.advanceTimersByTimeAsync(50)
    expect(sweep).toHaveBeenCalledTimes(3)

    // Stop prevents any further sweeps
    sweeper.stop()
    await vi.advanceTimersByTimeAsync(200)
    expect(sweep).toHaveBeenCalledTimes(3)
  })
})
