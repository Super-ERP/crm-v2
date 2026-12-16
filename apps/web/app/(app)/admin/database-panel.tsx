"use client"

import * as React from "react"
import {
  ActivityIcon,
  AlertTriangleIcon,
  CopyIcon,
  DatabaseIcon,
  DownloadIcon,
  LockIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  TableIcon,
  TerminalSquareIcon,
  XCircleIcon,
} from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge } from "@/components/status-badge"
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
import { Switch } from "@/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { showActionError } from "@/lib/show-action-error"
import type {
  AdminSqlExecutionResult,
  DatabaseOverview,
  DatabaseTableInspectResult,
  DatabaseTableSummary,
} from "@/server/services/platform-admin-types"
import {
  cancelDatabaseQueryAction,
  executeAdminSqlAction,
  getDatabaseOverviewAction,
  inspectDatabaseTableAction,
  listDatabaseTablesAction,
} from "./actions"
import { formatAdminDate, formatBytes } from "./format-utils"

const SQL_PRESETS: Array<{ label: string; sql: string }> = [
  {
    label: "Largest tables",
    sql: `SELECT c.relname AS table_name,
  COALESCE(s.n_live_tup, 0) AS estimated_rows,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
  pg_size_pretty(pg_indexes_size(c.oid)) AS index_size
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY pg_total_relation_size(c.oid) DESC
LIMIT 25`,
  },
  {
    label: "Active queries",
    sql: `SELECT pid, usename, state, wait_event_type, wait_event,
  ROUND(EXTRACT(EPOCH FROM (now() - query_start))::numeric, 2) AS seconds,
  LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
ORDER BY query_start ASC NULLS LAST`,
  },
  {
    label: "Table bloat / dead tuples",
    sql: `SELECT relname AS table_name, n_live_tup, n_dead_tup, last_autovacuum, last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 25`,
  },
  {
    label: "Failed email outbox",
    sql: `SELECT o.name AS organization, e.recipient_email, e.subject, e.attempts, e.last_error, e.created_at
FROM public.email_outbox e
LEFT JOIN public.organization o ON o.id = e.tenant_id
WHERE e.status = 'failed'
ORDER BY e.created_at DESC
LIMIT 50`,
  },
  {
    label: "Sessions by org",
    sql: `SELECT COALESCE(o.name, 'Unscoped') AS organization, count(*) AS active_sessions
FROM public.session s
LEFT JOIN public.organization o ON o.id = s.active_organization_id
WHERE s.expires_at > now()
GROUP BY 1
ORDER BY active_sessions DESC`,
  },
  {
    label: "Unresolved alerts summary",
    sql: `SELECT severity, source, count(*) AS open_count, max(created_at) AS latest_at
FROM public.operator_alerts
WHERE resolved_at IS NULL
GROUP BY 1, 2
ORDER BY open_count DESC`,
  },
]

function formatCellPreview(value: unknown): string {
  if (value === null || value === undefined) return "NULL"
  if (typeof value === "object") {
    const json = JSON.stringify(value)
    return json.length > 90 ? `${json.slice(0, 90)}…` : json
  }
  const str = String(value)
  return str.length > 90 ? `${str.slice(0, 90)}…` : str
}

function downloadRowsCsv(
  filename: string,
  columns: string[],
  rows: Array<Record<string, unknown>>
) {
  const escapeCsv = (val: unknown) => {
    if (val === null || val === undefined) return ""
    const raw = typeof val === "object" ? JSON.stringify(val) : String(val)
    return /[",\n\r]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw
  }
  const lines = [
    columns.map((c) => escapeCsv(c)).join(","),
    ...rows.map((row) => columns.map((col) => escapeCsv(row[col])).join(",")),
  ]
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function downloadRowsJson(filename: string, rows: Array<Record<string, unknown>>) {
  const blob = new Blob([JSON.stringify(rows, null, 2)], {
    type: "application/json;charset=utf-8",
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function DatabasePanel({ active }: { active: boolean }) {
  const [subTab, setSubTab] = React.useState<"overview" | "explorer" | "sql">("overview")

  // Overview state
  const [overview, setOverview] = React.useState<DatabaseOverview | null>(null)
  const [overviewLoading, setOverviewLoading] = React.useState(false)
  const [cancelPidTarget, setCancelPidTarget] = React.useState<number | null>(null)
  const [cancellingPid, setCancellingPid] = React.useState(false)

  // Explorer state
  const [tables, setTables] = React.useState<DatabaseTableSummary[]>([])
  const [tablesLoading, setTablesLoading] = React.useState(false)
  const [tableFilter, setTableFilter] = React.useState("")
  const [selectedTable, setSelectedTable] = React.useState<string | null>(null)
  const [tableView, setTableView] = React.useState<"data" | "schema">("data")
  const [tableSearch, setTableSearch] = React.useState("")
  const [tablePage, setTablePage] = React.useState(1)
  const [sortColumn, setSortColumn] = React.useState<string | null>(null)
  const [sortDir, setSortDir] = React.useState<"asc" | "desc">("desc")
  const [tableData, setTableData] = React.useState<DatabaseTableInspectResult | null>(
    null
  )
  const [tableInspectLoading, setTableInspectLoading] = React.useState(false)

  // SQL Console state
  const [sqlText, setSqlText] = React.useState(SQL_PRESETS[0]!.sql)
  const [allowWrite, setAllowWrite] = React.useState(false)
  const [writeConfirmOpen, setWriteConfirmOpen] = React.useState(false)
  const [writeConfirmInput, setWriteConfirmInput] = React.useState("")
  const [sqlRunning, setSqlRunning] = React.useState(false)
  const [sqlResult, setSqlResult] = React.useState<AdminSqlExecutionResult | null>(null)
  const [sqlError, setSqlError] = React.useState<string | null>(null)

  // Cell preview modal
  const [cellPreview, setCellPreview] = React.useState<{
    column: string
    value: unknown
  } | null>(null)

  const initialLoadedRef = React.useRef(false)

  const loadOverview = React.useCallback(async () => {
    setOverviewLoading(true)
    const res = await getDatabaseOverviewAction()
    setOverviewLoading(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setOverview(res.data)
  }, [])

  const loadTables = React.useCallback(async () => {
    setTablesLoading(true)
    const res = await listDatabaseTablesAction()
    setTablesLoading(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setTables(res.data)
    setSelectedTable((prev) => prev ?? res.data[0]?.tableName ?? null)
  }, [])

  React.useEffect(() => {
    if (!active || initialLoadedRef.current) return
    initialLoadedRef.current = true
    let cancelled = false
    void getDatabaseOverviewAction().then((res) => {
      if (cancelled) return
      if (!res.ok) {
        showActionError(res)
        return
      }
      setOverview(res.data)
    })
    void listDatabaseTablesAction().then((res) => {
      if (cancelled) return
      if (!res.ok) {
        showActionError(res)
        return
      }
      setTables(res.data)
      setSelectedTable((prev) => prev ?? res.data[0]?.tableName ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [active])

  const loadSelectedTable = React.useCallback(
    async (
      name: string,
      opts?: { page?: number; search?: string; sortCol?: string | null; sortOrder?: "asc" | "desc" }
    ) => {
      setTableInspectLoading(true)
      const res = await inspectDatabaseTableAction({
        tableName: name,
        page: opts?.page ?? tablePage,
        pageSize: 25,
        search: (opts?.search ?? tableSearch).trim() || null,
        sortColumn: opts?.sortCol !== undefined ? opts.sortCol : sortColumn,
        sortDir: opts?.sortOrder ?? sortDir,
      })
      setTableInspectLoading(false)
      if (!res.ok) {
        showActionError(res)
        return
      }
      setTableData(res.data)
    },
    [tablePage, tableSearch, sortColumn, sortDir]
  )

  React.useEffect(() => {
    if (!active || subTab !== "explorer" || !selectedTable) return
    let cancelled = false
    void inspectDatabaseTableAction({
      tableName: selectedTable,
      page: tablePage,
      pageSize: 25,
      search: tableSearch.trim() || null,
      sortColumn,
      sortDir,
    }).then((res) => {
      if (cancelled) return
      if (!res.ok) {
        showActionError(res)
        return
      }
      setTableData(res.data)
    })
    return () => {
      cancelled = true
    }
  }, [active, subTab, selectedTable, tablePage, tableSearch, sortColumn, sortDir])

  async function handleConfirmCancelQuery() {
    if (cancelPidTarget === null) return
    setCancellingPid(true)
    const res = await cancelDatabaseQueryAction(cancelPidTarget)
    setCancellingPid(false)
    setCancelPidTarget(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      res.data.cancelled
        ? `Sent cancellation signal to PID ${cancelPidTarget}`
        : `PID ${cancelPidTarget} was already finished`
    )
    void loadOverview()
  }

  async function runSql(writeConfirmed = false) {
    if (!sqlText.trim()) return
    if (allowWrite && !writeConfirmed) {
      setWriteConfirmInput("")
      setWriteConfirmOpen(true)
      return
    }

    setSqlRunning(true)
    setSqlError(null)
    const res = await executeAdminSqlAction({
      sqlText,
      allowWrite,
      writeConfirmation: writeConfirmed ? writeConfirmInput.trim() : undefined,
    })
    setSqlRunning(false)
    if (writeConfirmed) {
      setWriteConfirmOpen(false)
      setWriteConfirmInput("")
      setAllowWrite(false)
    }

    if (!res.ok) {
      setSqlError(res.error)
      return
    }
    setSqlResult(res.data)
    toast.success(
      res.data.mode === "guarded_write"
        ? `Write statement executed (${res.data.durationMs} ms)`
        : `Returned ${res.data.rowCount} row(s) in ${res.data.durationMs} ms`
    )
  }

  const filteredTables = React.useMemo(() => {
    const q = tableFilter.trim().toLowerCase()
    if (!q) return tables
    return tables.filter((t) => t.tableName.toLowerCase().includes(q))
  }, [tables, tableFilter])

  const selectedMeta = tables.find((t) => t.tableName === selectedTable) ?? null
  const tableTotalPages = tableData
    ? Math.max(1, Math.ceil(tableData.totalCount / tableData.pageSize))
    : 1

  return (
    <div className="grid gap-6">
      <Tabs
        value={subTab}
        onValueChange={(value) => {
          if (value === "overview" || value === "explorer" || value === "sql") {
            setSubTab(value)
          }
        }}
        className="gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="overview">
              <ActivityIcon className="size-4" />
              Overview &amp; Activity
            </TabsTrigger>
            <TabsTrigger value="explorer">
              <TableIcon className="size-4" />
              Table Explorer ({tables.length})
            </TabsTrigger>
            <TabsTrigger value="sql">
              <TerminalSquareIcon className="size-4" />
              SQL Console
            </TabsTrigger>
          </TabsList>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void loadOverview()
              void loadTables()
            }}
            disabled={overviewLoading || tablesLoading}
          >
            <RefreshCwIcon
              className={`size-3.5 ${overviewLoading || tablesLoading ? "animate-spin" : ""}`}
            />
            Refresh DB stats
          </Button>
        </div>

        {/* Sub-tab 1: Overview & Activity */}
        <TabsContent value="overview" className="grid gap-6">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground">PostgreSQL Engine</p>
                <p className="mt-1 truncate text-sm font-semibold">
                  {overview?.version.split(",")[0] ?? "Loading…"}
                </p>
                <p className="text-xs text-muted-foreground">
                  DB: {overview?.databaseName ?? "—"}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground">Database Size</p>
                <p className="mt-1 text-sm font-semibold">
                  {formatBytes(overview?.sizeBytes)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {tables.length} public tables
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground">Connections</p>
                <p className="mt-1 text-sm font-semibold">
                  {overview
                    ? `${overview.totalConnections} / ${overview.maxConnections}`
                    : "—"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {overview
                    ? `${overview.activeConnections} active · ${overview.idleConnections} idle · ${overview.idleInTransactionConnections} idle-in-tx`
                    : ""}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground">Buffer Cache Hit</p>
                <p className="mt-1 text-sm font-semibold">
                  {overview?.cacheHitRatio != null ? `${overview.cacheHitRatio}%` : "—"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {overview?.migrations.length ?? 0} recent migrations
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Active PostgreSQL Backends</CardTitle>
              <CardDescription>
                Live sessions from <code>pg_stat_activity</code>. Cancel stuck queries without
                interrupting healthy connections.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!overview || overview.activeQueries.length === 0 ? (
                <EmptyState
                  icon={ActivityIcon}
                  title="No other active backends"
                  description="Only your inspection pool is currently connected."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>PID</TableHead>
                      <TableHead>Role &amp; App</TableHead>
                      <TableHead>State</TableHead>
                      <TableHead>Duration</TableHead>
                      <TableHead>Query</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {overview.activeQueries.map((q) => (
                      <TableRow key={q.pid}>
                        <TableCell className="font-mono text-xs">{q.pid}</TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium">{q.username}</div>
                          <div className="text-muted-foreground">
                            {q.applicationName || "psql / client"}
                          </div>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            status={q.state === "active" ? "open" : "draft"}
                            label={q.state}
                          />
                          {q.waitEvent ? (
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              Wait: {q.waitEventType}/{q.waitEvent}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {q.durationMs} ms
                        </TableCell>
                        <TableCell className="max-w-md">
                          <code className="block truncate text-xs text-muted-foreground">
                            {q.query || "—"}
                          </code>
                        </TableCell>
                        <TableCell className="text-right">
                          {q.state === "active" ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setCancelPidTarget(q.pid)}
                            >
                              <XCircleIcon className="size-3.5" />
                              Cancel
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Applied Drizzle Migrations</CardTitle>
              <CardDescription>
                Most recent schema migrations recorded in <code>drizzle.__drizzle_migrations</code>.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!overview || overview.migrations.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No migration ledger rows visible.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>ID</TableHead>
                      <TableHead>Migration Hash</TableHead>
                      <TableHead>Applied At</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {overview.migrations.map((m) => (
                      <TableRow key={String(m.id)}>
                        <TableCell className="font-mono text-xs">{String(m.id)}</TableCell>
                        <TableCell className="font-mono text-xs break-all">
                          {m.hash}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatAdminDate(m.createdAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Sub-tab 2: Table Explorer */}
        <TabsContent value="explorer">
          <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
            <Card className="h-fit">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Public Tables ({tables.length})</CardTitle>
                <div className="relative mt-2">
                  <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                  <Input
                    value={tableFilter}
                    onChange={(e) => setTableFilter(e.target.value)}
                    placeholder="Filter tables…"
                    className="h-7 pl-8 text-xs"
                  />
                </div>
              </CardHeader>
              <CardContent className="max-h-[34rem] overflow-y-auto p-2 pt-0">
                <div className="grid gap-1">
                  {filteredTables.map((t) => {
                    const activeTable = t.tableName === selectedTable
                    return (
                      <button
                        key={t.tableName}
                        type="button"
                        onClick={() => {
                          setSelectedTable(t.tableName)
                          setTablePage(1)
                          setTableSearch("")
                          setSortColumn(null)
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          activeTable
                            ? "bg-primary text-primary-foreground"
                            : "hover:bg-muted"
                        }`}
                      >
                        <span className="truncate font-mono">{t.tableName}</span>
                        <span
                          className={`shrink-0 text-[11px] ${
                            activeTable
                              ? "text-primary-foreground/80"
                              : "text-muted-foreground"
                          }`}
                        >
                          ~{t.estimatedRows}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="font-mono text-base">
                        {selectedTable ?? "Select a table"}
                      </CardTitle>
                      {selectedMeta ? (
                        <>
                          <Badge variant="outline">
                            {formatBytes(selectedMeta.totalBytes)}
                          </Badge>
                          <Badge
                            variant={selectedMeta.rlsForced ? "default" : "secondary"}
                          >
                            {selectedMeta.rlsForced
                              ? "FORCE RLS"
                              : selectedMeta.rlsEnabled
                                ? "RLS on"
                                : "Global / Unscoped"}
                          </Badge>
                        </>
                      ) : null}
                    </div>
                    {tableData ? (
                      <CardDescription className="mt-1">
                        {tableData.totalCount.toLocaleString()} row(s)
                        {tableData.totalIsEstimate ? " (estimated)" : ""} ·{" "}
                        {tableData.columns.length} columns · {tableData.indexes.length}{" "}
                        indexes. Credential/token columns are masked.
                      </CardDescription>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <ChoiceChip
                      selected={tableView === "data"}
                      onClick={() => setTableView("data")}
                    >
                      Rows
                    </ChoiceChip>
                    <ChoiceChip
                      selected={tableView === "schema"}
                      onClick={() => setTableView("schema")}
                    >
                      Schema &amp; Indexes
                    </ChoiceChip>
                    {tableData && tableData.rows.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          downloadRowsCsv(
                            `${tableData.tableName}-page-${tableData.page}.csv`,
                            tableData.columns.map((c) => c.columnName),
                            tableData.rows
                          )
                        }
                      >
                        <DownloadIcon className="size-3.5" />
                        CSV
                      </Button>
                    ) : null}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="grid gap-4">
                {tableView === "data" ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative min-w-52 flex-1 sm:max-w-sm">
                        <SearchIcon className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                        <Input
                          value={tableSearch}
                          onChange={(e) => {
                            setTableSearch(e.target.value)
                            setTablePage(1)
                          }}
                          placeholder="Search text/ID columns in this table…"
                          className="h-7 pl-8 text-xs"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!selectedTable || tableInspectLoading}
                        onClick={() => {
                          if (selectedTable) void loadSelectedTable(selectedTable)
                        }}
                      >
                        <RefreshCwIcon
                          className={`size-3.5 ${tableInspectLoading ? "animate-spin" : ""}`}
                        />
                        Reload
                      </Button>
                    </div>

                    {!tableData || tableData.rows.length === 0 ? (
                      <EmptyState
                        icon={DatabaseIcon}
                        title="No rows matched"
                        description="This table is empty or no rows match your search filter."
                      />
                    ) : (
                      <div className="max-w-full overflow-x-auto rounded-md border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              {tableData.columns.map((col) => (
                                <TableHead
                                  key={col.columnName}
                                  className="whitespace-nowrap font-mono text-xs"
                                >
                                  <button
                                    type="button"
                                    className="inline-flex items-center gap-1 hover:underline"
                                    onClick={() => {
                                      const nextDir =
                                        sortColumn === col.columnName && sortDir === "desc"
                                          ? "asc"
                                          : "desc"
                                      setSortColumn(col.columnName)
                                      setSortDir(nextDir)
                                      setTablePage(1)
                                    }}
                                  >
                                    {col.columnName}
                                    {col.redacted ? (
                                      <LockIcon className="size-3 text-muted-foreground" />
                                    ) : null}
                                  </button>
                                </TableHead>
                              ))}
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {tableData.rows.map((row, rowIdx) => (
                              <TableRow key={rowIdx}>
                                {tableData.columns.map((col) => {
                                  const val = row[col.columnName]
                                  return (
                                    <TableCell
                                      key={col.columnName}
                                      className="max-w-60 truncate font-mono text-xs"
                                    >
                                      {col.redacted && val === "[REDACTED]" ? (
                                        <Badge variant="secondary">[REDACTED]</Badge>
                                      ) : val === null || val === undefined ? (
                                        <span className="text-muted-foreground italic">
                                          NULL
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          className="block max-w-full truncate text-left hover:underline"
                                          onClick={() =>
                                            setCellPreview({
                                              column: col.columnName,
                                              value: val,
                                            })
                                          }
                                        >
                                          {formatCellPreview(val)}
                                        </button>
                                      )}
                                    </TableCell>
                                  )
                                })}
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}

                    {tableData && tableData.totalCount > tableData.pageSize ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          Page {tableData.page} of {tableTotalPages}
                        </span>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={tableData.page <= 1 || tableInspectLoading}
                            onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                          >
                            Previous
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={tableData.page >= tableTotalPages || tableInspectLoading}
                            onClick={() =>
                              setTablePage((p) => Math.min(tableTotalPages, p + 1))
                            }
                          >
                            Next
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : tableData ? (
                  <div className="grid gap-6">
                    <div>
                      <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Columns ({tableData.columns.length})
                      </h4>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Column</TableHead>
                            <TableHead>Type</TableHead>
                            <TableHead>Nullable</TableHead>
                            <TableHead>Default</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {tableData.columns.map((c) => (
                            <TableRow key={c.columnName}>
                              <TableCell className="font-mono text-xs">
                                {c.columnName}{" "}
                                {c.redacted ? (
                                  <Badge variant="secondary" className="ml-1">
                                    Masked
                                  </Badge>
                                ) : null}
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {c.dataType}
                              </TableCell>
                              <TableCell className="text-xs">
                                {c.isNullable ? "Yes" : "Not null"}
                              </TableCell>
                              <TableCell className="max-w-xs truncate font-mono text-xs text-muted-foreground">
                                {c.columnDefault ?? "—"}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>

                    <div>
                      <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Indexes ({tableData.indexes.length})
                      </h4>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Index Name</TableHead>
                            <TableHead>Definition</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {tableData.indexes.map((idx) => (
                            <TableRow key={idx.indexName}>
                              <TableCell className="font-mono text-xs">
                                {idx.indexName}
                              </TableCell>
                              <TableCell className="font-mono text-xs text-muted-foreground break-all">
                                {idx.indexDef}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Sub-tab 3: Audited SQL Console (Option 1B) */}
        <TabsContent value="sql" className="grid gap-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="flex items-center gap-2">
                      <TerminalSquareIcon className="size-4" />
                      PostgreSQL Console
                    </CardTitle>
                    <StatusBadge
                      status={allowWrite ? "pending_review" : "active"}
                      label={allowWrite ? "Guarded write mode" : "Read-only transaction"}
                    />
                  </div>
                  <CardDescription className="mt-1">
                    Single-statement execution with a 10s timeout, 500-row cap, and mandatory{" "}
                    <code>audit_log</code> recording. Press <code>Ctrl/Cmd + Enter</code> to
                    run.
                  </CardDescription>
                </div>

                <label className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs">
                  <Switch
                    size="sm"
                    checked={allowWrite}
                    onCheckedChange={setAllowWrite}
                    aria-label="Enable guarded write SQL mode"
                  />
                  <span className={allowWrite ? "font-medium text-warning" : "text-muted-foreground"}>
                    Guarded write mode
                  </span>
                </label>
              </div>
            </CardHeader>

            <CardContent className="grid gap-4">
              {allowWrite ? (
                <StatusCallout tone="warning">
                  <strong>Guarded Write Mode enabled (single execution):</strong> mutations run
                  inside a PostgreSQL transaction, log the full SQL text to{" "}
                  <code>audit_log</code>, block cluster/role DDL and <code>audit_log</code>{" "}
                  tampering, and require typing <code>EXECUTE WRITE</code> before running.
                </StatusCallout>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-muted-foreground">Presets:</span>
                {SQL_PRESETS.map((preset) => (
                  <ChoiceChip
                    key={preset.label}
                    selected={sqlText.trim() === preset.sql.trim()}
                    onClick={() => {
                      setSqlText(preset.sql)
                      setSqlError(null)
                    }}
                  >
                    {preset.label}
                  </ChoiceChip>
                ))}
              </div>

              <Textarea
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault()
                    void runSql(false)
                  }
                }}
                rows={7}
                spellCheck={false}
                className="font-mono text-xs"
                placeholder="SELECT * FROM public.organization ORDER BY created_at DESC LIMIT 20"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">
                  Multi-statement batches, transaction control verbs, and audit tampering are
                  blocked.
                </span>
                <Button
                  type="button"
                  variant={allowWrite ? "destructive" : "default"}
                  disabled={sqlRunning || !sqlText.trim()}
                  onClick={() => void runSql(false)}
                >
                  {allowWrite ? (
                    <ShieldAlertIcon className="size-4" />
                  ) : (
                    <PlayIcon className="size-4" />
                  )}
                  {sqlRunning
                    ? "Running…"
                    : allowWrite
                      ? "Run guarded write SQL"
                      : "Run read-only query"}
                </Button>
              </div>

              {sqlError ? (
                <StatusCallout tone="danger">
                  <pre className="whitespace-pre-wrap break-all font-mono text-xs">
                    {sqlError}
                  </pre>
                </StatusCallout>
              ) : null}

              {sqlResult ? (
                <div className="grid gap-3 border-t pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="outline">{sqlResult.durationMs} ms</Badge>
                      <Badge variant="secondary">{sqlResult.rowCount} row(s)</Badge>
                      {sqlResult.affectedRows !== null ? (
                        <Badge variant="outline">
                          Affected rows: {sqlResult.affectedRows}
                        </Badge>
                      ) : null}
                      {sqlResult.truncated ? (
                        <Badge variant="destructive">Capped at 500 rows</Badge>
                      ) : null}
                    </div>
                    {sqlResult.rows.length > 0 ? (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            downloadRowsCsv(
                              `sql-result-${Date.now()}.csv`,
                              sqlResult.columns,
                              sqlResult.rows
                            )
                          }
                        >
                          <DownloadIcon className="size-3.5" />
                          Export CSV
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            downloadRowsJson(`sql-result-${Date.now()}.json`, sqlResult.rows)
                          }
                        >
                          <DownloadIcon className="size-3.5" />
                          Export JSON
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {sqlResult.rows.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Query completed with 0 returned rows.
                    </p>
                  ) : (
                    <div className="max-h-[28rem] max-w-full overflow-auto rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {sqlResult.columns.map((col) => (
                              <TableHead key={col} className="whitespace-nowrap font-mono text-xs">
                                {col}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {sqlResult.rows.map((row, idx) => (
                            <TableRow key={idx}>
                              {sqlResult.columns.map((col) => {
                                const val = row[col]
                                return (
                                  <TableCell
                                    key={col}
                                    className="max-w-72 truncate font-mono text-xs"
                                  >
                                    {val === null || val === undefined ? (
                                      <span className="text-muted-foreground italic">NULL</span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="block max-w-full truncate text-left hover:underline"
                                        onClick={() =>
                                          setCellPreview({ column: col, value: val })
                                        }
                                      >
                                        {formatCellPreview(val)}
                                      </button>
                                    )}
                                  </TableCell>
                                )
                              })}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Cancel active backend query AlertDialog */}
      <AlertDialog
        open={cancelPidTarget !== null}
        onOpenChange={(open) => {
          if (!open && !cancellingPid) setCancelPidTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel query PID {cancelPidTarget}?</AlertDialogTitle>
            <AlertDialogDescription>
              Sends <code>pg_cancel_backend({cancelPidTarget})</code> to gracefully cancel
              this running SQL statement and logs the action to the platform audit trail.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancellingPid}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={cancellingPid}
              onClick={() => void handleConfirmCancelQuery()}
            >
              {cancellingPid ? "Cancelling…" : "Cancel query"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Guarded Write SQL Confirmation AlertDialog */}
      <AlertDialog
        open={writeConfirmOpen}
        onOpenChange={(open) => {
          if (!open && !sqlRunning) {
            setWriteConfirmOpen(false)
            setWriteConfirmInput("")
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangleIcon className="size-5 text-warning" />
              Confirm Guarded Write SQL Execution
            </AlertDialogTitle>
            <AlertDialogDescription>
              This statement will run with privileged database access and be recorded in{" "}
              <code>audit_log</code>. Review carefully before executing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <pre className="max-h-40 overflow-auto rounded bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap break-all">
            {sqlText.trim()}
          </pre>
          <div className="grid gap-1.5">
            <Label htmlFor="confirm-write-sql" className="text-xs">
              Type <code>EXECUTE WRITE</code> to unlock execution
            </Label>
            <Input
              id="confirm-write-sql"
              value={writeConfirmInput}
              onChange={(e) => setWriteConfirmInput(e.target.value)}
              placeholder="EXECUTE WRITE"
              disabled={sqlRunning}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sqlRunning}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={sqlRunning || writeConfirmInput.trim() !== "EXECUTE WRITE"}
              onClick={() => void runSql(true)}
            >
              {sqlRunning ? "Executing…" : "Execute write SQL"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cell Value Inspector */}
      <Dialog open={cellPreview !== null} onOpenChange={(o) => !o && setCellPreview(null)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">
              {cellPreview?.column ?? "Value"}
            </DialogTitle>
            <DialogDescription>Full serialized cell value</DialogDescription>
          </DialogHeader>
          <pre className="max-h-80 overflow-auto rounded bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
            {cellPreview
              ? typeof cellPreview.value === "object"
                ? JSON.stringify(cellPreview.value, null, 2)
                : String(cellPreview.value)
              : ""}
          </pre>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (!cellPreview) return
                const text =
                  typeof cellPreview.value === "object"
                    ? JSON.stringify(cellPreview.value, null, 2)
                    : String(cellPreview.value)
                void navigator.clipboard?.writeText(text)
                toast.success("Copied to clipboard")
              }}
            >
              <CopyIcon className="size-3.5" />
              Copy
            </Button>
            <Button type="button" onClick={() => setCellPreview(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
