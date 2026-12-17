import "server-only"

import * as os from "node:os"

import { env } from "@/lib/env"
import { writePlatformAudit } from "./platform-admin-db"
import type {
  ContainerInfoRow,
  ContainerLogLine,
  ContainerServiceName,
  ContainersSnapshot,
} from "./platform-admin-types"

export const ALLOWED_CONTAINER_SERVICES = [
  "web",
  "db",
  "gateway",
  "gotenberg",
  "backup",
  "docker-proxy",
] as const satisfies readonly ContainerServiceName[]

export const RESTARTABLE_CONTAINER_SERVICES = new Set<ContainerServiceName>([
  "web",
  "db",
  "gateway",
  "gotenberg",
  "backup",
])

const CRITICAL_CONFIRM_PHRASES: Partial<Record<ContainerServiceName, string>> = {
  db: "RESTART DB",
  web: "RESTART WEB",
}

const SERVICE_ORDER = new Map<ContainerServiceName, number>(
  ALLOWED_CONTAINER_SERVICES.map((svc, idx) => [svc, idx])
)

const ALLOWED_SERVICE_SET = new Set<string>(ALLOWED_CONTAINER_SERVICES)

export function isAllowedContainerService(
  value: string
): value is ContainerServiceName {
  return ALLOWED_SERVICE_SET.has(value)
}

export function splitDockerTimestampLine(rawLine: string): {
  timestamp: string | null
  message: string
} {
  const match = rawLine.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+(.*)$/
  )
  if (!match) {
    return { timestamp: null, message: rawLine }
  }
  return { timestamp: match[1]!, message: match[2]! }
}

export function createDockerLogChunkParser() {
  let buf = Buffer.alloc(0)
  let detectedRaw: boolean | null = null
  const pending = { stdout: "", stderr: "" }

  function pushLines(
    stream: "stdout" | "stderr",
    text: string,
    out: ContainerLogLine[]
  ) {
    const combined = pending[stream] + text
    const parts = combined.split(/\r?\n/)
    pending[stream] = parts.pop() ?? ""
    for (const line of parts) {
      if (!line) continue
      const parsed = splitDockerTimestampLine(line)
      out.push({ stream, timestamp: parsed.timestamp, message: parsed.message })
    }
  }

  return {
    push(chunk: Uint8Array): ContainerLogLine[] {
      if (chunk.length === 0) return []
      buf = Buffer.concat([buf, Buffer.from(chunk)])
      const out: ContainerLogLine[] = []
      if (detectedRaw === null && buf.length >= 8) {
        const isMultiplexHeader =
          (buf[0] === 0 || buf[0] === 1 || buf[0] === 2) &&
          buf[1] === 0 &&
          buf[2] === 0 &&
          buf[3] === 0
        detectedRaw = !isMultiplexHeader
      }
      if (detectedRaw) {
        pushLines("stdout", buf.toString("utf8"), out)
        buf = Buffer.alloc(0)
        return out
      }
      let offset = 0
      while (offset + 8 <= buf.length) {
        const streamByte = buf[offset]!
        const headerValid =
          (streamByte === 0 || streamByte === 1 || streamByte === 2) &&
          buf[offset + 1] === 0 &&
          buf[offset + 2] === 0 &&
          buf[offset + 3] === 0
        if (!headerValid) {
          pushLines("stdout", buf.subarray(offset).toString("utf8"), out)
          offset = buf.length
          detectedRaw = true
          break
        }
        const frameSize = buf.readUInt32BE(offset + 4)
        if (offset + 8 + frameSize > buf.length) break
        const stream: "stdout" | "stderr" = streamByte === 2 ? "stderr" : "stdout"
        const payload = buf
          .subarray(offset + 8, offset + 8 + frameSize)
          .toString("utf8")
        pushLines(stream, payload, out)
        offset += 8 + frameSize
      }
      if (offset > 0) {
        buf = buf.subarray(offset)
      }
      return out
    },
    flush(): ContainerLogLine[] {
      const out: ContainerLogLine[] = []
      if (buf.length > 0 && detectedRaw !== false) {
        pushLines("stdout", buf.toString("utf8"), out)
        buf = Buffer.alloc(0)
      }
      for (const stream of ["stdout", "stderr"] as const) {
        const rem = pending[stream].trimEnd()
        if (rem) {
          const parsed = splitDockerTimestampLine(rem)
          out.push({ stream, timestamp: parsed.timestamp, message: parsed.message })
          pending[stream] = ""
        }
      }
      return out
    },
  }
}

export function demuxDockerLogStream(
  buffer: Uint8Array,
  tty = false
): ContainerLogLine[] {
  if (buffer.length === 0) return []
  if (tty) {
    const text = Buffer.from(buffer).toString("utf8")
    return text
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => {
        const parsed = splitDockerTimestampLine(line)
        return { stream: "stdout", timestamp: parsed.timestamp, message: parsed.message }
      })
  }
  const parser = createDockerLogChunkParser()
  return [...parser.push(buffer), ...parser.flush()]
}

export type DockerStatsPayload = {
  cpu_stats?: {
    cpu_usage?: {
      total_usage?: number
      percpu_usage?: number[]
    }
    system_cpu_usage?: number
    online_cpus?: number
  }
  precpu_stats?: {
    cpu_usage?: {
      total_usage?: number
    }
    system_cpu_usage?: number
  }
  memory_stats?: {
    usage?: number
    limit?: number
    stats?: {
      inactive_file?: number
      cache?: number
    }
  }
  pids_stats?: {
    current?: number
  }
}

export function calculateDockerCpuPercent(stats: DockerStatsPayload): number | null {
  const cpuDelta =
    (stats.cpu_stats?.cpu_usage?.total_usage ?? 0) -
    (stats.precpu_stats?.cpu_usage?.total_usage ?? 0)
  const systemDelta =
    (stats.cpu_stats?.system_cpu_usage ?? 0) -
    (stats.precpu_stats?.system_cpu_usage ?? 0)
  const onlineCpus =
    stats.cpu_stats?.online_cpus ??
    stats.cpu_stats?.cpu_usage?.percpu_usage?.length ??
    1
  if (systemDelta <= 0 || cpuDelta < 0 || onlineCpus <= 0) {
    return null
  }
  return Number(((cpuDelta / systemDelta) * onlineCpus * 100).toFixed(2))
}

export function assertContainerActionAllowed(
  service: string,
  action: "restart" | "start",
  confirmation?: string | null
): ContainerServiceName {
  if (!isAllowedContainerService(service)) {
    throw new Error(`Unknown container service "${service}".`)
  }
  if (action !== "restart" && action !== "start") {
    throw new Error(`Unsupported container action "${action}".`)
  }
  if (!RESTARTABLE_CONTAINER_SERVICES.has(service)) {
    throw new Error(
      `Controlling "${service}" from Platform Admin is disabled to protect ops socket connectivity.`
    )
  }
  const requiredPhrase =
    action === "restart" ? CRITICAL_CONFIRM_PHRASES[service] : undefined
  if (requiredPhrase && (confirmation ?? "").trim() !== requiredPhrase) {
    throw new Error(`Type "${requiredPhrase}" to confirm restarting ${service}.`)
  }
  return service
}

type ProxyContainerSummary = {
  Id: string
  Names?: string[]
  Image?: string
  State?: string
  Status?: string
  Labels?: Record<string, string>
}

type ProxyContainerInspect = {
  Id: string
  Name?: string
  Config?: {
    Image?: string
    Tty?: boolean
  }
  State?: {
    Status?: string
    Running?: boolean
    StartedAt?: string
    Health?: {
      Status?: string
    }
  }
  RestartCount?: number
  HostConfig?: {
    Memory?: number
  }
}

export type ContainerProxyOptions = {
  proxyUrl?: string
  projectName?: string | null
  fetchImpl?: typeof fetch
  scheduleDelayMs?: number
}

function resolveProxyConfig(options?: ContainerProxyOptions): {
  proxyUrl: string
  projectName: string | null
  fetchImpl: typeof fetch
} {
  const proxyUrl = (options?.proxyUrl ?? env.DOCKER_PROXY_URL ?? "")
    .trim()
    .replace(/\/+$/, "")
  const projectName =
    (options?.projectName ?? env.COMPOSE_PROJECT_NAME ?? "").trim() || null
  return {
    proxyUrl,
    projectName,
    fetchImpl: options?.fetchImpl ?? fetch,
  }
}

async function listProjectContainers(
  proxyUrl: string,
  projectName: string | null,
  fetchImpl: typeof fetch
): Promise<{ resolvedProject: string | null; items: ProxyContainerSummary[] }> {
  const filters: Record<string, string[]> = projectName
    ? { label: [`com.docker.compose.project=${projectName}`] }
    : { label: ["com.docker.compose.service"] }

  const res = await fetchImpl(
    `${proxyUrl}/containers/json?all=1&filters=${encodeURIComponent(
      JSON.stringify(filters)
    )}`,
    {
      method: "GET",
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    }
  )
  if (!res.ok) {
    throw new Error(`Docker proxy returned HTTP ${res.status}.`)
  }
  const all = (await res.json()) as ProxyContainerSummary[]

  let resolvedProject = projectName
  if (!resolvedProject) {
    const hostId = os.hostname()
    const selfContainer = all.find(
      (c) => c.Id === hostId || c.Id.startsWith(hostId)
    )
    resolvedProject =
      selfContainer?.Labels?.["com.docker.compose.project"] ??
      all.find(
        (c) => c.Labels?.["com.docker.compose.service"] === "web"
      )?.Labels?.["com.docker.compose.project"] ??
      null
  }

  const items = all.filter((c) => {
    const svc = c.Labels?.["com.docker.compose.service"]
    if (!svc || !isAllowedContainerService(svc)) return false
    if (
      resolvedProject &&
      c.Labels?.["com.docker.compose.project"] !== resolvedProject
    ) {
      return false
    }
    return true
  })

  return { resolvedProject, items }
}

async function fetchJsonOrNull<T>(
  url: string,
  fetchImpl: typeof fetch
): Promise<T | null> {
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

export async function getContainersSnapshot(
  options?: ContainerProxyOptions
): Promise<ContainersSnapshot> {
  const { proxyUrl, projectName, fetchImpl } = resolveProxyConfig(options)
  if (!proxyUrl) {
    return {
      configured: false,
      reachable: false,
      projectName,
      error: "DOCKER_PROXY_URL is not configured on this server instance.",
      containers: [],
    }
  }

  try {
    const { resolvedProject, items } = await listProjectContainers(
      proxyUrl,
      projectName,
      fetchImpl
    )

    const containers = await Promise.all(
      items.map(async (item): Promise<ContainerInfoRow> => {
        const service = item.Labels![
          "com.docker.compose.service"
        ] as ContainerServiceName
        const running = (item.State ?? "").toLowerCase() === "running"
        const [inspect, stats] = await Promise.all([
          fetchJsonOrNull<ProxyContainerInspect>(
            `${proxyUrl}/containers/${encodeURIComponent(item.Id)}/json`,
            fetchImpl
          ),
          running
            ? fetchJsonOrNull<DockerStatsPayload>(
                `${proxyUrl}/containers/${encodeURIComponent(
                  item.Id
                )}/stats?stream=false`,
                fetchImpl
              )
            : Promise.resolve(null),
        ])

        const rawName = inspect?.Name ?? item.Names?.[0] ?? service
        const cleanName = rawName.replace(/^\/+/, "")
        const memRaw = stats?.memory_stats?.usage
        const memCache =
          stats?.memory_stats?.stats?.inactive_file ??
          stats?.memory_stats?.stats?.cache ??
          0
        const memoryUsageBytes =
          typeof memRaw === "number" ? Math.max(0, memRaw - memCache) : null
        const statsLimit = stats?.memory_stats?.limit
        const hostLimit = inspect?.HostConfig?.Memory
        const memoryLimitBytes =
          typeof statsLimit === "number" && statsLimit > 0
            ? statsLimit
            : typeof hostLimit === "number" && hostLimit > 0
              ? hostLimit
              : null

        return {
          service,
          id: item.Id,
          name: cleanName,
          image: item.Image ?? inspect?.Config?.Image ?? "unknown",
          state: inspect?.State?.Status ?? item.State ?? "unknown",
          statusText: item.Status ?? inspect?.State?.Status ?? "Unknown",
          healthStatus: inspect?.State?.Health?.Status ?? null,
          startedAt: inspect?.State?.StartedAt ?? null,
          restartCount: inspect?.RestartCount ?? 0,
          cpuPercent: stats ? calculateDockerCpuPercent(stats) : null,
          memoryUsageBytes,
          memoryLimitBytes,
          pids: stats?.pids_stats?.current ?? null,
          restartable: RESTARTABLE_CONTAINER_SERVICES.has(service),
          critical: service in CRITICAL_CONFIRM_PHRASES,
        }
      })
    )

    containers.sort(
      (a, b) =>
        (SERVICE_ORDER.get(a.service) ?? 99) -
        (SERVICE_ORDER.get(b.service) ?? 99)
    )

    return {
      configured: true,
      reachable: true,
      projectName: resolvedProject,
      error: null,
      containers,
    }
  } catch (error) {
    return {
      configured: true,
      reachable: false,
      projectName,
      error:
        error instanceof Error
          ? error.message
          : "Could not reach docker-socket-proxy.",
      containers: [],
    }
  }
}

async function resolveTargetContainer(
  service: ContainerServiceName,
  options?: ContainerProxyOptions
): Promise<{
  proxyUrl: string
  fetchImpl: typeof fetch
  container: ProxyContainerSummary
}> {
  const { proxyUrl, projectName, fetchImpl } = resolveProxyConfig(options)
  if (!proxyUrl) {
    throw new Error("DOCKER_PROXY_URL is not configured on this server instance.")
  }
  const { items } = await listProjectContainers(proxyUrl, projectName, fetchImpl)
  const container = items.find(
    (c) => c.Labels?.["com.docker.compose.service"] === service
  )
  if (!container) {
    throw new Error(`Container for service "${service}" was not found.`)
  }
  return { proxyUrl, fetchImpl, container }
}

export async function getContainerLogTail(
  service: string,
  params?: { tail?: number },
  options?: ContainerProxyOptions
): Promise<ContainerLogLine[]> {
  if (!isAllowedContainerService(service)) {
    throw new Error(`Unknown container service "${service}".`)
  }
  const tail = Math.min(1000, Math.max(10, Math.trunc(params?.tail ?? 200)))
  const { proxyUrl, fetchImpl, container } = await resolveTargetContainer(
    service,
    options
  )

  const inspect = await fetchJsonOrNull<ProxyContainerInspect>(
    `${proxyUrl}/containers/${encodeURIComponent(container.Id)}/json`,
    fetchImpl
  )

  const res = await fetchImpl(
    `${proxyUrl}/containers/${encodeURIComponent(
      container.Id
    )}/logs?stdout=1&stderr=1&timestamps=1&tail=${tail}`,
    {
      method: "GET",
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    }
  )
  if (!res.ok) {
    throw new Error(`Failed to fetch logs for ${service} (HTTP ${res.status}).`)
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  return demuxDockerLogStream(bytes, Boolean(inspect?.Config?.Tty))
}

export async function openContainerLogStream(
  service: string,
  params: { tail?: number; signal: AbortSignal },
  options?: ContainerProxyOptions
): Promise<{
  response: Response
  containerId: string
  containerName: string
}> {
  if (!isAllowedContainerService(service)) {
    throw new Error(`Unknown container service "${service}".`)
  }
  const tail = Math.min(1000, Math.max(10, Math.trunc(params.tail ?? 200)))
  const { proxyUrl, fetchImpl, container } = await resolveTargetContainer(
    service,
    options
  )
  const res = await fetchImpl(
    `${proxyUrl}/containers/${encodeURIComponent(
      container.Id
    )}/logs?follow=1&stdout=1&stderr=1&timestamps=1&tail=${tail}`,
    {
      method: "GET",
      signal: params.signal,
      cache: "no-store",
    }
  )
  if (!res.ok || !res.body) {
    throw new Error(`Docker log stream unavailable (HTTP ${res.status}).`)
  }
  return {
    response: res,
    containerId: container.Id,
    containerName:
      container.Names?.[0]?.replace(/^\/+/, "") ?? service,
  }
}

export async function controlContainer(
  actorUserId: string,
  service: string,
  action: "restart" | "start",
  confirmation?: string | null,
  options?: ContainerProxyOptions
): Promise<{
  service: ContainerServiceName
  action: "restart" | "start"
  containerId: string
  containerName: string
  selfRestartScheduled: boolean
}> {
  const validService = assertContainerActionAllowed(service, action, confirmation)
  const { proxyUrl, fetchImpl, container } = await resolveTargetContainer(
    validService,
    options
  )
  const containerName = container.Names?.[0]?.replace(/^\/+/, "") ?? validService

  const query = action === "restart" ? "?t=10" : ""
  const endpoint = `${proxyUrl}/containers/${encodeURIComponent(
    container.Id
  )}/${action}${query}`

  await writePlatformAudit({
    actorUserId,
    action: `platform_admin.container_${action}`,
    entityType: "container",
    entityId: validService,
    outcome: "success",
    metadata: { containerId: container.Id, containerName },
  })

  if (validService === "web" && action === "restart") {
    const delayMs = options?.scheduleDelayMs ?? 250
    setTimeout(() => {
      void fetchImpl(endpoint, { method: "POST" }).catch(() => {})
    }, delayMs)
    return {
      service: validService,
      action,
      containerId: container.Id,
      containerName,
      selfRestartScheduled: true,
    }
  }

  const res = await fetchImpl(endpoint, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok && res.status !== 204 && res.status !== 304) {
    const detail = await res.text().catch(() => "")
    throw new Error(
      `Container ${action} failed (HTTP ${res.status})${
        detail ? `: ${detail.slice(0, 160)}` : ""
      }`
    )
  }

  return {
    service: validService,
    action,
    containerId: container.Id,
    containerName,
    selfRestartScheduled: false,
  }
}
