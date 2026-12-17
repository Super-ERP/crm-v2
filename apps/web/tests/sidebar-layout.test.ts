import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/funnel",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock("@/lib/auth-client", () => ({
  authClient: { organization: { setActive: vi.fn() }, signOut: vi.fn() },
}))
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}))

import { AppSidebar } from "@/components/app-sidebar"
import { SidebarProvider } from "@/components/ui/sidebar"
import { SETTINGS_NAV } from "@/app/(app)/settings/_nav"
import { PERMISSIONS } from "@/lib/permissions"

describe("decluttered AppSidebar and Settings navigation", () => {
  it("groups Sales and Directory cleanly, elevates Approvals, uses monochrome icons, and moves Documentation to footer", () => {
    const html = renderToStaticMarkup(
      createElement(
        SidebarProvider,
        null,
        createElement(AppSidebar, {
          user: { name: "Alex", email: "alex@example.com" },
          activeTenant: { id: "org-1", name: "Quandatics" },
          tenants: [{ id: "org-1", name: "Quandatics" }],
          permissions: Object.values(PERMISSIONS),
          isSuperadmin: false,
          modules: { documentation: true },
        })
      )
    )

    expect(html.indexOf("Dashboard")).toBeLessThan(html.indexOf("Approvals"))
    expect(html.indexOf("Approvals")).toBeLessThan(html.indexOf("Sales"))
    expect(html.indexOf("Sales")).toBeLessThan(html.indexOf("Directory"))
    expect(html).not.toContain(">Resources<")
    expect(html).not.toContain("bg-orange-500")
    expect(html).toContain("https://q-app-docs.vercel.app")
    expect(html.indexOf("Admin")).toBeLessThan(html.indexOf("Documentation"))
  })

  it("consolidates SETTINGS_NAV into three groups", () => {
    expect(SETTINGS_NAV.map((group) => group.label)).toEqual([
      "Workspace",
      "Billing & Tax",
      "Taxonomy",
    ])
  })
})
