import { beforeEach, describe, expect, it } from "vitest"

import {
  clearServerLogBuffer,
  getServerLogs,
  getServerLogStats,
  pushServerLog,
  scrubLogText,
  subscribeServerLogs,
} from "@/lib/server-log-buffer"

describe("server log buffer", () => {
  beforeEach(() => {
    clearServerLogBuffer()
  })

  it("scrubs database credentials, bearer tokens, cookies, and secret assignments", () => {
    const raw =
      'Error connecting postgres://postgres:SuperSecret99@db:5432/crm with Bearer eyJhbGci.payload.sig and password="my-pass" Cookie: session=abc123; token=tok_xyz'
    const scrubbed = scrubLogText(raw)
    expect(scrubbed).not.toContain("SuperSecret99")
    expect(scrubbed).not.toContain("eyJhbGci.payload.sig")
    expect(scrubbed).not.toContain("my-pass")
    expect(scrubbed).not.toContain("abc123")
    expect(scrubbed).not.toContain("tok_xyz")
    expect(scrubbed).toContain("[REDACTED]")

    const veryLong = "x".repeat(5000)
    const truncated = scrubLogText(veryLong)
    expect(truncated.length).toBeLessThan(4030)
    expect(truncated.endsWith("…[truncated]")).toBe(true)
  })

  it("bounds buffer capacity at 2000 entries and notifies subscribers", () => {
    const received: number[] = []
    const unsubscribe = subscribeServerLogs((entry) => {
      received.push(entry.id)
    })

    for (let i = 0; i < 2005; i += 1) {
      pushServerLog({
        level: i % 2 === 0 ? "info" : "warn",
        source: "console",
        message: `log-line-${i}`,
      })
    }
    unsubscribe()

    pushServerLog({
      level: "error",
      source: "system",
      message: "after-unsubscribe",
    })

    expect(received.length).toBe(2005)
    const stats = getServerLogStats()
    expect(stats.count).toBe(2000)

    const onlyErrors = getServerLogs({ level: "error" })
    expect(onlyErrors).toHaveLength(1)
    expect(onlyErrors[0]?.message).toBe("after-unsubscribe")

    const searchRes = getServerLogs({ search: "log-line-2004", limit: 50 })
    expect(searchRes).toHaveLength(1)

    const cleared = clearServerLogBuffer()
    expect(cleared.clearedCount).toBe(2000)
    expect(getServerLogStats().count).toBe(0)
  })
})
