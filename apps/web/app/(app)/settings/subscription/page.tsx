import { redirect } from "next/navigation"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { PageBody } from "@/components/page-header"
import { SiteHeader } from "@/components/site-header"
import { StatusCallout } from "@/components/status-callout"
import { getDeploymentAccess } from "@/lib/deployment-control"
import { getDeploymentSeatUsage } from "@/lib/deployment-seats"
import { MODULE_IDS, MODULES } from "@/lib/module-registry"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { getServerContext, MaintenanceModeError } from "@/lib/server-context"

export const dynamic = "force-dynamic"

export default async function SubscriptionSettingsPage() {
  let ctx: Awaited<ReturnType<typeof getServerContext>>
  try {
    ctx = await getServerContext()
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      redirect("/maintenance")
    }
    throw error
  }
  if (!ctx) redirect("/sign-in")
  if (ctx.isSuperadmin) redirect("/admin")

  const [access, seatUsage, modules] = await Promise.all([
    getDeploymentAccess(),
    getDeploymentSeatUsage(),
    getEntitledModuleMap(),
  ])

  const modeLabel =
    access.mode === "active"
      ? "Active"
      : access.mode === "read_only"
        ? "Read-only"
        : "Maintenance"

  const occupiedTotal = seatUsage.occupiedUsers + seatUsage.reservedInvitations

  return (
    <>
      <SiteHeader title="Workspace Access" />
      <PageBody>
        <div className="space-y-6">
          <p className="text-sm text-muted-foreground">
            Read-only summary of service mode, user seat allocation, and enabled modules for this instance. Contact your platform administrator to request changes.
          </p>

          {access.mode !== "active" ? (
            <StatusCallout tone={access.mode === "maintenance" ? "warning" : "danger"}>
              <span className="font-medium">{modeLabel} mode</span>
              {` · ${access.reason}`}
            </StatusCallout>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Service &amp; Seats</CardTitle>
                <CardDescription>
                  Current operational state and deployment-wide user capacity.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Service mode</span>
                  <Badge variant={access.mode === "active" ? "default" : "secondary"}>
                    {modeLabel}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Seat limit</span>
                  <span className="font-medium">
                    {seatUsage.seatLimit === null ? "Unlimited" : seatUsage.seatLimit}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Occupied seats</span>
                  <span className="font-medium">
                    {occupiedTotal} ({seatUsage.occupiedUsers} active, {seatUsage.reservedInvitations} pending)
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Enabled Modules</CardTitle>
                <CardDescription>
                  Optional CRM capabilities active on this deployment.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {MODULE_IDS.map((moduleId) => {
                  const meta = MODULES[moduleId]
                  const enabled = Boolean(modules[moduleId])
                  return (
                    <div key={moduleId} className="flex items-center justify-between gap-3">
                      <span className="font-medium">{meta.label}</span>
                      <Badge variant={enabled ? "default" : "outline"}>
                        {enabled ? "Enabled" : "Off"}
                      </Badge>
                    </div>
                  )
                })}
              </CardContent>
            </Card>
          </div>
        </div>
      </PageBody>
    </>
  )
}
