import { describe, expect, it, vi } from "vitest"

vi.mock("@/server/services/platform-admin-db", () => ({
  writePlatformAudit: vi.fn(async () => undefined),
}))

import {
  assertContainerActionAllowed,
  calculateDockerCpuPercent,
  controlContainer,
  createDockerLogChunkParser,
  demuxDockerLogStream,
  getContainersSnapshot,
} from "@/server/services/platform-containers"

function encodeDockerFrame(streamByte: 1 | 2, payload: string): Buffer {
  const body = Buffer.from(payload, "utf8")
  const header = Buffer.alloc(8)
  header[0] = streamByte
  header.writeUInt32BE(body.length, 4)
  return Buffer.concat([header, body])
}

describe("platform-containers service", () => {
  it("demuxes Docker multiplexed stdout/stderr streams across split chunks and parses timestamps", () => {
    const combined = Buffer.concat([
      encodeDockerFrame(1, "2026-12-17T01:02:03.123456Z Server listening on :3000\n"),
      encodeDockerFrame(2, "2026-12-17T01:02:04Z WARN Slow query detected\nPartial"),
      encodeDockerFrame(2, " error line\n"),
    ])

    const demuxed = demuxDockerLogStream(combined)
    expect(demuxed).toEqual([
      {
        stream: "stdout",
        timestamp: "2026-12-17T01:02:03.123456Z",
        message: "Server listening on :3000",
      },
      {
        stream: "stderr",
        timestamp: "2026-12-17T01:02:04Z",
        message: "WARN Slow query detected",
      },
      {
        stream: "stderr",
        timestamp: null,
        message: "Partial error line",
      },
    ])

    // Split right in the middle of an 8-byte header
    const parser = createDockerLogChunkParser()
    const partA = parser.push(combined.subarray(0, 5))
    const partB = parser.push(combined.subarray(5, 25))
    const partC = parser.push(combined.subarray(25))
    const flushed = parser.flush()
    expect([...partA, ...partB, ...partC, ...flushed]).toEqual(demuxed)
  })

  it("handles TTY plain streams and calculates Docker CPU percentage safely", () => {
    const ttyLines = demuxDockerLogStream(
      Buffer.from("2026-12-17T00:00:00Z ready\nplain line\n"),
      true
    )
    expect(ttyLines).toEqual([
      { stream: "stdout", timestamp: "2026-12-17T00:00:00Z", message: "ready" },
      { stream: "stdout", timestamp: null, message: "plain line" },
    ])

    expect(
      calculateDockerCpuPercent({
        cpu_stats: {
          cpu_usage: { total_usage: 500_000_000, percpu_usage: [1, 2] },
          system_cpu_usage: 2_000_000_000,
          online_cpus: 2,
        },
        precpu_stats: {
          cpu_usage: { total_usage: 300_000_000 },
          system_cpu_usage: 1_000_000_000,
        },
      })
    ).toBe(40)

    expect(
      calculateDockerCpuPercent({
        cpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
        precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
      })
    ).toBeNull()
  })

  it("enforces container service allowlist, docker-proxy protection, and critical restart confirmations", () => {
    expect(() => assertContainerActionAllowed("docker-proxy", "restart")).toThrow(
      /disabled to protect ops socket/i
    )
    expect(() => assertContainerActionAllowed("unknown", "restart")).toThrow(
      /Unknown container service/i
    )
    expect(() => assertContainerActionAllowed("web", "restart", "wrong")).toThrow(
      /RESTART WEB/
    )
    expect(() => assertContainerActionAllowed("db", "restart", "")).toThrow(
      /RESTART DB/
    )
    expect(assertContainerActionAllowed("web", "restart", "RESTART WEB")).toBe("web")
    expect(assertContainerActionAllowed("db", "restart", "RESTART DB")).toBe("db")
    expect(assertContainerActionAllowed("gotenberg", "restart")).toBe("gotenberg")
    expect(assertContainerActionAllowed("backup", "start")).toBe("backup")
  })

  it("lists sibling containers from proxy and audits restarts cleanly", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/containers/json")) {
        return new Response(
          JSON.stringify([
            {
              Id: "cid-gotenberg",
              Names: ["/crm-gotenberg-1"],
              Image: "gotenberg/gotenberg:8",
              State: "running",
              Status: "Up 2 hours (healthy)",
              Labels: {
                "com.docker.compose.project": "crm-staging",
                "com.docker.compose.service": "gotenberg",
              },
            },
            {
              Id: "cid-other-proj",
              Names: ["/unrelated-web-1"],
              State: "running",
              Labels: {
                "com.docker.compose.project": "other",
                "com.docker.compose.service": "web",
              },
            },
          ]),
          { status: 200 }
        )
      }
      if (url.includes("/containers/cid-gotenberg/json")) {
        return new Response(
          JSON.stringify({
            Id: "cid-gotenberg",
            Name: "/crm-gotenberg-1",
            RestartCount: 1,
            State: {
              Status: "running",
              Health: { Status: "healthy" },
              StartedAt: "2026-12-17T00:00:00Z",
            },
          }),
          { status: 200 }
        )
      }
      if (url.includes("/containers/cid-gotenberg/stats")) {
        return new Response(
          JSON.stringify({
            memory_stats: { usage: 200 * 1024 * 1024, limit: 512 * 1024 * 1024 },
            pids_stats: { current: 14 },
          }),
          { status: 200 }
        )
      }
      if (url.includes("/containers/cid-gotenberg/restart") && init?.method === "POST") {
        return new Response(null, { status: 204 })
      }
      return new Response("Not found", { status: 404 })
    })

    const snap = await getContainersSnapshot({
      proxyUrl: "http://docker-proxy:2375",
      projectName: "crm-staging",
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(snap.configured).toBe(true)
    expect(snap.reachable).toBe(true)
    expect(snap.containers).toHaveLength(1)
    expect(snap.containers[0]).toMatchObject({
      service: "gotenberg",
      name: "crm-gotenberg-1",
      healthStatus: "healthy",
      restartCount: 1,
      pids: 14,
      restartable: true,
    })

    const res = await controlContainer("master-1", "gotenberg", "restart", null, {
      proxyUrl: "http://docker-proxy:2375",
      projectName: "crm-staging",
      fetchImpl: fetchMock as unknown as typeof fetch,
    })
    expect(res).toMatchObject({
      service: "gotenberg",
      action: "restart",
      selfRestartScheduled: false,
    })
  })
})
