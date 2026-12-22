"use client"

import * as React from "react"
import {
  ActivityIcon,
  AlertTriangleIcon,
  BoxIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  TerminalIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useAppQuery } from "@/hooks/use-app-query"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { StatusCallout } from "@/components/status-callout"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { showActionError } from "@/lib/show-action-error"
import type {
  ContainerInfoRow,
  ContainerLogLine,
  ContainerServiceName,
  ContainersSnapshot,
} from "@/server/services/platform-admin-types"
import {
  controlContainerAction,
  getContainerLogTailAction,
  getContainersSnapshotAction,
} from "./actions"
import { formatAdminDate, formatBytes } from "./format-utils"

const MAX_LOG_LINES = 800

const SERVICE_OPTIONS: Array<{ value: ContainerServiceName; label: string }> = [
  { value: "web", label: "web (Next.js App)" },
  { value: "db", label: "db (PostgreSQL)" },
  { value: "gateway", label: "gateway (Caddy)" },
  { value: "gotenberg", label: "gotenberg (PDF Engine)" },
  { value: "backup", label: "backup (Sidecar Daemon)" },
  { value: "docker-proxy", label: "docker-proxy (Ops Proxy)" },
]

function containerTone(row: ContainerInfoRow): {
  label: string
  tone: StatusTone
} {
  if (row.state !== "running") {
    return { label: row.state, tone: "danger" }
  }
  if (row.healthStatus === "unhealthy") {
    return { label: "Unhealthy", tone: "danger" }
  }
  if (row.healthStatus === "starting") {
    return { label: "Starting", tone: "warning" }
  }
  if (row.healthStatus === "healthy") {
    return { label: "Healthy", tone: "success" }
  }
  return { label: "Running", tone: "success" }
}

function shortenImageRef(image: string): string {
  const [repoPart, digestPart] = image.split("@")
  if (!digestPart) return image
  return `${repoPart}@${digestPart.slice(0, 19)}…`
}

export function ContainersPanel({
  active,
  onChanged,
}: {
  active: boolean
  onChanged: () => void
}) {
  const [snapshot, setSnapshot] = React.useState<ContainersSnapshot | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [reconnectingWeb, setReconnectingWeb] = React.useState(false)

  // Container restart/start confirm state
  const [confirmTarget, setConfirmTarget] = React.useState<{
    row: ContainerInfoRow
    action: "restart" | "start"
  } | null>(null)
  const [confirmPhrase, setConfirmPhrase] = React.useState("")
  const [acting, setActing] = React.useState(false)

  // Container log stream state
  const [selectedService, setSelectedService] =
    React.useState<ContainerServiceName>("web")
  const [logs, setLogs] = React.useState<ContainerLogLine[]>([])
  const [streamFilter, setStreamFilter] = React.useState<"all" | "stdout" | "stderr">(
    "all"
  )
  const [logSearch, setLogSearch] = React.useState("")
  const [paused, setPaused] = React.useState(false)
  const [queuedCount, setQueuedCount] = React.useState(0)
  const [autoScroll, setAutoScroll] = React.useState(true)
  const [streamStatus, setStreamStatus] = React.useState<
    "idle" | "live" | "reconnecting"
  >("idle")

  const autoScrollRef = React.useRef(true)
  const pausedRef = React.useRef(false)
  const queuedRef = React.useRef<ContainerLogLine[]>([])
  const logBoxRef = React.useRef<HTMLDivElement | null>(null)
  const logSectionRef = React.useRef<HTMLDivElement | null>(null)

  const containersQuery = useAppQuery({
    queryKey: ["admin-containers-snapshot"],
    queryFn: async () => {
      const res = await getContainersSnapshotAction()
      if (!res.ok) {
        showActionError(res)
        throw new Error(res.error)
      }
      setSnapshot(res.data)
      return res.data
    },
    enabled: active,
    refetchInterval: active ? 8000 : false,
    staleTime: 0,
    retry: false,
  })

  const refreshContainers = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    const res = await getContainersSnapshotAction()
    if (!silent) setLoading(false)
    if (!res.ok) {
      if (!silent) showActionError(res)
      return
    }
    setSnapshot(res.data)
  }, [])
  void containersQuery

  // Wait for /api/health recovery after web self-restart
  useAppQuery({
    queryKey: ["admin-web-reconnect"],
    queryFn: async () => {
      const res = await fetch("/api/health", { cache: "no-store" })
      if (!res.ok) throw new Error("restarting")
      setReconnectingWeb(false)
      toast.success("Web container is back online")
      void refreshContainers(true)
      onChanged()
      return true
    },
    enabled: reconnectingWeb,
    refetchInterval: reconnectingWeb ? 2000 : false,
    staleTime: 0,
    retry: false,
  })

  // Live SSE sibling log streaming
  React.useEffect(() => {
    if (!active || !snapshot?.configured || !snapshot?.reachable) return
    const es = new EventSource(
      `/api/admin/containers/${encodeURIComponent(selectedService)}/logs?tail=250`
    )

    es.onopen = () => {
      setStreamStatus("live")
    }
    es.onerror = () => {
      setStreamStatus("reconnecting")
    }
    es.addEventListener("meta", () => {
      setStreamStatus("live")
      queuedRef.current = []
      setQueuedCount(0)
      setLogs([])
    })
    es.addEventListener("logs", (event) => {
      try {
        const incoming = JSON.parse(
          (event as MessageEvent<string>).data
        ) as ContainerLogLine[]
        setStreamStatus("live")
        if (pausedRef.current) {
          queuedRef.current.push(...incoming)
          setQueuedCount(queuedRef.current.length)
        } else {
          setLogs((prev) => [...prev, ...incoming].slice(-MAX_LOG_LINES))
          if (autoScrollRef.current) {
            requestAnimationFrame(() => {
              const el = logBoxRef.current
              if (el) el.scrollTop = el.scrollHeight
            })
          }
        }
      } catch {
        // Ignore malformed SSE payload
      }
    })
    es.addEventListener("stream_error", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as {
          message?: string
        }
        if (parsed.message) {
          setLogs((prev) =>
            [
              ...prev,
              {
                stream: "system" as const,
                timestamp: new Date().toISOString(),
                message: parsed.message ?? "Log stream interrupted",
              },
            ].slice(-MAX_LOG_LINES)
          )
        }
      } catch {
        // Ignore
      }
    })

    return () => {
      es.close()
    }
  }, [active, snapshot?.configured, snapshot?.reachable, selectedService])

  function togglePause() {
    if (paused) {
      pausedRef.current = false
      setPaused(false)
      if (queuedRef.current.length > 0) {
        const flushed = queuedRef.current
        queuedRef.current = []
        setQueuedCount(0)
        setLogs((prev) => [...prev, ...flushed].slice(-MAX_LOG_LINES))
      }
    } else {
      pausedRef.current = true
      setPaused(true)
    }
  }

  async function reloadTailOnce() {
    const res = await getContainerLogTailAction(selectedService, 250)
    if (!res.ok) {
      showActionError(res)
      return
    }
    queuedRef.current = []
    setQueuedCount(0)
    setLogs(res.data)
    toast.success(`Loaded latest ${res.data.length} line(s) for ${selectedService}`)
  }

  async function handleConfirmControl() {
    if (!confirmTarget) return
    setActing(true)
    const res = await controlContainerAction({
      service: confirmTarget.row.service,
      action: confirmTarget.action,
      confirmation: confirmPhrase.trim() || null,
    })
    setActing(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setConfirmTarget(null)
    setConfirmPhrase("")
    if (res.data.selfRestartScheduled) {
      setReconnectingWeb(true)
      toast.success("Restarting web container — waiting for /api/health…")
      return
    }
    toast.success(
      `${res.data.action === "restart" ? "Restarted" : "Started"} ${res.data.containerName}`
    )
    void refreshContainers(true)
    onChanged()
  }

  const filteredLogs = React.useMemo(() => {
    const q = logSearch.trim().toLowerCase()
    return logs.filter((line) => {
      if (streamFilter !== "all" && line.stream !== streamFilter) return false
      if (!q) return true
      return line.message.toLowerCase().includes(q)
    })
  }, [logs, streamFilter, logSearch])

  function downloadLogFile() {
    const content = filteredLogs
      .map(
        (l) =>
          `${l.timestamp ?? ""} [${l.stream}] ${l.message}`.trim()
      )
      .join("\n")
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${selectedService}-logs-${Date.now()}.log`
    a.click()
    URL.revokeObjectURL(url)
  }

  const availableServices = React.useMemo(() => {
    const set = new Set(snapshot?.containers.map((c) => c.service) ?? [])
    return SERVICE_OPTIONS.filter((opt) => set.size === 0 || set.has(opt.value))
  }, [snapshot])

  const requiredPhrase =
    confirmTarget?.action === "restart"
      ? confirmTarget.row.service === "db"
        ? "RESTART DB"
        : confirmTarget.row.service === "web"
          ? "RESTART WEB"
          : null
      : null

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <BoxIcon className="size-4" />
                Sibling Containers &amp; Direct Control
              </CardTitle>
              <CardDescription className="mt-1">
                Inspect live Docker container health, CPU/memory metrics, and restart
                allowlisted services via the internal <code>docker-proxy</code> bridge.
                {snapshot?.projectName ? (
                  <>
                    {" "}
                    Project: <code>{snapshot.projectName}</code>
                  </>
                ) : null}
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshContainers(false)}
              disabled={loading}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh containers
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4">
          {reconnectingWeb ? (
            <StatusCallout tone="info">
              <span className="flex items-center gap-2">
                <RefreshCwIcon className="size-3.5 animate-spin" />
                <span>
                  Restarting <code>web</code> container — polling <code>/api/health</code>{" "}
                  automatically until it comes back online…
                </span>
              </span>
            </StatusCallout>
          ) : null}

          {snapshot && !snapshot.configured ? (
            <StatusCallout tone="warning">
              <strong>Docker Ops Proxy is not configured in this environment.</strong>{" "}
              {snapshot.error} In Docker deployments, <code>deploy/client/compose.yaml</code>{" "}
              automatically attaches <code>docker-proxy</code> on an internal bridge network.
            </StatusCallout>
          ) : null}

          {snapshot && snapshot.configured && !snapshot.reachable ? (
            <StatusCallout tone="danger">
              <strong>Could not reach docker-socket-proxy:</strong>{" "}
              {snapshot.error ?? "Connection failed."}
            </StatusCallout>
          ) : null}

          {snapshot === null ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Loading container status…
            </p>
          ) : snapshot.reachable && snapshot.containers.length === 0 ? (
            <EmptyState
              icon={BoxIcon}
              title="No project containers discovered"
              description="Ensure COMPOSE_PROJECT_NAME matches the running Compose stack."
            />
          ) : snapshot.reachable ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {snapshot.containers.map((c) => {
                const badge = containerTone(c)
                const memPct =
                  c.memoryUsageBytes !== null &&
                  c.memoryLimitBytes !== null &&
                  c.memoryLimitBytes > 0
                    ? Math.min(
                        100,
                        Math.round((c.memoryUsageBytes / c.memoryLimitBytes) * 100)
                      )
                    : null
                return (
                  <Card key={c.service} className="border-border/80">
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="font-mono text-xs">
                              {c.service}
                            </Badge>
                            {c.critical ? (
                              <Badge variant="secondary" className="text-[10px]">
                                Critical
                              </Badge>
                            ) : null}
                          </div>
                          <p
                            className="mt-1 truncate text-xs font-medium text-muted-foreground"
                            title={c.name}
                          >
                            {c.name}
                          </p>
                        </div>
                        <StatusBadge
                          status={c.state}
                          tone={badge.tone}
                          label={badge.label}
                        />
                      </div>
                    </CardHeader>
                    <CardContent className="grid gap-3 text-xs">
                      <div className="grid grid-cols-2 gap-2 rounded-md bg-muted/40 p-2.5">
                        <div>
                          <span className="text-muted-foreground">CPU</span>
                          <p className="mt-0.5 font-mono font-medium">
                            {c.cpuPercent !== null ? `${c.cpuPercent}%` : "—"}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Memory</span>
                          <p className="mt-0.5 font-mono font-medium">
                            {c.memoryUsageBytes !== null
                              ? formatBytes(c.memoryUsageBytes)
                              : "—"}
                            {c.memoryLimitBytes
                              ? ` / ${formatBytes(c.memoryLimitBytes)}`
                              : ""}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">PIDs / Restarts</span>
                          <p className="mt-0.5 font-mono font-medium">
                            {c.pids ?? "—"} / {c.restartCount}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Started</span>
                          <p className="mt-0.5 truncate font-medium">
                            {formatAdminDate(c.startedAt)}
                          </p>
                        </div>
                      </div>

                      {memPct !== null ? (
                        <div className="space-y-1">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className={`h-full transition-all ${
                                memPct >= 85
                                  ? "bg-destructive"
                                  : memPct >= 70
                                    ? "bg-warning"
                                    : "bg-primary"
                              }`}
                              style={{ width: `${memPct}%` }}
                            />
                          </div>
                        </div>
                      ) : null}

                      <p
                        className="truncate font-mono text-[11px] text-muted-foreground"
                        title={c.image}
                      >
                        {shortenImageRef(c.image)}
                      </p>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSelectedService(c.service)
                            logSectionRef.current?.scrollIntoView({
                              behavior: "smooth",
                              block: "start",
                            })
                          }}
                        >
                          <TerminalIcon className="size-3.5" />
                          Logs
                        </Button>
                        <div className="flex items-center gap-1.5">
                          {c.restartable && c.state !== "running" ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => {
                                setConfirmPhrase("")
                                setConfirmTarget({ row: c, action: "start" })
                              }}
                            >
                              <PlayIcon className="size-3.5" />
                              Start
                            </Button>
                          ) : null}
                          {c.restartable ? (
                            <Button
                              type="button"
                              variant={c.critical ? "outline" : "secondary"}
                              size="sm"
                              onClick={() => {
                                setConfirmPhrase("")
                                setConfirmTarget({ row: c, action: "restart" })
                              }}
                            >
                              <RotateCcwIcon className="size-3.5" />
                              Restart
                            </Button>
                          ) : (
                            <Badge variant="outline" className="text-[10px]">
                              Read-only proxy
                            </Badge>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Live Sibling Container Log Viewer */}
      {snapshot?.reachable ? (
        <div ref={logSectionRef}>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="flex items-center gap-2">
                      <ActivityIcon className="size-4" />
                      Container Log Stream
                    </CardTitle>
                    <StatusBadge
                      status={streamStatus}
                      tone={
                        streamStatus === "live"
                          ? "success"
                          : streamStatus === "reconnecting"
                            ? "warning"
                            : "neutral"
                      }
                      label={
                        streamStatus === "live"
                          ? "Streaming"
                          : streamStatus === "reconnecting"
                            ? "Reconnecting"
                            : "Idle"
                      }
                    />
                  </div>
                  <CardDescription className="mt-1">
                    Demultiplexed Docker <code>stdout</code> / <code>stderr</code>{" "}
                    stream for sibling containers (tail + follow).
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={selectedService}
                    onValueChange={(value) => {
                      if (value) setSelectedService(value as ContainerServiceName)
                    }}
                    items={availableServices}
                  >
                    <SelectTrigger aria-label="Container service" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {availableServices.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void reloadTailOnce()}
                  >
                    <RefreshCwIcon className="size-3.5" />
                    Reload tail
                  </Button>
                  <Button
                    type="button"
                    variant={paused ? "default" : "outline"}
                    size="sm"
                    onClick={togglePause}
                  >
                    {paused ? (
                      <>
                        <PlayIcon className="size-3.5" />
                        Resume{queuedCount > 0 ? ` (${queuedCount})` : ""}
                      </>
                    ) : (
                      <>
                        <PauseIcon className="size-3.5" />
                        Pause
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={filteredLogs.length === 0}
                    onClick={downloadLogFile}
                  >
                    <DownloadIcon className="size-3.5" />
                    Download
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(["all", "stdout", "stderr"] as const).map((mode) => (
                    <ChoiceChip
                      key={mode}
                      selected={streamFilter === mode}
                      onClick={() => setStreamFilter(mode)}
                    >
                      {mode === "all" ? "All streams" : mode}
                    </ChoiceChip>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      id="container-log-autoscroll"
                      checked={autoScroll}
                      onCheckedChange={(next) => {
                        autoScrollRef.current = next
                        setAutoScroll(next)
                        if (next && !pausedRef.current && logBoxRef.current) {
                          logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
                        }
                      }}
                    />
                    <Label htmlFor="container-log-autoscroll" className="text-xs">
                      Auto-scroll
                    </Label>
                  </div>
                  <div className="relative w-56">
                    <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
                    <Input
                      value={logSearch}
                      onChange={(e) => setLogSearch(e.target.value)}
                      placeholder="Filter lines…"
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                </div>
              </div>

              <div
                ref={logBoxRef}
                className="max-h-[28rem] overflow-auto rounded-lg border bg-zinc-950 p-3 font-mono text-xs text-zinc-100"
              >
                {filteredLogs.length === 0 ? (
                  <p className="py-8 text-center text-zinc-400">
                    Waiting for log lines from <code>{selectedService}</code>…
                  </p>
                ) : (
                  <div className="grid gap-0.5">
                    {filteredLogs.map((line, index) => (
                      <div
                        key={index}
                        className={`flex gap-2 whitespace-pre-wrap break-all leading-relaxed ${
                          line.stream === "stderr"
                            ? "text-amber-300"
                            : line.stream === "system"
                              ? "text-sky-300"
                              : "text-zinc-100"
                        }`}
                      >
                        {line.timestamp ? (
                          <span className="shrink-0 text-zinc-500">
                            {line.timestamp.slice(11, 23)}
                          </span>
                        ) : null}
                        <span className="shrink-0 text-zinc-500">
                          [{line.stream}]
                        </span>
                        <span>{line.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Container Restart / Start Confirmation */}
      <AlertDialog
        open={confirmTarget !== null}
        onOpenChange={(open) => {
          if (!open && !acting) {
            setConfirmTarget(null)
            setConfirmPhrase("")
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {confirmTarget?.row.critical ? (
                <AlertTriangleIcon className="size-5 text-warning" />
              ) : null}
              {confirmTarget?.action === "restart" ? "Restart" : "Start"} container{" "}
              <code>{confirmTarget?.row.service}</code>?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmTarget?.row.service === "db"
                ? "Restarting PostgreSQL disconnects all active database sessions briefly and triggers recovery."
                : confirmTarget?.row.service === "web"
                  ? "Restarting web drops active SSE streams and takes the UI offline for a few seconds until /api/health recovers."
                  : `Sends Docker ${confirmTarget?.action ?? "restart"} to ${confirmTarget?.row.name ?? "container"} and records the action in audit_log.`}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {requiredPhrase ? (
            <div className="grid gap-1.5">
              <Label htmlFor="confirm-container-phrase" className="text-xs">
                Type <code>{requiredPhrase}</code> to confirm
              </Label>
              <Input
                id="confirm-container-phrase"
                value={confirmPhrase}
                onChange={(e) => setConfirmPhrase(e.target.value)}
                placeholder={requiredPhrase}
                disabled={acting}
              />
            </div>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={acting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmTarget?.row.critical ? "destructive" : "default"}
              disabled={
                acting ||
                (Boolean(requiredPhrase) && confirmPhrase.trim() !== requiredPhrase)
              }
              onClick={() => void handleConfirmControl()}
            >
              {acting
                ? "Executing…"
                : confirmTarget?.action === "restart"
                  ? `Restart ${confirmTarget?.row.service ?? ""}`
                  : `Start ${confirmTarget?.row.service ?? ""}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
