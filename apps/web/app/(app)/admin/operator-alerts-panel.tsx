"use client"

import * as React from "react"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  InfoIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react"
import { toast } from "sonner"

import {
  listOperatorAlerts,
  resolveOperatorAlerts,
} from "@/app/(app)/_shared/operator-alert-actions"
import { EmptyState } from "@/components/empty-state"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Switch } from "@/components/ui/switch"
import type { OperatorAlertRow } from "@/server/services/operator-alerts-types"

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
  onResolve,
}: {
  alert: OperatorAlertRow
  onResolve: (id: string) => void
}) {
  const [expanded, setExpanded] = React.useState(false)
  const resolved = alert.resolvedAt != null

  return (
    <div className={`rounded-lg border px-3 py-2.5 ${resolved ? "opacity-60" : ""}`}>
      <div className="flex items-start gap-2.5">
        <SeverityBadge severity={alert.severity} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-medium">{alert.summary}</p>
            <span className="shrink-0 text-xs text-muted-foreground">
              {new Date(alert.createdAt).toLocaleString()}
            </span>
          </div>
          {alert.tenantName ? (
            <p className="text-xs text-muted-foreground">
              {alert.tenantName}
              {alert.userEmail ? ` · ${alert.userEmail}` : ""}
            </p>
          ) : alert.userEmail ? (
            <p className="text-xs text-muted-foreground">{alert.userEmail}</p>
          ) : null}
          {resolved && alert.resolvedBy ? (
            <p className="mt-1 text-xs text-success">
              <CheckCircle2Icon className="mr-1 inline size-3" />
              Resolved by {alert.resolvedBy}
            </p>
          ) : null}
        </div>
      </div>

      {alert.detail ? (
        <>
          <button
            type="button"
            className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (
              <ChevronUpIcon className="size-3" />
            ) : (
              <ChevronDownIcon className="size-3" />
            )}
            {expanded ? "Hide detail" : "Show detail"}
          </button>
          {expanded ? (
            <pre className="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-xs text-muted-foreground whitespace-pre-wrap break-all">
              {alert.detail}
            </pre>
          ) : null}
        </>
      ) : null}

      {!resolved ? (
        <div className="mt-2 flex justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onResolve(alert.id)}
          >
            Mark resolved
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function OperatorAlertsPanel({
  initialAlerts,
  currentUserEmail,
  onChanged,
}: {
  initialAlerts: OperatorAlertRow[]
  currentUserEmail?: string
  onChanged: () => void
}) {
  const [alerts, setAlerts] = React.useState<OperatorAlertRow[]>(initialAlerts)
  const [loading, setLoading] = React.useState(false)
  const [filter, setFilter] = React.useState<Severity | "all">("all")
  const [unresolvedOnly, setUnresolvedOnly] = React.useState(false)

  async function reload() {
    setLoading(true)
    try {
      const data = await listOperatorAlerts({ limit: 100 })
      setAlerts(data)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load alerts")
    } finally {
      setLoading(false)
    }
  }

  async function handleResolve(id: string) {
    try {
      await resolveOperatorAlerts([id])
      setAlerts((prev) =>
        prev.map((a) =>
          a.id === id
            ? {
                ...a,
                resolvedAt: new Date(),
                resolvedBy: currentUserEmail || "operator",
              }
            : a
        )
      )
      toast.success("Alert resolved")
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to resolve alert")
    }
  }

  const displayed = alerts.filter((a) => {
    if (filter !== "all" && a.severity !== filter) return false
    if (unresolvedOnly && a.resolvedAt != null) return false
    return true
  })

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Operator Alerts</CardTitle>
            <CardDescription>
              Application incidents and runtime errors recorded across the server.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void reload()}
            disabled={loading}
          >
            <RefreshCwIcon className={`size-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "critical", "error", "warning", "info"] as const).map((sev) => (
            <ChoiceChip
              key={sev}
              selected={filter === sev}
              onClick={() => setFilter(sev)}
            >
              {sev === "all" ? "All" : SEVERITY_META[sev].label}
            </ChoiceChip>
          ))}
          <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch
              size="sm"
              checked={unresolvedOnly}
              onCheckedChange={setUnresolvedOnly}
              aria-label="Unresolved only"
            />
            Unresolved only
          </label>
        </div>

        {displayed.length === 0 ? (
          <EmptyState
            title="No matching alerts"
            description="Try another severity or include resolved alerts."
          />
        ) : (
          <div className="grid gap-2">
            {displayed.map((alert) => (
              <AlertItem
                key={alert.id}
                alert={alert}
                onResolve={(id) => void handleResolve(id)}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
