"use client"

import * as React from "react"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  InfoIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"
import { useAppQuery, useDebouncedState } from "@/hooks/use-app-query"

import {
  purgeResolvedOperatorAlertsAction,
  queryOperatorAlertsAction,
  reopenOperatorAlertsAction,
  resolveMatchingOperatorAlertsAction,
  resolveOperatorAlerts,
} from "@/app/(app)/_shared/operator-alert-actions"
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
import { Checkbox } from "@/components/ui/checkbox"
import { ChoiceChip } from "@/components/ui/choice-chip"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import type { OperatorAlertRow } from "@/server/services/operator-alerts-types"
import type { OperatorAlertQueryResult } from "@/server/services/platform-admin-types"

type Severity = "info" | "warning" | "error" | "critical"

const SEVERITY_META: Record<
  Severity,
  {
    icon: React.ComponentType<{ className?: string }>
    tone: StatusTone
    label: string
  }
> = {
  info: { icon: InfoIcon, tone: "info", label: "Info" },
  warning: { icon: AlertTriangleIcon, tone: "warning", label: "Warning" },
  error: { icon: AlertCircleIcon, tone: "danger", label: "Error" },
  critical: { icon: ShieldAlertIcon, tone: "danger", label: "Critical" },
}

const PURGE_WINDOW_ITEMS: Record<string, string> = {
  "30": "Older than 30 days",
  "7": "Older than 7 days",
  "1": "Older than 24 hours",
  "0": "All resolved alerts",
}

function SeverityBadge({ severity }: { severity: Severity }) {
  const { icon: Icon, tone, label } = SEVERITY_META[severity] ?? SEVERITY_META.error
  return (
    <StatusBadge
      status={severity}
      tone={tone}
      className="gap-1"
      label={
        <>
          <Icon className="size-3" />
          {label}
        </>
      }
    />
  )
}

function AlertItem({
  alert,
  selected,
  onSelectChange,
  onResolve,
  onReopen,
}: {
  alert: OperatorAlertRow
  selected: boolean
  onSelectChange: (checked: boolean) => void
  onResolve: (id: string) => void
  onReopen: (id: string) => void
}) {
  const [expanded, setExpanded] = React.useState(false)
  const resolved = alert.resolvedAt != null

  return (
    <div
      className={`rounded-lg border px-3 py-2.5 transition-colors ${
        selected ? "border-primary bg-primary/5" : ""
      } ${resolved ? "opacity-70" : ""}`}
    >
      <div className="flex items-start gap-2.5">
        <Checkbox
          checked={selected}
          onCheckedChange={(checked) => onSelectChange(checked === true)}
          aria-label={`Select alert ${alert.summary}`}
          className="mt-1"
        />
        <SeverityBadge severity={alert.severity} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-sm font-medium break-words">{alert.summary}</p>
            <div className="flex shrink-0 items-center gap-1.5">
              <Badge variant="outline" className="text-[11px]">
                {alert.source}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {new Date(alert.createdAt).toLocaleString()}
              </span>
            </div>
          </div>
          {alert.tenantName ? (
            <p className="text-xs text-muted-foreground">
              {alert.tenantName}
              {alert.userEmail ? ` · ${alert.userEmail}` : ""}
            </p>
          ) : alert.userEmail ? (
            <p className="text-xs text-muted-foreground">{alert.userEmail}</p>
          ) : null}
          {resolved ? (
            <p className="mt-1 text-xs text-success">
              <CheckCircle2Icon className="mr-1 inline size-3" />
              Resolved by {alert.resolvedBy || "operator"}
            </p>
          ) : null}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pl-6">
        <div className="flex items-center gap-3">
          {alert.detail ? (
            <button
              type="button"
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? (
                <ChevronUpIcon className="size-3" />
              ) : (
                <ChevronDownIcon className="size-3" />
              )}
              {expanded ? "Hide detail" : "Show detail"}
            </button>
          ) : null}
          {alert.detail ? (
            <button
              type="button"
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                void navigator.clipboard?.writeText(alert.detail)
                toast.success("Alert detail copied")
              }}
            >
              <CopyIcon className="size-3" />
              Copy detail
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {!resolved ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onResolve(alert.id)}
            >
              Mark resolved
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onReopen(alert.id)}
            >
              <RotateCcwIcon className="size-3" />
              Reopen
            </Button>
          )}
        </div>
      </div>

      {expanded && alert.detail ? (
        <pre className="mt-2 ml-6 max-h-56 overflow-auto rounded bg-muted p-2 text-xs text-muted-foreground whitespace-pre-wrap break-all">
          {alert.detail}
        </pre>
      ) : null}
    </div>
  )
}

export function OperatorAlertsPanel({
  initialResult,
  currentUserEmail,
  onChanged,
}: {
  initialResult: OperatorAlertQueryResult
  currentUserEmail?: string
  onChanged: () => void
}) {
  const [filteredResult, setFilteredResult] =
    React.useState<OperatorAlertQueryResult | null>(null)
  const [overrideResult, setOverrideResult] = React.useState<{
    base: OperatorAlertQueryResult
    data: OperatorAlertQueryResult
  } | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [bulkBusy, setBulkBusy] = React.useState(false)

  // Filters persist smoothly across refreshes & resolutions
  const [severityFilter, setSeverityFilter] = React.useState<Severity | "all">("all")
  const [sourceFilter, setSourceFilter] = React.useState<string>("all")
  const { value: searchQuery, debouncedValue: debouncedSearchQuery, setValue: setSearchQuery } = useDebouncedState("", 150)
  const [unresolvedOnly, setUnresolvedOnly] = React.useState(false)
  const [limit, setLimit] = React.useState(100)

  // Selection & modals
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set())
  const [resolveAllOpen, setResolveAllOpen] = React.useState(false)
  const [purgeOpen, setPurgeOpen] = React.useState(false)
  const [purgeDays, setPurgeDays] = React.useState("30")

  const hasFilters =
    severityFilter !== "all" ||
    sourceFilter !== "all" ||
    searchQuery.trim().length > 0 ||
    unresolvedOnly ||
    limit !== 100

  const currentData = hasFilters
    ? (filteredResult ?? initialResult)
    : overrideResult && overrideResult.base === initialResult
      ? overrideResult.data
      : initialResult

  const alerts = currentData.rows
  const totalCount = currentData.totalCount
  const sources = currentData.sources

  const sourceItems = React.useMemo(() => {
    const items: Record<string, string> = { all: "All sources" }
    for (const s of sources) {
      items[s] = s
    }
    return items
  }, [sources])

  const fetchAlerts = React.useCallback(
    async (nextLimit = limit) => {
      setLoading(true)
      try {
        const res = await queryOperatorAlertsAction({
          severity: severityFilter === "all" ? null : severityFilter,
          source: sourceFilter === "all" ? null : sourceFilter,
          search: searchQuery.trim() || null,
          unresolvedOnly,
          limit: nextLimit,
          offset: 0,
        })
        if (
          severityFilter !== "all" ||
          sourceFilter !== "all" ||
          searchQuery.trim().length > 0 ||
          unresolvedOnly ||
          nextLimit !== 100
        ) {
          setFilteredResult(res)
        } else {
          setFilteredResult(null)
          setOverrideResult({ base: initialResult, data: res })
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Failed to load alerts")
      } finally {
        setLoading(false)
      }
    },
    [severityFilter, sourceFilter, searchQuery, unresolvedOnly, limit, initialResult]
  )

  const alertsQueryEnabled =
    severityFilter !== "all" ||
    sourceFilter !== "all" ||
    debouncedSearchQuery.trim().length > 0 ||
    unresolvedOnly ||
    limit !== 100
  useAppQuery({
    queryKey: ["admin-operator-alerts", severityFilter, sourceFilter, debouncedSearchQuery.trim(), unresolvedOnly, limit],
    queryFn: async () => {
      const res = await queryOperatorAlertsAction({
        severity: severityFilter === "all" ? null : severityFilter,
        source: sourceFilter === "all" ? null : sourceFilter,
        search: debouncedSearchQuery.trim() || null,
        unresolvedOnly,
        limit,
        offset: 0,
      })
      setFilteredResult(res)
      return res
    },
    enabled: alertsQueryEnabled,
    staleTime: 0,
    retry: false,
  })

  const selectedAlerts = React.useMemo(
    () => alerts.filter((a) => selectedIds.has(a.id)),
    [alerts, selectedIds]
  )
  const selectedUnresolvedIds = React.useMemo(
    () => selectedAlerts.filter((a) => a.resolvedAt == null).map((a) => a.id),
    [selectedAlerts]
  )
  const selectedResolvedIds = React.useMemo(
    () => selectedAlerts.filter((a) => a.resolvedAt != null).map((a) => a.id),
    [selectedAlerts]
  )

  const allVisibleSelected =
    alerts.length > 0 && alerts.every((a) => selectedIds.has(a.id))
  const someVisibleSelected =
    !allVisibleSelected && alerts.some((a) => selectedIds.has(a.id))

  function toggleRowSelection(id: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function toggleSelectAllVisible(checked: boolean) {
    if (!checked) {
      setSelectedIds(new Set())
      return
    }
    setSelectedIds(new Set(alerts.map((a) => a.id)))
  }

  async function handleResolveIds(ids: string[]) {
    if (ids.length === 0) return
    setBulkBusy(true)
    try {
      const res = await resolveOperatorAlerts(ids)
      const resolver = currentUserEmail || "operator"
      const now = new Date()
      const idSet = new Set(ids)
      const mapped = alerts.map((a) =>
        idSet.has(a.id) && a.resolvedAt == null
          ? { ...a, resolvedAt: now, resolvedBy: resolver }
          : a
      )
      const nextRows = unresolvedOnly
        ? mapped.filter((a) => a.resolvedAt == null)
        : mapped
      const nextData: OperatorAlertQueryResult = {
        ...currentData,
        rows: nextRows,
        totalCount: unresolvedOnly
          ? Math.max(0, currentData.totalCount - res.resolvedCount)
          : currentData.totalCount,
        unresolvedCount: Math.max(0, currentData.unresolvedCount - res.resolvedCount),
      }
      if (hasFilters) {
        setFilteredResult(nextData)
      } else {
        setOverrideResult({ base: initialResult, data: nextData })
      }
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
      toast.success(`Resolved ${res.resolvedCount} alert(s)`)
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to resolve alerts")
    } finally {
      setBulkBusy(false)
    }
  }

  async function handleReopenIds(ids: string[]) {
    if (ids.length === 0) return
    setBulkBusy(true)
    try {
      const res = await reopenOperatorAlertsAction(ids)
      const idSet = new Set(ids)
      const nextData: OperatorAlertQueryResult = {
        ...currentData,
        rows: alerts.map((a) =>
          idSet.has(a.id) ? { ...a, resolvedAt: null, resolvedBy: null } : a
        ),
        unresolvedCount: currentData.unresolvedCount + res.reopenedCount,
      }
      if (hasFilters) {
        setFilteredResult(nextData)
      } else {
        setOverrideResult({ base: initialResult, data: nextData })
      }
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
      toast.success(`Reopened ${res.reopenedCount} alert(s)`)
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to reopen alerts")
    } finally {
      setBulkBusy(false)
    }
  }

  async function handleResolveAllMatching() {
    setBulkBusy(true)
    try {
      const res = await resolveMatchingOperatorAlertsAction({
        severity: severityFilter === "all" ? null : severityFilter,
        source: sourceFilter === "all" ? null : sourceFilter,
        search: searchQuery.trim() || null,
      })
      setResolveAllOpen(false)
      setSelectedIds(new Set())
      toast.success(`Resolved ${res.resolvedCount} matching alert(s)`)
      await fetchAlerts(limit)
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to resolve matching alerts")
    } finally {
      setBulkBusy(false)
    }
  }

  async function handlePurgeResolved() {
    setBulkBusy(true)
    try {
      const res = await purgeResolvedOperatorAlertsAction(Number(purgeDays))
      setPurgeOpen(false)
      setSelectedIds(new Set())
      toast.success(`Deleted ${res.deletedCount} resolved alert(s)`)
      await fetchAlerts(limit)
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to purge resolved alerts")
    } finally {
      setBulkBusy(false)
    }
  }

  const visibleUnresolvedCount = alerts.filter((a) => a.resolvedAt == null).length

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Operator Alerts ({totalCount})</CardTitle>
              <CardDescription>
                Application incidents and runtime errors recorded across the server.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkBusy || visibleUnresolvedCount === 0}
                onClick={() => setResolveAllOpen(true)}
              >
                <CheckCircle2Icon className="size-3.5" />
                Resolve matching
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkBusy}
                onClick={() => setPurgeOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
                Purge resolved
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void fetchAlerts(limit)}
                disabled={loading}
              >
                <RefreshCwIcon className={`size-4 ${loading ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="grid gap-4">
          {/* Filter bar */}
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "critical", "error", "warning", "info"] as const).map((sev) => (
              <ChoiceChip
                key={sev}
                selected={severityFilter === sev}
                onClick={() => {
                  setSeverityFilter(sev)
                  setSelectedIds(new Set())
                }}
              >
                {sev === "all" ? "All" : SEVERITY_META[sev].label}
              </ChoiceChip>
            ))}

            <Select
              items={sourceItems}
              value={sourceFilter}
              onValueChange={(value) => {
                if (value) {
                  setSourceFilter(value)
                  setSelectedIds(new Set())
                }
              }}
            >
              <SelectTrigger size="sm" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                {sources.map((src) => (
                  <SelectItem key={src} value={src}>
                    {src}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="relative min-w-48 flex-1 sm:max-w-xs">
              <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search alerts, orgs, users…"
                className="h-7 pl-8 text-xs"
              />
            </div>

            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch
                size="sm"
                checked={unresolvedOnly}
                onCheckedChange={(checked) => {
                  setUnresolvedOnly(checked)
                  setSelectedIds(new Set())
                }}
                aria-label="Unresolved only"
              />
              Unresolved only
            </label>
          </div>

          {/* Selection toolbar */}
          {alerts.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
              <label className="flex items-center gap-2 font-medium">
                <Checkbox
                  checked={allVisibleSelected}
                  indeterminate={someVisibleSelected}
                  onCheckedChange={(checked) => toggleSelectAllVisible(checked === true)}
                  aria-label="Select all visible alerts"
                />
                <span>
                  {selectedIds.size > 0
                    ? `${selectedIds.size} of ${alerts.length} selected`
                    : `Select all ${alerts.length} visible`}
                </span>
              </label>

              {selectedIds.size > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  {selectedUnresolvedIds.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={bulkBusy}
                      onClick={() => void handleResolveIds(selectedUnresolvedIds)}
                    >
                      Resolve selected ({selectedUnresolvedIds.length})
                    </Button>
                  ) : null}
                  {selectedResolvedIds.length > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={bulkBusy}
                      onClick={() => void handleReopenIds(selectedResolvedIds)}
                    >
                      Reopen selected ({selectedResolvedIds.length})
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    Clear selection
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {alerts.length === 0 ? (
            <EmptyState
              title="No matching alerts"
              description="Try adjusting your severity, source, or search filters."
            />
          ) : (
            <div className="grid gap-2">
              {alerts.map((alert) => (
                <AlertItem
                  key={alert.id}
                  alert={alert}
                  selected={selectedIds.has(alert.id)}
                  onSelectChange={(checked) => toggleRowSelection(alert.id, checked)}
                  onResolve={(id) => void handleResolveIds([id])}
                  onReopen={(id) => void handleReopenIds([id])}
                />
              ))}
            </div>
          )}

          {alerts.length < totalCount ? (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => {
                  const next = Math.min(500, limit + 100)
                  setLimit(next)
                }}
              >
                Load more ({totalCount - alerts.length} remaining)
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <AlertDialog open={resolveAllOpen} onOpenChange={setResolveAllOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Resolve all matching unresolved alerts?</AlertDialogTitle>
            <AlertDialogDescription>
              Marks every unresolved alert matching your current filters
              {severityFilter !== "all" ? ` (severity: ${SEVERITY_META[severityFilter].label})` : ""}
              {sourceFilter !== "all" ? ` (source: ${sourceFilter})` : ""}
              {searchQuery.trim() ? ` (search: "${searchQuery.trim()}")` : ""} as resolved under{" "}
              {currentUserEmail || "your account"}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={bulkBusy}
              onClick={() => void handleResolveAllMatching()}
            >
              {bulkBusy ? "Resolving…" : "Resolve all matching"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={purgeOpen} onOpenChange={setPurgeOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Purge resolved alerts</DialogTitle>
            <DialogDescription>
              Permanently deletes resolved alerts from history. Unresolved alerts are never removed.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="purge-alerts-window">Retention window</Label>
            <Select
              items={PURGE_WINDOW_ITEMS}
              value={purgeDays}
              onValueChange={(value) => {
                if (value) setPurgeDays(value)
              }}
            >
              <SelectTrigger id="purge-alerts-window" width="full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PURGE_WINDOW_ITEMS).map(([val, label]) => (
                  <SelectItem key={val} value={val}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPurgeOpen(false)}
              disabled={bulkBusy}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={bulkBusy}
              onClick={() => void handlePurgeResolved()}
            >
              {bulkBusy ? "Purging…" : "Delete resolved alerts"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
