import Link from "next/link"
import { redirect } from "next/navigation"
import {
  ClipboardCheck,
  CalendarClock,
  ArrowRight,
  Inbox,
  UserPlus,
  Building2,
  HourglassIcon,
  ReceiptTextIcon,
} from "lucide-react"

import { getServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { SiteHeader } from "@/components/site-header"
import { PageBody } from "@/components/page-header"
import { EmptyState } from "@/components/empty-state"
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatDate } from "@/lib/format"
import { followUpHref, followUpLabel } from "@/lib/follow-up-href"
import { getDashboardData } from "./actions"
import { GettingStarted, type ChecklistItem } from "./getting-started"
import { KpiSection } from "./kpi-section"
import { DashboardCharts, SalesActivityChart } from "./dashboard-charts"
import { DashboardCurrencyPicker, DashboardCurrencyProvider } from "./dashboard-currency"

function RowLink({
  href,
  children,
}: {
  href: string
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      className="group/row -mx-2 flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-muted"
    >
      {children}
      <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100" />
    </Link>
  )
}

/** Section heading for the two dashboard work areas. */
function ColumnHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-muted/40 px-4 py-2.5 text-center">
      <h2 className="font-heading text-base font-semibold tracking-tight">
        {children}
      </h2>
    </div>
  )
}

function FirstRunHero({ name }: { name: string }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle className="font-heading text-xl">
          Welcome, {name}
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Your workspace is ready. Add your first records to bring it to life —
          your funnel and SST tax are already set up.
        </p>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-3">
        <Button nativeButton={false} render={<Link href="/leads?new=1" />}>
          <UserPlus />
          Add your first lead
        </Button>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href="/accounts?new=1" />}
        >
          <Building2 />
          Add an account or contact
        </Button>
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href="/team" />}
        >
          <UserPlus />
          Invite your team
        </Button>
      </CardContent>
    </Card>
  )
}

export default async function DashboardPage() {
  // Child pages can render concurrently with the app layout. Guard here too so
  // a stale session or an account without tenant access never becomes a 500
  // from getDashboardData/requireContext.
  const ctx = await getServerContext()
  if (!ctx || !ctx.tenantId) redirect("/sign-in?callbackURL=/dashboard")
  const data = await getDashboardData()
  const now = new Date()

  const nowMs = now.getTime()

  const approvalsCount = data.pendingApprovalsCount
  const followUpsCount = data.followUpsDueCount
  const hasOverdue = data.followUpsDue.some((f) => new Date(f.dueAt).getTime() < nowMs)
  const approvalsTitle = data.canApproveAll
    ? "Pending approvals"
    : "Approvals assigned to me"

  const canManageSettings = ctx.isSuperadmin || ctx.can(PERMISSIONS.TENANT_SETTINGS)
  const canManageUsers = ctx.isSuperadmin || ctx.can(PERMISSIONS.TENANT_MANAGE_USERS)

  const checklist: ChecklistItem[] = [
    {
      key: "lead",
      label: "Add your first lead",
      description: "Capture inbound interest to start your funnel.",
      href: "/leads?new=1",
      done: data.gettingStarted.hasLead,
    },
    {
      key: "account",
      label: "Add an account or contact",
      description: "Record the company and people you sell to.",
      href: "/accounts?new=1",
      done: data.gettingStarted.hasAccountOrContact,
    },
    ...(canManageSettings
      ? [
          {
            key: "stages",
            label: "Review your funnel stages",
            description: "Default stages are ready — tune them in Settings.",
            href: "/settings/taxonomy/funnel-stages",
            done: data.gettingStarted.hasStages,
          },
          {
            key: "tax",
            label: "Set your currency & SST tax",
            description: "MYR and SST 6% are pre-configured.",
            href: "/settings/billing/tax",
            done: data.gettingStarted.hasCurrencyTax,
          },
        ]
      : []),
    ...(canManageUsers
      ? [
          {
            key: "team",
            label: "Invite a teammate",
            description: "Bring your team into the workspace.",
            href: "/team",
            done: data.gettingStarted.hasTeammate,
          },
        ]
      : []),
  ]

  // Follow-ups Due card — the "Salesperson's Activity / Today's Tasks" analogue.
  const followUpsCard = (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="size-4" />
          Follow-ups Due
        </CardTitle>
      </CardHeader>
      <CardContent>
        {followUpsCount === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title="You are all caught up"
            description={`Follow-ups due in the next ${data.followUpDueDays} days will show up here.`}
          />
        ) : (
          <div className="flex flex-col divide-y">
            {data.followUpsDue.map((f) => {
              const overdue = new Date(f.dueAt).getTime() < nowMs
              return (
                <RowLink key={f.id} href={followUpHref(f)}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{f.subject}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {followUpLabel(f.entityType)}
                    </p>
                  </div>
                  <Badge
                    variant={overdue ? "destructive" : "secondary"}
                    className="shrink-0"
                  >
                    {overdue ? "Overdue " : ""}
                    {formatDate(f.dueAt)}
                  </Badge>
                </RowLink>
              )
            })}
            {followUpsCount > data.followUpsDue.length && (
              <p className="pt-3 text-xs text-muted-foreground">
                Showing the next {data.followUpsDue.length} of {followUpsCount} follow-ups.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )

  const approvalsCard = (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <ClipboardCheck className="size-4" />
          {approvalsTitle}
        </CardTitle>
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={<Link href="/approvals" />}
        >
          View all
        </Button>
      </CardHeader>
      <CardContent>
        {data.approvalsFailed ? (
          <EmptyState
            icon={ClipboardCheck}
            title="Could not load approvals"
            description="Refresh the page, or open Approvals to check your requests."
          />
        ) : approvalsCount === 0 ? (
          <EmptyState
            icon={Inbox}
            title="No approvals waiting on you"
            description="Approval requests that need your decision will appear here."
          />
        ) : (
          <div className="flex flex-col divide-y">
            {data.pendingApprovals.map((a) => (
              <RowLink key={`${a.kind}:${a.id}`} href={a.href}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{a.subtitle}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {a.requestedAt ? formatDate(a.requestedAt) : "—"}
                </span>
              </RowLink>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )

  // Overdue invoices — finance add-on (only rendered when there are any).
  const overdueInvoicesCard =
    data.overdueInvoices.length > 0 ? (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ReceiptTextIcon className="size-4" />
            Overdue Invoices
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col divide-y">
            {data.overdueInvoices.map((inv) => {
              const stageDue = data.reminderSchedule.filter(
                (d) =>
                  (now.getTime() - new Date(inv.dueDate).getTime()) /
                    86_400_000 >=
                  d
              ).length
              const reminderPending = stageDue > inv.reminderStage
              return (
                <RowLink key={inv.id} href={`/billing/${inv.id}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {inv.number}
                      {inv.partyName ? ` · ${inv.partyName}` : ""}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      Due {formatDate(inv.dueDate)}
                    </p>
                  </div>
                  <Badge
                    variant={reminderPending ? "destructive" : "secondary"}
                    className="shrink-0"
                  >
                    {reminderPending
                      ? `Reminder ${inv.reminderStage + 1} due`
                      : `${inv.reminderStage} reminder${inv.reminderStage === 1 ? "" : "s"} sent`}
                  </Badge>
                </RowLink>
              )
            })}
          </div>
        </CardContent>
      </Card>
    ) : null

  // Stale funnels — only rendered when the nudge is configured.
  const staleFunnelsCard =
    data.staleDealDays != null ? (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <HourglassIcon className="size-4" />
            Stale Funnels
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.staleDeals.length === 0 ? (
            <EmptyState
              icon={HourglassIcon}
              title="Nothing going cold"
              description={`Your open funnels with no activity for ${data.staleDealDays} days will show here.`}
            />
          ) : (
            <div className="flex flex-col divide-y">
              {data.staleDeals.map((d) => (
                <RowLink key={d.id} href={`/funnel/${d.id}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{d.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      Last touched {formatDate(d.lastTouchAt)}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0">
                    {Math.floor(
                      (now.getTime() - d.lastTouchAt.getTime()) / 86_400_000
                    )}
                    d idle
                  </Badge>
                </RowLink>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    ) : null

  return (
    <>
      <SiteHeader title="Dashboard" />
      <PageBody>
        {data.isFirstRun ? (
          <>
            <FirstRunHero name={ctx.userName} />
            <GettingStarted items={checklist} />
          </>
        ) : (
          <DashboardCurrencyProvider available={data.currencies} defaultCurrency={data.defaultCurrency}>
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 text-sm text-muted-foreground">
                Welcome back, {ctx.userName}.
              </p>
              <DashboardCurrencyPicker />
            </div>

            <GettingStarted items={checklist} />

            {/* KPI row (My/Team toggle on the funnel rollup for view-all roles) */}
            <KpiSection
              myPipeline={data.myOpenPipeline}
              orgPipeline={data.orgOpenPipeline}
              approvalsCount={approvalsCount}
              approvalsFailed={data.approvalsFailed}
              canApproveAll={data.canApproveAll}
              followUpsCount={followUpsCount}
              followUpDueDays={data.followUpDueDays}
              hasOverdue={hasOverdue}
            />

            {/* Personal work on the left; pipeline and approval context on the right. */}
            <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
              <div className="grid gap-4">
                <ColumnHeading>Activity and follow-ups</ColumnHeading>
                {followUpsCard}
                <SalesActivityChart
                  data={data.salesActivityByMonth}
                  canViewTeam={data.canViewTeam}
                  currentMonth={now.getMonth() + 1}
                />
              </div>

              <div className="grid gap-4">
                <ColumnHeading>Pipeline and approvals</ColumnHeading>
                {approvalsCard}
                {overdueInvoicesCard}
                {staleFunnelsCard}
                <DashboardCharts
                  salesByOwnerStage={data.salesByOwnerStage}
                  closedDealsByProduct={data.closedDealsByProduct}
                />
              </div>
            </div>
          </DashboardCurrencyProvider>
        )}
      </PageBody>
    </>
  )
}
