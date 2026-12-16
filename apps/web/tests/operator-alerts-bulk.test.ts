import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getServerContext: vi.fn(),
  updateSet: vi.fn(),
  updateReturning: vi.fn(),
  deleteReturning: vi.fn(),
}))

vi.mock("@/lib/server-context", () => ({
  getServerContext: mocks.getServerContext,
}))

vi.mock("@/server/services/platform-admin-db", () => ({
  writePlatformAudit: vi.fn(async () => undefined),
}))

vi.mock("@/db", () => ({
  db: {
    update: vi.fn(() => ({
      set: vi.fn((vals: unknown) => {
        mocks.updateSet(vals)
        return {
          where: vi.fn(() => ({
            returning: mocks.updateReturning,
          })),
        }
      }),
    })),
    delete: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: mocks.deleteReturning,
      })),
    })),
  },
  runInTenant: vi.fn(),
}))

import {
  purgeResolvedOperatorAlerts,
  reopenOperatorAlerts,
  resolveMatchingOperatorAlerts,
  resolveOperatorAlerts,
} from "@/server/services/operator-alerts"

describe("operator-alerts bulk operations & resolvedBy identity", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("rejects unauthenticated and non-superadmin callers", async () => {
    mocks.getServerContext.mockResolvedValueOnce(null)
    await expect(
      resolveOperatorAlerts(["00000000-0000-4000-8000-000000000001"])
    ).rejects.toThrow(/UNAUTHENTICATED/i)

    mocks.getServerContext.mockResolvedValueOnce({
      userId: "u-1",
      userEmail: "user@example.com",
      isSuperadmin: false,
    })
    await expect(
      resolveOperatorAlerts(["00000000-0000-4000-8000-000000000001"])
    ).rejects.toThrow(/platform master/i)

    mocks.getServerContext.mockResolvedValueOnce({
      userId: "v-1",
      userEmail: "vendor@example.com",
      isSuperadmin: false,
    })
    await expect(purgeResolvedOperatorAlerts(30)).rejects.toThrow(/platform master/i)
  })

  it("records readable userEmail instead of raw userId when resolving alerts", async () => {
    mocks.getServerContext.mockResolvedValue({
      userId: "master-raw-id",
      userEmail: "master@quandatics.com",
      isSuperadmin: true,
    })
    mocks.updateReturning.mockResolvedValueOnce([
      { id: "00000000-0000-4000-8000-000000000001" },
      { id: "00000000-0000-4000-8000-000000000002" },
    ])

    const res = await resolveOperatorAlerts([
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
    ])
    expect(res).toEqual({ resolvedCount: 2 })
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        resolvedBy: "master@quandatics.com",
      })
    )
  })

  it("supports resolveMatching, reopen, and purge operations", async () => {
    mocks.getServerContext.mockResolvedValue({
      userId: "master-raw-id",
      userEmail: "master@quandatics.com",
      isSuperadmin: true,
    })

    mocks.updateReturning.mockResolvedValueOnce([{ id: "a1" }, { id: "a2" }, { id: "a3" }])
    const matchRes = await resolveMatchingOperatorAlerts({
      severity: "warning",
      source: "mailer",
      search: "timeout",
    })
    expect(matchRes).toEqual({ resolvedCount: 3 })

    mocks.updateReturning.mockResolvedValueOnce([{ id: "a1" }])
    const reopenRes = await reopenOperatorAlerts(["a1"])
    expect(reopenRes).toEqual({ reopenedCount: 1 })
    expect(mocks.updateSet).toHaveBeenLastCalledWith({
      resolvedAt: null,
      resolvedBy: null,
    })

    mocks.deleteReturning.mockResolvedValueOnce([{ id: "a1" }, { id: "a2" }])
    const purgeRes = await purgeResolvedOperatorAlerts(30)
    expect(purgeRes).toEqual({ deletedCount: 2 })
  })
})
