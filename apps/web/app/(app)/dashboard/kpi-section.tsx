"use client"

import * as React from "react"
import Link from "next/link"
import {
  ClipboardCheck,
  CalendarClock,
  TrendingUp,
  Target,
  type LucideIcon,
} from "lucide-react"

import { Card, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { formatMoney } from "@/lib/format"
import { usePermissions } from "@/components/command-palette"
import { APPROVALS_NAV_PERMISSIONS } from "@/lib/approvals-nav"
import { PERMISSIONS } from "@/lib/permissions"
import { cn } from "@/lib/utils"
import type { OpenPipeline } from "./actions"
import { useDashboardCurrency } from "./dashboard-currency"

/** Tinted icon-chip palettes for the KPI cards. */
const CHIP: Record<"sky" | "violet" | "amber" | "red" | "muted", string> = {
  sky: "bg-info-soft text-info dark:bg-info/15",
  violet: "bg-chart-1/10 text-chart-1",
  amber: "bg-warning-soft text-warning dark:bg-warning/15",
  red: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  muted: "bg-muted text-muted-foreground",
}

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  chip,
  attention,
  href,
}: {
  label: string
  value: React.ReactNode
  hint: string
  icon: LucideIcon
  chip: keyof typeof CHIP
  /** Accent ring when the metric needs action. */
  attention?: "amber" | "red"
  /** List behind the figure; omit when the viewer cannot open it. */
  href?: string
}) {
  return (
    <Card
      className={cn(
        href && "relative transition-colors hover:bg-muted/40",
        attention === "amber" && "ring-1 ring-warning/40",
        attention === "red" && "ring-1 ring-destructive/40"
      )}
    >
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm text-muted-foreground">{label}</span>
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md",
              CHIP[chip]
            )}
          >
            <Icon className="size-4" />
          </span>
        </div>
        <CardTitle className="text-2xl tabular-nums">
          {href ? <Link href={href} aria-label={`Open ${label}`} className="after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring">{value}</Link> : value}
        </CardTitle>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardHeader>
    </Card>
  )
}

function PipelineCards({ scope, p }: { scope: Scope; p: OpenPipeline }) {
  const team = scope === "team"
  const { currency } = useDashboardCurrency()
  const funnelHref = usePermissions().has(PERMISSIONS.OPPORTUNITY_VIEW) ? "/funnel" : undefined
  const selected = p.byCurrency.find((row) => row.currency === currency)
  return (
    <>
      <KpiCard
        label={team ? "Open Funnel Value" : "My Open Funnel Value"}
        icon={TrendingUp}
        href={funnelHref}
        chip="sky"
        value={formatMoney(selected?.total ?? "0", currency)}
        hint={`${selected?.count ?? 0} ${currency} ${team ? "team" : "owned"} funnels`}
      />
      <KpiCard
        label={team ? "Open Funnels" : "My Open Funnels"}
        icon={Target}
        href={funnelHref}
        chip="violet"
        value={p.count}
        hint={team ? "Open funnels across the team" : "Funnels you own still in flight"}
      />
    </>
  )
}

type Scope = "my" | "team"

/**
 * The four KPI cards. When the user can view all records, the two funnel-rollup
 * cards gain a My/Team toggle (defaulting to Team) so an Owner/Viewer who owns
 * nothing still lands on a useful tenant-wide rollup. The approval card counts
 * what the user can actually action (see {@link DashboardData.canApproveAll}).
 */
export function KpiSection({
  myPipeline,
  orgPipeline,
  approvalsCount,
  approvalsFailed = false,
  canApproveAll,
  followUpsCount,
  followUpDueDays,
  hasOverdue,
}: {
  myPipeline: OpenPipeline
  orgPipeline: OpenPipeline | null
  approvalsCount: number
  approvalsFailed?: boolean
  canApproveAll: boolean
  followUpsCount: number
  followUpDueDays: number
  hasOverdue: boolean
}) {
  // Default to the tenant-wide view when available, so view-all roles see a
  // populated page on first load even when they personally own nothing.
  const [scope, setScope] = React.useState<Scope>(orgPipeline ? "team" : "my")
  const permissions = usePermissions()
  const canOpenApprovals = APPROVALS_NAV_PERMISSIONS.some((permission) => permissions.has(permission))
  const pipeline = scope === "team" && orgPipeline ? orgPipeline : myPipeline

  return (
    <div className="flex flex-col gap-3">
      {orgPipeline && (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant={scope === "my" ? "default" : "outline"}
            onClick={() => setScope("my")}
          >
            My work
          </Button>
          <Button
            size="sm"
            variant={scope === "team" ? "default" : "outline"}
            onClick={() => setScope("team")}
          >
            Team
          </Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <PipelineCards scope={scope} p={pipeline} />
        <KpiCard
          label={canApproveAll ? "Pending approvals" : "Approvals assigned to me"}
          icon={ClipboardCheck}
          href={canOpenApprovals ? "/approvals" : undefined}
          chip={approvalsCount > 0 ? "amber" : "muted"}
          attention={approvalsCount > 0 ? "amber" : undefined}
          value={approvalsFailed ? "—" : approvalsCount}
          hint={
            approvalsFailed
              ? "Could not load approvals"
              : canApproveAll
                ? "Requests you can action"
                : "Requests routed to you"
          }
        />
        <KpiCard
          label="Follow-ups Due"
          icon={CalendarClock}
          chip={hasOverdue ? "red" : followUpsCount > 0 ? "amber" : "muted"}
          attention={
            hasOverdue ? "red" : followUpsCount > 0 ? "amber" : undefined
          }
          value={followUpsCount}
          hint={`Next ${followUpDueDays} days assigned to you`}
        />
      </div>
    </div>
  )
}
