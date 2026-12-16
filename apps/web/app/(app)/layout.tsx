import { SidebarTrigger } from "@/components/ui/sidebar"
import { BusinessTimezoneProvider } from "@/components/table-controls/business-timezone"
import type { CSSProperties } from "react"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { eq } from "drizzle-orm"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { AppSidebar } from "@/components/app-sidebar"
import { StatusCallout } from "@/components/status-callout"
import { CreateFirstEntity } from "@/components/create-entity-dialog"
import { HeaderActionsProvider } from "@/components/command-palette"
import Link from "next/link"
import { getServerContext, MaintenanceModeError } from "@/lib/server-context"
import { ensureBootstrap } from "@/lib/bootstrap"
import { db } from "@/db"
import { member, organization } from "@/db/schema"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { getDeploymentAccess } from "@/lib/deployment-control"
import { REQUEST_PATH_HEADER, signInPath } from "@/lib/safe-callback-url"
import { LicenseReadOnlyError } from "@/lib/write-access"

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode
}) {
  let ctx: Awaited<ReturnType<typeof getServerContext>>
  try {
    ctx = await getServerContext()
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      redirect("/maintenance")
    }
    throw error
  }
  if (!ctx) redirect(signInPath((await headers()).get(REQUEST_PATH_HEADER)))

  async function loadTenants(userId: string, isPlatformSuperadmin: boolean) {
    if (isPlatformSuperadmin) {
      return db
        .select({ id: organization.id, name: organization.name })
        .from(organization)
        .where(eq(organization.status, "active"))
    }
    return db
      .select({ id: organization.id, name: organization.name })
      .from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(eq(member.userId, userId))
  }

  let tenants = await loadTenants(ctx.userId, ctx.isSuperadmin)
  if (tenants.length === 0) {
    try {
      const provisioned = await ensureBootstrap(ctx.userId, ctx.userEmail)
      if (provisioned) tenants = await loadTenants(ctx.userId, ctx.isSuperadmin)
    } catch (error) {
      if (!(error instanceof LicenseReadOnlyError)) throw error
    }
  }

  if (tenants.length === 0) {
    if (ctx.isSuperadmin) {
      return (
        <div className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
          <div>
            <h1 className="text-lg font-semibold">Create your first customer organization</h1>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              Set organization details and initial user roles. Access limits and
              modules are managed in Platform Admin.
            </p>
          </div>
          <CreateFirstEntity />
        </div>
      )
    }
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-2 p-6 text-center">
        <h1 className="text-lg font-semibold">No organization access yet</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          Your account isn&apos;t a member of any organization. Ask an
          administrator to invite you, then sign in again.
        </p>
      </div>
    )
  }

  const activeTenant =
    tenants.find((t) => t.id === ctx.tenantId) ?? tenants[0] ?? null

  const [modules, deploymentAccess] = await Promise.all([
    getEntitledModuleMap(),
    getDeploymentAccess(),
  ])
  const showServiceBanner = deploymentAccess.mode !== "active"

  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "calc(var(--spacing) * 64)",
          "--header-height": "calc(var(--spacing) * 12)",
        } as CSSProperties
      }
    >
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-background px-4 py-2 text-sm font-medium shadow ring-2 ring-ring focus:not-sr-only focus:absolute focus:top-4 focus:left-4"
      >
        Skip to content
      </a>
      <AppSidebar
        user={{ name: ctx.userName, email: ctx.userEmail }}
        activeTenant={activeTenant}
        tenants={tenants}
        permissions={[...ctx.permissions]}
        isSuperadmin={ctx.isSuperadmin}
        modules={modules}
      />
      <SidebarInset id="main-content">
        {process.env.DEMO_MODE === "true" ? (
          <StatusCallout tone="info" className="rounded-none border-x-0 border-t-0 px-4 py-2 text-center text-xs font-medium">
            Interactive demo · All companies, people and transactions are fictional.
          </StatusCallout>
        ) : null}
        {showServiceBanner ? (
          <StatusCallout
            tone={deploymentAccess.mode === "maintenance" ? "warning" : "danger"}
            className="rounded-none border-x-0 border-t-0 px-4 py-2 text-sm"
          >
            <span className="font-medium">
              {deploymentAccess.mode === "maintenance"
                ? "Maintenance mode active (Platform Admin bypass)"
                : "Read-only mode"}
            </span>
            {` · ${deploymentAccess.reason}`}
            {deploymentAccess.mode === "maintenance" && ctx.isSuperadmin ? (
              <>
                {" · "}
                <Link href="/admin" className="underline underline-offset-4">
                  Open Platform Admin
                </Link>
              </>
            ) : null}
          </StatusCallout>
        ) : null}
        <HeaderActionsProvider permissions={[...ctx.permissions]} modules={modules}>
          <div className="min-w-0 [&:has([data-site-header])>.mobile-record-navigation]:hidden"><div className="mobile-record-navigation flex items-center gap-2 border-b px-4 py-2 md:hidden"><SidebarTrigger /><span className="text-sm font-medium">Workspace navigation</span></div><BusinessTimezoneProvider identity={`${ctx.tenantId}:${ctx.memberId}`} timezone={process.env.TZ || "UTC"}>{children}</BusinessTimezoneProvider></div>
        </HeaderActionsProvider>
      </SidebarInset>
    </SidebarProvider>
  )
}
