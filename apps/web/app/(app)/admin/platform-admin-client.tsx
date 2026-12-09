"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import {
  ActivityIcon,
  BellIcon,
  Building2Icon,
  LockIcon,
  MailIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import type { ServiceMode } from "@/lib/deployment-control"
import type { PlatformAdminSnapshot } from "@/server/services/platform-admin"
import { ServiceAccessPanel } from "./service-access-panel"
import { OrganizationsPanel } from "./organizations-panel"
import { UsersAccessPanel } from "./users-access-panel"
import { SystemEmailPanel } from "./system-email-panel"
import { OperatorAlertsPanel } from "./operator-alerts-panel"

const MODE_PRESENTATION: Record<ServiceMode, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "success" },
  read_only: { label: "Read-only", tone: "warning" },
  maintenance: { label: "Maintenance", tone: "danger" },
}

export function PlatformAdminClient({
  initialSnapshot,
  currentUserId,
  currentUserEmail,
}: {
  initialSnapshot: PlatformAdminSnapshot
  currentUserId: string
  currentUserEmail: string
}) {
  const router = useRouter()
  const [isPending, startTransition] = React.useTransition()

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

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">
            Platform Administration
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Server-local control for workspace access, seats, feature modules,
            organizations, users, email health, and operator alerts.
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
              <div className="mt-1 flex items-center gap-2">
                <StatusBadge
                  status={initialSnapshot.settings.serviceMode}
                  tone={modeBadge.tone}
                  label={modeBadge.label}
                />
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
              <p className="text-xs text-muted-foreground">Release Ceiling</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={
                    initialSnapshot.allowUnreleasedModules ? "secondary" : "outline"
                  }
                >
                  {initialSnapshot.deploymentEnv}
                </Badge>
                <span className="text-xs font-medium">
                  {initialSnapshot.allowUnreleasedModules
                    ? "All modules unlockable"
                    : "Unreleased locked"}
                </span>
              </div>
            </div>
            <LockIcon className="size-5 shrink-0 text-muted-foreground" />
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

      <Tabs defaultValue="service" className="gap-4">
        <TabsList>
          <TabsTrigger value="service">
            <ShieldCheckIcon className="size-4" />
            Service &amp; Access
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
          <TabsTrigger value="alerts">
            <ActivityIcon className="size-4" />
            Alerts
            {initialSnapshot.unresolvedAlertCount > 0 ? (
              <Badge variant="destructive" className="ml-1 h-4 px-1.5 text-[10px]">
                {initialSnapshot.unresolvedAlertCount}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="service">
          <ServiceAccessPanel
            key={initialSnapshot.settings.revision}
            settings={initialSnapshot.settings}
            seatUsage={initialSnapshot.seatUsage}
            allowUnreleasedModules={initialSnapshot.allowUnreleasedModules}
            activeNonAdminSessionCount={initialSnapshot.activeNonAdminSessionCount}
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
            currentUserId={currentUserId}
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

        <TabsContent value="alerts">
          <OperatorAlertsPanel
            key={initialSnapshot.alerts
              .map((a) => `${a.id}:${a.resolvedAt ?? ""}`)
              .join("|")}
            initialAlerts={initialSnapshot.alerts}
            currentUserEmail={currentUserEmail}
            onChanged={refreshAll}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
