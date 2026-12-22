"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import {
  ChevronsUpDownIcon,
  LogOutIcon,
  CheckIcon,
  BuildingIcon,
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
import type { ModuleId } from "@/lib/module-registry"
import { getVisibleNavSections } from "@/lib/nav-registry"
import { cn } from "@/lib/utils"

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

  const sections = getVisibleNavSections(perms, isSuperadmin, modules)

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
                  <span className="truncate text-xs text-muted-foreground">
                    CRM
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
          <SidebarGroup key={section.label ?? `s-${idx}`}>
            {section.label ? (
              <SidebarGroupLabel>{section.label}</SidebarGroupLabel>
            ) : null}
            <SidebarGroupContent>
              <SidebarMenu>
                {section.items.map((item) => {
                  const active = !item.external &&
                    (pathname === item.url || pathname.startsWith(item.url + "/"))
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        isActive={active}
                        tooltip={item.title}
                        render={
                          item.external ? (
                            <a href={item.url} target="_blank" rel="noopener noreferrer" />
                          ) : (
                            <Link
                              href={item.url}
                              aria-current={active ? "page" : undefined}
                            />
                          )
                        }
                      >
                        <span
                          className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-[5px] text-white",
                            item.tile
                          )}
                        >
                          <item.icon className="size-3.5" />
                        </span>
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
