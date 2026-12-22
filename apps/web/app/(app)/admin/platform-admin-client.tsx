"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import {
  ActivityIcon,
  BellIcon,
  BoxIcon,
  Building2Icon,
  DatabaseIcon,
  FolderOpenIcon,
  HardDriveIcon,
  HistoryIcon,
  MailIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import type { ServiceMode } from "@/lib/deployment-control"
import type { PlatformAdminSnapshot } from "@/server/services/platform-admin"
import { AuditLogPanel } from "./audit-log-panel"
import { BackupsPanel } from "./backups-panel"
import { ContainersPanel } from "./containers-panel"
import { DatabasePanel } from "./database-panel"
import { LiveLogsPanel } from "./live-logs-panel"
import { OperatorAlertsPanel } from "./operator-alerts-panel"
import { OrganizationsPanel } from "./organizations-panel"
import { ServiceAccessPanel } from "./service-access-panel"
import { StoragePanel } from "./storage-panel"
import { SystemEmailPanel } from "./system-email-panel"
import { UsersAccessPanel } from "./users-access-panel"

const MODE_PRESENTATION: Record<ServiceMode, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "success" },
  read_only: { label: "Read-only", tone: "warning" },
  maintenance: { label: "Maintenance", tone: "danger" },
}

const VALID_TABS = new Set([
  "service",
  "alerts",
  "containers",
  "logs",
  "database",
  "backups",
  "storage",
  "organizations",
  "users",
  "system",
  "audit",
])

export function PlatformAdminClient({
  initialSnapshot,
  currentUserId,
  currentUserEmail,
  initialTab,
}: {
  initialSnapshot: PlatformAdminSnapshot
  currentUserId: string
  currentUserEmail: string
  initialTab?: string
}) {
  const router = useRouter()
  const [isPending, startTransition] = React.useTransition()
  const [activeTab, setActiveTab] = React.useState<string>(() =>
    initialTab && VALID_TABS.has(initialTab) ? initialTab : "service"
  )

  function handleTabChange(nextTab: string) {
    if (!VALID_TABS.has(nextTab)) return
    setActiveTab(nextTab)
    const url = new URL(window.location.href)
    if (nextTab === "service") {
      url.searchParams.delete("tab")
    } else {
      url.searchParams.set("tab", nextTab)
    }
    window.history.replaceState(null, "", url.toString())
  }

  function refreshAll() {
    startTransition(() => {
      router.refresh()
    })
  }

  const modeBadge = MODE_PRESENTATION[initialSnapshot.settings.serviceMode]
  const totalOccupiedSeats =
    initialSnapshot.seatUsage.occupiedUsers +
    initialSnapshot.seatUsage.reservedInvitations
  const seatSummary =
    initialSnapshot.settings.seatLimit === null
      ? `${totalOccupiedSeats} used · Unlimited`
      : `${totalOccupiedSeats} / ${initialSnapshot.settings.seatLimit} seats`

  const backupSummaryLabel = !initialSnapshot.backups.mounted
    ? "Volume unmounted"
    : initialSnapshot.backups.health === "healthy"
      ? `${initialSnapshot.backups.archives.length} archive(s) · Healthy`
      : initialSnapshot.backups.health === "error"
        ? "Backup failed"
        : initialSnapshot.backups.health === "stale"
          ? "Backup stale"
          : "Pending first run"

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">
            Platform Administration
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Server control center for access modes, operator alerts, live logs,
            PostgreSQL inspection, backups, tenants, users, email health, and audit logs.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={refreshAll}
          disabled={isPending}
        >
          <RefreshCwIcon className={`size-4 ${isPending ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Top Summary Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-center justify-between gap-3 pt-4">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Service Mode</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={initialSnapshot.settings.serviceMode}
                  tone={modeBadge.tone}
                  label={modeBadge.label}
                />
                <Badge
                  variant={
                    initialSnapshot.allowUnreleasedModules ? "secondary" : "outline"
                  }
                >
                  {initialSnapshot.deploymentEnv}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  rev {initialSnapshot.settings.revision}
                </span>
              </div>
            </div>
            <ShieldCheckIcon className="size-5 shrink-0 text-muted-foreground" />
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 pt-4">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Runtime &amp; Backups</p>
              <p className="mt-1 text-sm font-semibold">
                {initialSnapshot.system.dbHealthy
                  ? `DB ${initialSnapshot.system.dbLatencyMs ?? 0}ms`
                  : "DB down"}{" "}
                ·{" "}
                {initialSnapshot.system.gotenbergHealthy === true
                  ? "PDF OK"
                  : initialSnapshot.system.gotenbergHealthy === false
                    ? "PDF down"
                    : "PDF —"}
              </p>
              <p className="text-xs text-muted-foreground">{backupSummaryLabel}</p>
            </div>
            <ServerIcon className="size-5 shrink-0 text-muted-foreground" />
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 pt-4">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Seat Occupancy</p>
              <p className="mt-1 text-sm font-semibold">{seatSummary}</p>
              <p className="text-xs text-muted-foreground">
                {initialSnapshot.seatUsage.occupiedUsers} active ·{" "}
                {initialSnapshot.seatUsage.reservedInvitations} invited
              </p>
            </div>
            <UsersIcon className="size-5 shrink-0 text-muted-foreground" />
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 pt-4">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Alerts &amp; Mail</p>
              <p className="mt-1 text-sm font-semibold">
                {initialSnapshot.unresolvedAlertCount} unresolved alert
                {initialSnapshot.unresolvedAlertCount === 1 ? "" : "s"}
              </p>
              <p className="text-xs text-muted-foreground">
                {initialSnapshot.outboxCounts.failed} failed email
                {initialSnapshot.outboxCounts.failed === 1 ? "" : "s"}
              </p>
            </div>
            <BellIcon className="size-5 shrink-0 text-muted-foreground" />
          </CardContent>
        </Card>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (typeof value === "string") handleTabChange(value)
        }}
        className="gap-4"
      >
        <TabsList variant="line">
          <TabsTrigger value="service">
            <ShieldCheckIcon className="size-4" />
            Service &amp; Ops
          </TabsTrigger>
          <TabsTrigger value="alerts">
            <ActivityIcon className="size-4" />
            Alerts
            {initialSnapshot.unresolvedAlertCount > 0 ? (
              <Badge variant="destructive" className="ml-1 h-4 px-1.5 text-[10px]">
                {initialSnapshot.unresolvedAlertCount}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="containers">
            <BoxIcon className="size-4" />
            Containers
          </TabsTrigger>
          <TabsTrigger value="logs">
            <TerminalIcon className="size-4" />
            Live Logs
          </TabsTrigger>
          <TabsTrigger value="database">
            <DatabaseIcon className="size-4" />
            Database
          </TabsTrigger>
          <TabsTrigger value="backups">
            <HardDriveIcon className="size-4" />
            Backups
            {initialSnapshot.backups.health === "error" ||
            initialSnapshot.backups.health === "stale" ? (
              <Badge variant="destructive" className="ml-1 h-4 px-1.5 text-[10px]">
                !
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="storage">
            <FolderOpenIcon className="size-4" />
            Storage
          </TabsTrigger>
          <TabsTrigger value="organizations">
            <Building2Icon className="size-4" />
            Organizations ({initialSnapshot.organizations.length})
          </TabsTrigger>
          <TabsTrigger value="users">
            <UsersIcon className="size-4" />
            Users &amp; Keys ({initialSnapshot.users.length})
          </TabsTrigger>
          <TabsTrigger value="system">
            <MailIcon className="size-4" />
            Email &amp; System
          </TabsTrigger>
          <TabsTrigger value="audit">
            <HistoryIcon className="size-4" />
            Audit Log
          </TabsTrigger>
        </TabsList>

        <TabsContent value="service">
          <ServiceAccessPanel
            key={initialSnapshot.settings.revision}
            settings={initialSnapshot.settings}
            seatUsage={initialSnapshot.seatUsage}
            system={initialSnapshot.system}
            allowUnreleasedModules={initialSnapshot.allowUnreleasedModules}
            activeNonAdminSessionCount={initialSnapshot.activeNonAdminSessionCount}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="alerts">
          <OperatorAlertsPanel
            initialResult={{
              rows: initialSnapshot.alerts,
              totalCount: initialSnapshot.totalAlertCount,
              unresolvedCount: initialSnapshot.unresolvedAlertCount,
              sources: initialSnapshot.alertSources,
            }}
            currentUserEmail={currentUserEmail}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="containers">
          <ContainersPanel
            active={activeTab === "containers"}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="logs">
          <LiveLogsPanel active={activeTab === "logs"} />
        </TabsContent>

        <TabsContent value="database">
          <DatabasePanel active={activeTab === "database"} />
        </TabsContent>

        <TabsContent value="backups">
          <BackupsPanel
            initialSnapshot={initialSnapshot.backups}
            serviceMode={initialSnapshot.settings.serviceMode}
            deploymentSettings={{
              revision: initialSnapshot.settings.revision,
              moduleIds: initialSnapshot.settings.moduleIds,
              seatLimit: initialSnapshot.settings.seatLimit,
              maintenanceMessage: initialSnapshot.settings.maintenanceMessage,
            }}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="storage">
          <StoragePanel
            active={activeTab === "storage"}
            organizations={initialSnapshot.organizations}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="organizations">
          <OrganizationsPanel
            organizations={initialSnapshot.organizations}
            demoTenantId={initialSnapshot.demoTenantId}
            serviceMode={initialSnapshot.settings.serviceMode}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="users">
          <UsersAccessPanel
            users={initialSnapshot.users}
            pendingInvites={initialSnapshot.pendingInvites}
            apiKeys={initialSnapshot.apiKeys}
            organizations={initialSnapshot.organizations}
            orgRoles={initialSnapshot.orgRoles}
            currentUserId={currentUserId}
            rateLimitCount={initialSnapshot.system.rateLimitCount}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="system">
          <SystemEmailPanel
            emailStatus={initialSnapshot.emailStatus}
            outboxCounts={initialSnapshot.outboxCounts}
            outboxItems={initialSnapshot.outboxItems}
            system={initialSnapshot.system}
            onChanged={refreshAll}
          />
        </TabsContent>

        <TabsContent value="audit">
          <AuditLogPanel
            active={activeTab === "audit"}
            organizations={initialSnapshot.organizations}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
