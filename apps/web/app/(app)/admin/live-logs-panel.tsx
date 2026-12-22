"use client"

import * as React from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import type {
  ServerLogEntry,
  ServerLogLevel,
  ServerLogSource,
} from "@/lib/server-log-types"
import { showActionError } from "@/lib/show-action-error"
import { clearServerLogsAction } from "./actions"

const MAX_CLIENT_LOGS = 1000

const LEVEL_META: Record<ServerLogLevel, { label: string; tone: StatusTone }> = {
  info: { label: "Info", tone: "info" },
  warn: { label: "Warn", tone: "warning" },
  error: { label: "Error", tone: "danger" },
}

const SOURCE_ITEMS: Record<ServerLogSource | "all", string> = {
  all: "All sources",
  console: "Console",
  request_error: "Request errors",
  alert: "Operator alerts",
  system: "Runtime system",
}

const CONNECTION_META = {
  idle: { label: "Disconnected", tone: "neutral" as StatusTone },
  connecting: { label: "Connecting", tone: "info" as StatusTone },
  live: { label: "Live stream", tone: "success" as StatusTone },
  reconnecting: { label: "Reconnecting", tone: "warning" as StatusTone },
}

export function LiveLogsPanel({ active }: { active: boolean }) {
  const [logs, setLogs] = React.useState<ServerLogEntry[]>([])
  const [connState, setConnState] =
    React.useState<keyof typeof CONNECTION_META>("idle")
  const [levelFilter, setLevelFilter] = React.useState<ServerLogLevel | "all">("all")
  const [sourceFilter, setSourceFilter] = React.useState<ServerLogSource | "all">("all")
  const [search, setSearch] = React.useState("")
  const [paused, setPaused] = React.useState(false)
  const [queuedCount, setQueuedCount] = React.useState(0)
  const [autoScroll, setAutoScroll] = React.useState(true)
  const [expandedIds, setExpandedIds] = React.useState<Set<number>>(() => new Set())
  const [clearConfirmOpen, setClearConfirmOpen] = React.useState(false)
  const [clearing, setClearing] = React.useState(false)

  const autoScrollRef = React.useRef(true)
  const pausedRef = React.useRef(false)
  const pendingQueueRef = React.useRef<ServerLogEntry[]>([])
  const viewportRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (!active) return

    const es = new EventSource("/api/admin/logs/stream")

    es.onopen = () => {
      setConnState("live")
    }

    es.onerror = () => {
      setConnState("reconnecting")
    }

    es.addEventListener("backlog", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as ServerLogEntry[]
        setConnState("live")
        setLogs(parsed.slice(-MAX_CLIENT_LOGS))
      } catch {
        // Ignore malformed frame
      }
    })

    es.addEventListener("log", (event) => {
      try {
        const entry = JSON.parse((event as MessageEvent<string>).data) as ServerLogEntry
        if (pausedRef.current) {
          pendingQueueRef.current.push(entry)
          if (pendingQueueRef.current.length > 500) {
            pendingQueueRef.current.shift()
          }
          setQueuedCount(pendingQueueRef.current.length)
          return
        }
        setLogs((prev) => {
          const next = [...prev, entry]
          return next.length > MAX_CLIENT_LOGS
            ? next.slice(next.length - MAX_CLIENT_LOGS)
            : next
        })
        if (autoScrollRef.current) {
          requestAnimationFrame(() => {
            if (viewportRef.current) viewportRef.current.scrollTop = viewportRef.current.scrollHeight
          })
        }
      } catch {
        // Ignore malformed frame
      }
    })

    return () => {
      es.close()
    }
  }, [active])

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    return logs.filter((entry) => {
      if (levelFilter !== "all" && entry.level !== levelFilter) return false
      if (sourceFilter !== "all" && entry.source !== sourceFilter) return false
      if (q) {
        const hay = `${entry.message} ${entry.source} ${JSON.stringify(entry.meta ?? {})}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [logs, levelFilter, sourceFilter, search])

  function handleTogglePause() {
    if (paused) {
      const queued = pendingQueueRef.current
      pendingQueueRef.current = []
      pausedRef.current = false
      setQueuedCount(0)
      if (queued.length > 0) {
        setLogs((prev) => {
          const merged = [...prev, ...queued]
          return merged.length > MAX_CLIENT_LOGS
            ? merged.slice(merged.length - MAX_CLIENT_LOGS)
            : merged
        })
      }
      setPaused(false)
    } else {
      pausedRef.current = true
      setPaused(true)
    }
  }

  function handleDownload() {
    const text = filtered
      .map((entry) => {
        const metaPart = entry.meta ? ` ${JSON.stringify(entry.meta)}` : ""
        return `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}${metaPart}`
      })
      .join("\n")
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `crm-server-logs-${new Date().toISOString().replace(/[:.]/g, "-")}.log`
    link.click()
    URL.revokeObjectURL(url)
  }

  async function handleConfirmClear() {
    setClearing(true)
    const res = await clearServerLogsAction()
    setClearing(false)
    setClearConfirmOpen(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    pendingQueueRef.current = []
    setQueuedCount(0)
    setLogs([])
    toast.success(`Cleared ${res.data.clearedCount} buffered log entry(s)`)
  }

  function toggleExpanded(id: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const effectiveConnState = !active
    ? "idle"
    : connState === "idle"
      ? "connecting"
      : connState
  const connMeta = paused
    ? { label: queuedCount > 0 ? `Paused (+${queuedCount})` : "Paused", tone: "warning" as StatusTone }
    : CONNECTION_META[effectiveConnState]

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2">
                  <TerminalIcon className="size-4" />
                  Live Server Logs
                </CardTitle>
                <StatusBadge
                  status={effectiveConnState}
                  tone={connMeta.tone}
                  label={connMeta.label}
                />
                <Badge variant="outline">{filtered.length} shown</Badge>
              </div>
              <CardDescription className="mt-1">
                Real-time stream of Next.js server output, uncaught request errors, and
                operator alerts from the web container (secrets redacted).
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleTogglePause}
              >
                {paused ? <PlayIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
                {paused ? "Resume" : "Pause"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleDownload}
                disabled={filtered.length === 0}
              >
                <DownloadIcon className="size-3.5" />
                Download .log
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => setClearConfirmOpen(true)}
                disabled={logs.length === 0 && queuedCount === 0}
              >
                <Trash2Icon className="size-3.5" />
                Clear
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "error", "warn", "info"] as const).map((lvl) => (
              <ChoiceChip
                key={lvl}
                selected={levelFilter === lvl}
                onClick={() => setLevelFilter(lvl)}
              >
                {lvl === "all" ? "All levels" : LEVEL_META[lvl].label}
              </ChoiceChip>
            ))}

            <Select
              items={SOURCE_ITEMS}
              value={sourceFilter}
              onValueChange={(value) => {
                if (value) setSourceFilter(value as ServerLogSource | "all")
              }}
            >
              <SelectTrigger size="sm" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(SOURCE_ITEMS) as Array<ServerLogSource | "all">).map(
                  (key) => (
                    <SelectItem key={key} value={key}>
                      {SOURCE_ITEMS[key]}
                    </SelectItem>
                  )
                )}
              </SelectContent>
            </Select>

            <div className="relative min-w-48 flex-1 sm:max-w-xs">
              <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search log messages…"
                className="h-7 pl-8 text-xs"
              />
            </div>

            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch
                size="sm"
                checked={autoScroll}
                onCheckedChange={(next) => {
                  autoScrollRef.current = next
                  setAutoScroll(next)
                  if (next && !pausedRef.current && viewportRef.current) {
                    viewportRef.current.scrollTop = viewportRef.current.scrollHeight
                  }
                }}
                aria-label="Auto-scroll logs"
              />
              Auto-scroll
            </label>
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              icon={TerminalIcon}
              title="No matching server logs"
              description="New console output, request errors, and alerts appear here automatically while the stream is active."
            />
          ) : (
            <div
              ref={viewportRef}
              className="max-h-[34rem] overflow-auto rounded-lg border bg-muted/30 p-2 font-mono text-xs"
            >
              <div className="grid gap-1">
                {filtered.map((entry) => {
                  const metaInfo = LEVEL_META[entry.level]
                  const hasMeta = entry.meta && Object.keys(entry.meta).length > 0
                  const expanded = expandedIds.has(entry.id)
                  return (
                    <div
                      key={entry.id}
                      className="rounded border border-transparent px-2 py-1 hover:border-border hover:bg-background/80"
                    >
                      <div className="flex items-start gap-2">
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {new Date(entry.timestamp).toLocaleTimeString()}
                        </span>
                        <StatusBadge
                          status={entry.level}
                          tone={metaInfo.tone}
                          label={metaInfo.label}
                          className="h-4 px-1.5 text-[10px]"
                        />
                        <Badge
                          variant="outline"
                          className="h-4 shrink-0 px-1.5 font-sans text-[10px]"
                        >
                          {SOURCE_ITEMS[entry.source]}
                        </Badge>
                        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all leading-relaxed text-foreground">
                          {entry.message}
                        </pre>
                        {hasMeta ? (
                          <button
                            type="button"
                            onClick={() => toggleExpanded(entry.id)}
                            className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label={expanded ? "Hide metadata" : "Show metadata"}
                          >
                            {expanded ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )}
                          </button>
                        ) : null}
                      </div>
                      {expanded && hasMeta ? (
                        <pre className="mt-1 ml-6 overflow-x-auto rounded bg-muted p-2 text-[11px] text-muted-foreground whitespace-pre-wrap break-all">
                          {JSON.stringify(entry.meta, null, 2)}
                        </pre>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={clearConfirmOpen} onOpenChange={setClearConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear server log buffer?</AlertDialogTitle>
            <AlertDialogDescription>
              Clears the in-memory ring buffer in this server instance. Container stdout logs
              remain untouched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={clearing}
              onClick={() => void handleConfirmClear()}
            >
              {clearing ? "Clearing…" : "Clear buffer"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
