import "server-only"

export type ConcurrencyLimitReason = "queue_full" | "queue_timeout" | "aborted"

export class ConcurrencyLimitError extends Error {
  readonly reason: ConcurrencyLimitReason

  constructor(reason: ConcurrencyLimitReason, message?: string) {
    super(
      message ??
        (reason === "queue_full"
          ? "Concurrency queue is full"
          : reason === "queue_timeout"
            ? "Timed out waiting for a concurrency slot"
            : "Aborted while waiting for a concurrency slot")
    )
    this.name = "ConcurrencyLimitError"
    this.reason = reason
  }
}

export type ConcurrencyLimiterOptions = {
  maxConcurrent: number
  maxQueued: number
  queueTimeoutMs: number
}

type Waiter = {
  wake: () => void
  cancel: (reason: Exclude<ConcurrencyLimitReason, "queue_full">) => void
}

/**
 * Bounded FIFO semaphore for capping heavy backend work (such as headless
 * Chromium PDF rendering) without letting unbounded requests exhaust memory.
 */
export function createConcurrencyLimiter(options: ConcurrencyLimiterOptions) {
  const maxConcurrent = Math.max(1, Math.trunc(options.maxConcurrent))
  const maxQueued = Math.max(0, Math.trunc(options.maxQueued))
  const queueTimeoutMs = Math.max(0, Math.trunc(options.queueTimeoutMs))

  let active = 0
  const queue: Waiter[] = []

  function releaseNext(): void {
    while (queue.length > 0) {
      const next = queue.shift()
      if (next) {
        next.wake()
        return
      }
    }
    active = Math.max(0, active - 1)
  }

  function makeRelease(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      releaseNext()
    }
  }

  return {
    get activeCount() {
      return active
    },
    get queuedCount() {
      return queue.length
    },

    acquire(signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) {
        return Promise.reject(new ConcurrencyLimitError("aborted"))
      }

      if (active < maxConcurrent) {
        active += 1
        return Promise.resolve(makeRelease())
      }

      if (queue.length >= maxQueued) {
        return Promise.reject(new ConcurrencyLimitError("queue_full"))
      }

      return new Promise<() => void>((resolve, reject) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined

        const cleanup = () => {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          signal?.removeEventListener("abort", onAbort)
        }

        const waiter: Waiter = {
          wake: () => {
            if (settled) return
            settled = true
            cleanup()
            resolve(makeRelease())
          },
          cancel: (reason) => {
            if (settled) return
            settled = true
            cleanup()
            const index = queue.indexOf(waiter)
            if (index !== -1) queue.splice(index, 1)
            reject(new ConcurrencyLimitError(reason))
          },
        }

        const onAbort = () => waiter.cancel("aborted")

        if (queueTimeoutMs > 0) {
          timer = setTimeout(() => waiter.cancel("queue_timeout"), queueTimeoutMs)
          timer.unref?.()
        }
        signal?.addEventListener("abort", onAbort, { once: true })

        queue.push(waiter)
      })
    },
  }
}
