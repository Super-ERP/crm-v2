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

describe("restored AppSidebar and Settings navigation", () => {
  it("renders colored object tiles, CRM subtitle, and original section order with Documentation under Resources", () => {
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

    const dashboardIdx = html.indexOf("Dashboard")
    const crmSubtitleIdx = html.indexOf(">CRM<")
    const crmSectionIdx = html.indexOf(">CRM<", dashboardIdx)
    const leadsIdx = html.indexOf("Leads")
    const accountsIdx = html.indexOf("Accounts")
    const contactsIdx = html.indexOf("Contacts")
    const salesIdx = html.indexOf(">Sales<")
    const opportunitiesIdx = html.indexOf("Opportunities")
    const funnelIdx = html.indexOf("Funnel")
    const quotationsIdx = html.indexOf("Quotations")
    const productsIdx = html.indexOf("Products")
    const milestonesIdx = html.indexOf("Payment Milestones")
    const projectCodesIdx = html.indexOf("Project Codes")
    const approvalsIdx = html.indexOf("Approvals")
    const adminIdx = html.indexOf(">Admin<")
    const teamIdx = html.indexOf("Team &amp; roles")
    const settingsIdx = html.indexOf("Settings")
    const resourcesIdx = html.indexOf(">Resources<")
    const docsIdx = html.indexOf("https://q-app-docs.vercel.app")

    expect(html).toContain("rounded-[5px] text-white")
    expect(html).toContain("bg-blue-500")
    expect(html).toContain("bg-orange-500")
    expect(html).toContain("truncate text-xs text-muted-foreground")
    expect(crmSubtitleIdx).toBeGreaterThan(-1)
    expect(crmSubtitleIdx).toBeLessThan(dashboardIdx)
    expect(dashboardIdx).toBeLessThan(crmSectionIdx)
    expect(crmSectionIdx).toBeLessThan(leadsIdx)
    expect(leadsIdx).toBeLessThan(accountsIdx)
    expect(accountsIdx).toBeLessThan(contactsIdx)
    expect(contactsIdx).toBeLessThan(salesIdx)
    expect(salesIdx).toBeLessThan(opportunitiesIdx)
    expect(opportunitiesIdx).toBeLessThan(funnelIdx)
    expect(funnelIdx).toBeLessThan(quotationsIdx)
    expect(quotationsIdx).toBeLessThan(productsIdx)
    expect(productsIdx).toBeLessThan(milestonesIdx)
    expect(milestonesIdx).toBeLessThan(projectCodesIdx)
    expect(projectCodesIdx).toBeLessThan(approvalsIdx)
    expect(approvalsIdx).toBeLessThan(adminIdx)
    expect(adminIdx).toBeLessThan(teamIdx)
    expect(settingsIdx).toBeLessThan(resourcesIdx)
    expect(resourcesIdx).toBeLessThan(docsIdx)
    expect(html).not.toContain(">Directory<")
    expect(html).not.toContain(">Operations<")
  })

  it("consolidates SETTINGS_NAV into three groups", () => {
    expect(SETTINGS_NAV.map((group) => group.label)).toEqual([
      "Workspace",
      "Quotations & Tax",
      "Taxonomy",
    ])
  })
})
