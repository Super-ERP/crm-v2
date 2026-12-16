"use client"

import * as React from "react"
import { EyeIcon, HistoryIcon, RefreshCwIcon, SearchIcon } from "lucide-react"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge } from "@/components/status-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { showActionError } from "@/lib/show-action-error"
import type { OrgRow } from "@/app/(app)/_shared/entity-actions"
import type { PlatformAuditLogRow } from "@/server/services/platform-admin-types"
import { listPlatformAuditLogAction } from "./actions"
import { formatAdminDate } from "./format-utils"

const PAGE_SIZE = 40

const OUTCOME_ITEMS: Record<"all" | "success" | "denied" | "error", string> = {
  all: "All outcomes",
  success: "Success",
  denied: "Denied",
  error: "Error",
}

export function AuditLogPanel({
  active,
  organizations,
}: {
  active: boolean
  organizations: OrgRow[]
}) {
  const [rows, setRows] = React.useState<PlatformAuditLogRow[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [loading, setLoading] = React.useState(false)
  const [loadedKey, setLoadedKey] = React.useState("")
  const [scopeSelect, setScopeSelect] = React.useState<string>("all")
  const [outcome, setOutcome] = React.useState<"all" | "success" | "denied" | "error">("all")
  const [search, setSearch] = React.useState("")
  const [page, setPage] = React.useState(1)
  const [inspecting, setInspecting] = React.useState<PlatformAuditLogRow | null>(null)

  const scopeItems = React.useMemo(() => {
    const map: Record<string, string> = {
      all: "All scopes",
      global: "Platform (Global)",
    }
    for (const org of organizations) {
      map[org.id] = org.name
    }
    return map
  }, [organizations])

  const queryParams = React.useMemo(() => {
    const isGlobal = scopeSelect === "global"
    const isSpecificOrg = scopeSelect !== "all" && !isGlobal
    return {
      scope: (isGlobal ? "global" : isSpecificOrg ? "tenant" : "all") as
        | "all"
        | "global"
        | "tenant",
      tenantId: isSpecificOrg ? scopeSelect : null,
      outcome,
      search: search.trim() || null,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }
  }, [scopeSelect, outcome, search, page])

  const queryKey = JSON.stringify(queryParams)

  const reloadNow = React.useCallback(async () => {
    setLoading(true)
    const res = await listPlatformAuditLogAction(queryParams)
    setLoading(false)
    setLoadedKey(queryKey)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setRows(res.data.rows)
    setTotalCount(res.data.totalCount)
  }, [queryParams, queryKey])

  React.useEffect(() => {
    if (!active) return
    let cancelled = false
    void listPlatformAuditLogAction(queryParams).then((res) => {
      if (cancelled) return
      setLoadedKey(queryKey)
      if (!res.ok) {
        showActionError(res)
        return
      }
      setRows(res.data.rows)
      setTotalCount(res.data.totalCount)
    })
    return () => {
      cancelled = true
    }
  }, [active, queryParams, queryKey])

  const loadedOnce = loadedKey !== ""
  const isFetching = loading || (active && loadedKey !== queryKey)
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <HistoryIcon className="size-4" />
                Cross-Organization Audit Log ({totalCount})
              </CardTitle>
              <CardDescription>
                Append-only operational trail across every tenant and Platform Admin action.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void reloadNow()}
              disabled={isFetching}
            >
              <RefreshCwIcon className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </CardHeader>

        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              items={scopeItems}
              value={scopeSelect}
              onValueChange={(value) => {
                if (value) {
                  setScopeSelect(value)
                  setPage(1)
                }
              }}
            >
              <SelectTrigger size="sm" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All scopes</SelectItem>
                <SelectItem value="global">Platform (Global)</SelectItem>
                {organizations.map((org) => (
                  <SelectItem key={org.id} value={org.id}>
                    {org.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={OUTCOME_ITEMS}
              value={outcome}
              onValueChange={(value) => {
                if (value) {
                  setOutcome(value as "all" | "success" | "denied" | "error")
                  setPage(1)
                }
              }}
            >
              <SelectTrigger size="sm" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(OUTCOME_ITEMS) as Array<keyof typeof OUTCOME_ITEMS>).map(
                  (key) => (
                    <SelectItem key={key} value={key}>
                      {OUTCOME_ITEMS[key]}
                    </SelectItem>
                  )
                )}
              </SelectContent>
            </Select>

            <div className="relative min-w-52 flex-1 sm:max-w-sm">
              <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(1)
                }}
                placeholder="Search action, entity, actor email…"
                className="h-7 pl-8 text-xs"
              />
            </div>
          </div>

          {loadedOnce && rows.length === 0 ? (
            <EmptyState
              icon={HistoryIcon}
              title="No matching audit entries"
              description="Try broadening your scope, outcome, or search filters."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Action &amp; Entity</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead className="text-right">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {formatAdminDate(row.createdAt)}
                    </TableCell>
                    <TableCell className="text-xs">
                      {row.tenantName ? (
                        <Badge variant="outline">{row.tenantName}</Badge>
                      ) : (
                        <Badge variant="secondary">Platform</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {row.actorEmail ?? (
                        <span className="text-muted-foreground">System</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <code className="text-xs font-medium">{row.action}</code>
                      <div className="text-xs text-muted-foreground">
                        {row.entityType}: {row.entityId}
                      </div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge
                        status={row.outcome === "success" ? "active" : "rejected"}
                        label={OUTCOME_ITEMS[row.outcome] ?? row.outcome}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setInspecting(row)}
                      >
                        <EyeIcon className="size-3.5" />
                        Inspect
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}

          {totalCount > PAGE_SIZE ? (
            <div className="flex items-center justify-between gap-3 border-t pt-3 text-xs text-muted-foreground">
              <span>
                Page {page} of {totalPages} · {totalCount} events
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || isFetching}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages || isFetching}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={inspecting !== null} onOpenChange={(o) => !o && setInspecting(null)}>
        <DialogContent size="wide">
          <DialogHeader>
            <DialogTitle>{inspecting?.action ?? "Audit entry"}</DialogTitle>
            <DialogDescription>
              {inspecting
                ? `${formatAdminDate(inspecting.createdAt)} · ${inspecting.tenantName ?? "Platform (Global)"} · ${inspecting.actorEmail ?? "System"}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {inspecting ? (
            <div className="grid gap-3 text-xs">
              <div className="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-3">
                <div>
                  <span className="text-muted-foreground">Entity</span>
                  <p className="font-medium break-all">
                    {inspecting.entityType} / {inspecting.entityId}
                  </p>
                </div>
                <div>
                  <span className="text-muted-foreground">Source</span>
                  <p className="font-medium">{inspecting.source}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">IP Address</span>
                  <p className="font-medium">{inspecting.ip ?? "—"}</p>
                </div>
              </div>

              {inspecting.metadata != null ? (
                <div className="grid gap-1">
                  <span className="font-medium text-muted-foreground">Metadata</span>
                  <pre className="max-h-48 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap break-all">
                    {JSON.stringify(inspecting.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}

              {inspecting.before != null ? (
                <div className="grid gap-1">
                  <span className="font-medium text-muted-foreground">Before</span>
                  <pre className="max-h-48 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap break-all">
                    {JSON.stringify(inspecting.before, null, 2)}
                  </pre>
                </div>
              ) : null}

              {inspecting.after != null ? (
                <div className="grid gap-1">
                  <span className="font-medium text-muted-foreground">After</span>
                  <pre className="max-h-48 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap break-all">
                    {JSON.stringify(inspecting.after, null, 2)}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setInspecting(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
