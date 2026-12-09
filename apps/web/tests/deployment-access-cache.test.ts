import { describe, expect, it, vi } from "vitest"

vi.mock("@/db", () => ({
  db: {},
}))

import {
  createCachedDeploymentStateLoader,
  type DeploymentSettings,
} from "@/lib/deployment-control"

function settings(revision: number): DeploymentSettings {
  return {
    serviceMode: "active",
    maintenanceMessage: null,
    seatLimit: 25,
    moduleIds: ["advancedRoles", "documentation"],
    revision,
    updatedBy: null,
    updatedAt: new Date("2026-12-07T00:00:00.000Z"),
  }
}

describe("createCachedDeploymentStateLoader", () => {
  it("serves repeated reads inside TTL from memory and refreshes after TTL expires", async () => {
    let now = 1_000
    const loadState = vi
      .fn<() => Promise<DeploymentSettings | null>>()
      .mockResolvedValueOnce(settings(1))
      .mockResolvedValueOnce(settings(2))

    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 5_000,
      nowMs: () => now,
    })

    expect(await loader.get()).toMatchObject({ revision: 1 })
    now = 5_999
    expect(await loader.get()).toMatchObject({ revision: 1 })
    expect(loadState).toHaveBeenCalledTimes(1)

    now = 6_000
    expect(await loader.get()).toMatchObject({ revision: 2 })
    expect(loadState).toHaveBeenCalledTimes(2)
  })

  it("coalesces concurrent cache misses and does not cache null or thrown errors", async () => {
    const loadState = vi
      .fn<() => Promise<DeploymentSettings | null>>()
      .mockResolvedValueOnce(settings(7))
    const loader = createCachedDeploymentStateLoader(loadState, { ttlMs: 5_000 })

    const results = await Promise.all([loader.get(), loader.get(), loader.get()])
    expect(results.map((r) => r?.revision)).toEqual([7, 7, 7])
    expect(loadState).toHaveBeenCalledTimes(1)

    const transient = vi
      .fn<() => Promise<DeploymentSettings | null>>()
      .mockRejectedValueOnce(new Error("db hiccup"))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(settings(9))
    const errLoader = createCachedDeploymentStateLoader(transient, { ttlMs: 5_000 })

    await expect(errLoader.get()).rejects.toThrow("db hiccup")
    await expect(errLoader.get()).resolves.toBeNull()
    await expect(errLoader.get()).resolves.toMatchObject({ revision: 9 })
    expect(transient).toHaveBeenCalledTimes(3)
  })

  it("prevents an older in-flight read from repopulating cache after invalidate()", async () => {
    let resolveStale!: (value: DeploymentSettings | null) => void
    const loadState = vi
      .fn<() => Promise<DeploymentSettings | null>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStale = resolve
          })
      )
      .mockResolvedValueOnce(settings(11))
      .mockResolvedValueOnce(settings(12))

    let now = 10_000
    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 5_000,
      nowMs: () => now,
    })

    const inFlightStale = loader.get()
    loader.invalidate()

    const freshPromise = loader.get()
    resolveStale(settings(10))

    expect(await inFlightStale).toMatchObject({ revision: 10 })
    expect(await freshPromise).toMatchObject({ revision: 11 })

    // Advance within TTL: cache must hold revision 11, not overwritten by stale revision 10.
    now = 12_000
    expect(await loader.get()).toMatchObject({ revision: 11 })
    expect(loadState).toHaveBeenCalledTimes(2)
  })
})
