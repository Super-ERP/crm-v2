import { canonicalJson, evaluateLease, type EntitlementLease } from "@crm/control-protocol"
import { describe, expect, it, vi } from "vitest"
import {
  createCachedDeploymentStateLoader,
  type DeploymentEntitlementState,
} from "@/lib/deployment-control"

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeState(
  revision: number,
  options?: {
    issuedAt?: string
    leaseExpiresAt?: string
    graceUntil?: string
    serviceEnabled?: boolean
  },
): DeploymentEntitlementState {
  const issuedAt = options?.issuedAt ?? "2026-08-10T00:00:00.000Z"
  const leaseExpiresAt = options?.leaseExpiresAt ?? "2026-08-11T00:00:00.000Z"
  const graceUntil = options?.graceUntil ?? "2026-08-18T00:00:00.000Z"
  const payload: EntitlementLease = {
    schemaVersion: 3,
    revision,
    keyId: "vendor-key-1",
    leaseId: `lease-${revision}`,
    clientId: "client-1",
    deploymentId: "11111111-1111-4111-8111-111111111111",
    issuedAt,
    leaseExpiresAt,
    contractStartsAt: "2026-08-01T00:00:00.000Z",
    contractEndsAt: "2027-08-01T00:00:00.000Z",
    graceUntil,
    subscriptionStatus: "active",
    planId: "enterprise",
    maxActiveUsers: 25,
    moduleIds: ["projects"],
    addonIds: [],
    configurationVersion: `cfg-${revision}`,
    releaseChannel: "stable",
    minimumSupportedAppVersion: "1.0.0",
    serviceEnabled: options?.serviceEnabled ?? true,
    serviceRevision: revision,
  }
  const envelope = {
    keyId: "vendor-key-1",
    payload,
    signature: "sig-test",
  }
  return {
    deploymentId: payload.deploymentId,
    revision,
    canonicalEnvelope: canonicalJson(envelope),
    canonicalPayload: canonicalJson(payload),
    envelope,
    keyId: payload.keyId,
    issuedAt: new Date(issuedAt),
    leaseExpiresAt: new Date(leaseExpiresAt),
    contractStartsAt: new Date(payload.contractStartsAt),
    contractEndsAt: new Date(payload.contractEndsAt),
    graceUntil: new Date(graceUntil),
    subscriptionStatus: payload.subscriptionStatus,
    seatLimit: payload.maxActiveUsers,
    moduleIds: payload.moduleIds,
    greatestTrustedAt: new Date(issuedAt),
  }
}

describe("createCachedDeploymentStateLoader", () => {
  it("serves hits within ttlMs and refreshes once ttlMs elapses", async () => {
    let clock = 1_000
    const loadState = vi
      .fn<(observedAt: Date) => Promise<DeploymentEntitlementState | null>>()
      .mockResolvedValueOnce(makeState(1))
      .mockResolvedValueOnce(makeState(2))

    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 5_000,
      nowMs: () => clock,
    })

    const first = await loader.get(new Date(clock))
    expect(first?.revision).toBe(1)
    expect(loadState).toHaveBeenCalledTimes(1)

    clock = 5_999
    const hit = await loader.get(new Date(clock))
    expect(hit?.revision).toBe(1)
    expect(loadState).toHaveBeenCalledTimes(1)

    clock = 6_000
    const refreshed = await loader.get(new Date(clock))
    expect(refreshed?.revision).toBe(2)
    expect(loadState).toHaveBeenCalledTimes(2)
  })

  it("coalesces concurrent cold reads into a single upstream load", async () => {
    const deferred = createDeferred<DeploymentEntitlementState | null>()
    const loadState = vi.fn(async () => deferred.promise)
    const loader = createCachedDeploymentStateLoader(loadState, { ttlMs: 5_000 })

    const p1 = loader.get(new Date(1_000))
    const p2 = loader.get(new Date(1_001))
    const p3 = loader.get(new Date(1_002))

    expect(loadState).toHaveBeenCalledTimes(1)
    deferred.resolve(makeState(7))

    const results = await Promise.all([p1, p2, p3])
    expect(results.map((r) => r?.revision)).toEqual([7, 7, 7])
  })

  it("prevents stale in-flight reads from repopulating the cache after invalidate()", async () => {
    const staleRead = createDeferred<DeploymentEntitlementState | null>()
    const freshRead = createDeferred<DeploymentEntitlementState | null>()
    const loadState = vi
      .fn<(observedAt: Date) => Promise<DeploymentEntitlementState | null>>()
      .mockImplementationOnce(() => staleRead.promise)
      .mockImplementationOnce(() => freshRead.promise)
      .mockResolvedValueOnce(makeState(9))

    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 5_000,
      nowMs: () => 1_000,
    })

    // Start slow read of old revision 1
    const firstPromise = loader.get(new Date(1_000))
    expect(loadState).toHaveBeenCalledTimes(1)

    // Kill-switch or entitlement update lands while old read is in flight
    loader.invalidate()

    // Concurrent read after invalidation starts a fresh generation read
    const secondPromise = loader.get(new Date(1_000))
    expect(loadState).toHaveBeenCalledTimes(2)

    // Old read resolves first with stale revision 1 — must NOT pollute cache
    staleRead.resolve(makeState(1))
    await expect(firstPromise).resolves.toMatchObject({ revision: 1 })

    // Fresh read resolves with disabled revision 9
    freshRead.resolve(makeState(9, { serviceEnabled: false }))
    await expect(secondPromise).resolves.toMatchObject({
      revision: 9,
      envelope: { payload: { serviceEnabled: false } },
    })

    // Subsequent hit returns revision 9, never stale revision 1
    const hit = await loader.get(new Date(1_100))
    expect(hit?.revision).toBe(9)
    expect(loadState).toHaveBeenCalledTimes(2)
  })

  it("never caches null states or rejected loads", async () => {
    const loadState = vi
      .fn<(observedAt: Date) => Promise<DeploymentEntitlementState | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("transient db error"))
      .mockResolvedValueOnce(makeState(3))

    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 5_000,
      nowMs: () => 1_000,
    })

    await expect(loader.get(new Date(1_000))).resolves.toBeNull()
    await expect(loader.get(new Date(1_001))).rejects.toThrow("transient db error")
    await expect(loader.get(new Date(1_002))).resolves.toMatchObject({ revision: 3 })
    expect(loadState).toHaveBeenCalledTimes(3)
  })

  it("evaluates live expiry transitions even when state comes from cache", async () => {
    const cachedState = makeState(4, {
      issuedAt: "2026-08-10T00:00:00.000Z",
      leaseExpiresAt: "2026-08-11T00:00:00.000Z",
      graceUntil: "2026-08-18T00:00:00.000Z",
    })
    let clock = Date.parse("2026-08-10T23:59:59.000Z")
    const loadState = vi.fn(async () => cachedState)
    const loader = createCachedDeploymentStateLoader(loadState, {
      ttlMs: 10_000,
      nowMs: () => clock,
    })

    const beforeExpiry = (await loader.get(new Date(clock)))!
    expect(
      evaluateLease(beforeExpiry.envelope.payload, {
        currentTime: new Date(clock),
        greatestTrustedTime: beforeExpiry.greatestTrustedAt,
      }).mode,
    ).toBe("active")

    // Move past leaseExpiresAt within cache TTL
    clock = Date.parse("2026-08-11T00:00:01.000Z")
    const afterExpiry = (await loader.get(new Date(clock)))!
    expect(loadState).toHaveBeenCalledTimes(1)
    expect(
      evaluateLease(afterExpiry.envelope.payload, {
        currentTime: new Date(clock),
        greatestTrustedTime: afterExpiry.greatestTrustedAt,
      }).mode,
    ).toBe("grace")

    // Move past graceUntil -> read_only
    clock = Date.parse("2026-08-18T00:00:01.000Z")
    expect(
      evaluateLease(afterExpiry.envelope.payload, {
        currentTime: new Date(clock),
        greatestTrustedTime: afterExpiry.greatestTrustedAt,
      }).mode,
    ).toBe("read_only")
  })
})
