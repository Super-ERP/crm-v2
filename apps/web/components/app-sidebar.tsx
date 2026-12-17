"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import {
  LayoutDashboardIcon,
  TargetIcon,
  Building2Icon,
  UsersIcon,
  HashIcon,
  FilterIcon,
  BriefcaseIcon,
  StampIcon,
  FileTextIcon,
  FolderKanbanIcon,
  PackageIcon,
  ReceiptIcon,
  CreditCardIcon,
  TrendingUpIcon,
  ShoppingCartIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  Settings2Icon,
  ChevronsUpDownIcon,
  LogOutIcon,
  CheckIcon,
  BuildingIcon,
  BookOpenIcon,
  ExternalLinkIcon,
  SlidersHorizontalIcon,
} from "lucide-react"

import { toast } from "sonner"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { authClient } from "@/lib/auth-client"
import { PERMISSIONS } from "@/lib/permissions"
import { APPROVALS_NAV_PERMISSIONS } from "@/lib/approvals-nav"
import type { ModuleId } from "@/lib/module-registry"
import { cn } from "@/lib/utils"

type NavItem = {
  title: string
  url: string
  icon: React.ComponentType<{ className?: string }>
  permission?: string
  anyPermission?: string[]
  superadminOnly?: boolean
  /** Optional runtime module gate, on top of permission. */
  module?: ModuleId
}

type NavSection = { label: string | null; items: NavItem[] }

const NAV_SECTIONS: NavSection[] = [
  {
    label: null,
    items: [
      { title: "Dashboard", url: "/dashboard", icon: LayoutDashboardIcon },
      { title: "Approvals", url: "/approvals", icon: StampIcon, anyPermission: APPROVALS_NAV_PERMISSIONS },
    ],
  },
  {
    label: "Sales",
    items: [
      { title: "Leads", url: "/leads", icon: TargetIcon, permission: PERMISSIONS.LEAD_VIEW },
      { title: "Opportunities", url: "/opportunities", icon: BriefcaseIcon, permission: PERMISSIONS.OPPORTUNITY_VIEW },
      { title: "Funnel", url: "/funnel", icon: FilterIcon, permission: PERMISSIONS.OPPORTUNITY_VIEW },
      { title: "Quotations", url: "/quotations", icon: FileTextIcon, permission: PERMISSIONS.QUOTATION_VIEW },
      { title: "Payment Milestones", url: "/payment-milestones", icon: CreditCardIcon, permission: PERMISSIONS.PAYMENT_MILESTONE_VIEW },
    ],
  },
  {
    label: "Directory",
    items: [
      { title: "Accounts", url: "/accounts", icon: Building2Icon, permission: PERMISSIONS.ACCOUNT_VIEW },
      { title: "Contacts", url: "/persons", icon: UsersIcon, permission: PERMISSIONS.PERSON_VIEW },
      { title: "Products", url: "/products", icon: PackageIcon, permission: PERMISSIONS.PRODUCT_VIEW },
      { title: "Project Codes", url: "/project-codes", icon: HashIcon, permission: PERMISSIONS.OPPORTUNITY_VIEW },
    ],
  },
  {
    label: "Operations",
    items: [
      { title: "Projects", url: "/projects", icon: FolderKanbanIcon, permission: PERMISSIONS.PROJECT_VIEW, module: "projects" },
      { title: "Sales Orders", url: "/sales-orders", icon: ReceiptIcon, permission: PERMISSIONS.SALES_ORDER_VIEW, module: "salesOrders" },
      { title: "Purchasing", url: "/purchasing", icon: ShoppingCartIcon, permission: PERMISSIONS.FINANCE_VIEW, module: "finance" },
    ],
  },
  {
    label: "Insights",
    items: [
      { title: "Forecast", url: "/forecast", icon: TrendingUpIcon, permission: PERMISSIONS.FORECAST_VIEW, module: "forecast" },
      { title: "Audit", url: "/audit", icon: ScrollTextIcon, permission: PERMISSIONS.AUDIT_VIEW, module: "audit" },
    ],
  },
  {
    label: "Admin",
    items: [
      { title: "Team & roles", url: "/team", icon: ShieldCheckIcon, permission: PERMISSIONS.TENANT_MANAGE_USERS },
      { title: "Settings", url: "/settings/general", icon: Settings2Icon, permission: PERMISSIONS.TENANT_SETTINGS },
      { title: "Platform Admin", url: "/admin", icon: SlidersHorizontalIcon, superadminOnly: true },
    ],
  },
]

export type SidebarUser = { name: string; email: string }
export type SidebarTenant = { id: string; name: string }

export function AppSidebar({
  user,
  activeTenant,
  tenants,
  permissions,
  isSuperadmin,
  modules = {},
  ...props
}: {
  user: SidebarUser
  activeTenant: SidebarTenant | null
  tenants: SidebarTenant[]
  permissions: string[]
  isSuperadmin: boolean
  /** Enabled module flags computed by the server layout. */
  modules?: Partial<Record<ModuleId, boolean>>
} & React.ComponentProps<typeof Sidebar>) {
  const pathname = usePathname()
  const router = useRouter()
  const perms = React.useMemo(() => new Set(permissions), [permissions])

  const sections = NAV_SECTIONS.map((s) => ({
    ...s,
    items: s.items.filter(
      (i) =>
        (!i.superadminOnly || isSuperadmin) &&
        (!i.permission || isSuperadmin || perms.has(i.permission)) &&
        (!i.anyPermission || isSuperadmin || i.anyPermission.some(p => perms.has(p))) &&
        (!i.module || modules[i.module])
    ),
  })).filter((s) => s.items.length > 0)

  async function switchTenant(id: string) {
    if (id === activeTenant?.id) return
    try {
      if (isSuperadmin) {
        const response = await fetch("/api/superadmin/active-organization", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId: id }),
        })
        if (!response.ok) throw new Error("Unable to switch organization")
      } else {
        await authClient.organization.setActive({ organizationId: id })
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to switch organization")
      return
    }
    // Land on the dashboard rather than refreshing the current URL: a record
    // deep-link (e.g. /projects/<id>) belongs to the previous tenant and would
    // 404 under the newly-active one. push() re-renders the layout with the new
    // tenant; refresh() re-fetches server data for the destination.
    router.push("/dashboard")
    router.refresh()
  }

  async function handleSignOut() {
    await authClient.signOut()
    router.push("/sign-in")
  }

  const initials = (user.name || user.email).slice(0, 2).toUpperCase()

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton
                    size="lg"
                    className="rounded-[8px] border border-transparent hover:border-sidebar-border data-[state=open]:border-sidebar-border data-[state=open]:bg-sidebar-accent"
                  />
                }
              >
                <div className="flex aspect-square size-8 items-center justify-center rounded-[8px] bg-sidebar-primary text-sidebar-primary-foreground">
                  <BuildingIcon className="size-4" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">
                    {activeTenant?.name ?? "Select organization"}
                  </span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-56" align="start">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-xs text-muted-foreground">
                    Organizations
                  </DropdownMenuLabel>
                  {tenants.map((t) => (
                    <DropdownMenuItem
                      key={t.id}
                      onClick={() => switchTenant(t.id)}
                    >
                      <BuildingIcon className="size-4" />
                      <span className="flex-1 truncate">{t.name}</span>
                      {t.id === activeTenant?.id ? (
                        <CheckIcon className="size-4" />
                      ) : null}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
                {isSuperadmin ? <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => router.push("/admin")}>
                    <SlidersHorizontalIcon className="size-4" />
                    Platform Admin
                  </DropdownMenuItem>
                </> : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        {sections.map((section, idx) => (
          <SidebarGroup key={section.label ?? `s-${idx}`} className="py-1.5">
            {section.label ? (
              <SidebarGroupLabel className="text-[11px] font-medium tracking-wider text-muted-foreground/70 uppercase">
                {section.label}
              </SidebarGroupLabel>
            ) : null}
            <SidebarGroupContent>
              <SidebarMenu>
                {section.items.map((item) => {
                  const active = pathname === item.url || pathname.startsWith(item.url + "/")
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        isActive={active}
                        tooltip={item.title}
                        render={
                          <Link
                            href={item.url}
                            aria-current={active ? "page" : undefined}
                          />
                        }
                      >
                        <item.icon className={cn("size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground")} />
                        <span>{item.title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          {modules.documentation ? (
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Documentation"
                render={
                  <a href="https://q-app-docs.vercel.app" target="_blank" rel="noopener noreferrer" />
                }
              >
                <BookOpenIcon className="size-4 shrink-0 text-muted-foreground" />
                <span>Documentation</span>
                <ExternalLinkIcon className="ml-auto size-3.5 text-muted-foreground/70" />
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton
                    size="lg"
                    className="rounded-[8px] border border-transparent hover:border-sidebar-border data-[state=open]:border-sidebar-border data-[state=open]:bg-sidebar-accent"
                  />
                }
              >
                <Avatar className="size-8 rounded-full border border-sidebar-border">
                  <AvatarFallback className="rounded-full bg-sidebar-accent text-xs font-medium text-sidebar-accent-foreground">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">{user.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {user.email}
                  </span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="min-w-56" align="end">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="truncate">
                    {user.email}
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut}>
                  <LogOutIcon className="size-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}
