import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { createModuleMap, MODULE_IDS } from "@/lib/module-registry"
import { getVisibleNavSections } from "@/lib/nav-registry"
import { ALL_PERMISSION_KEYS, PERMISSIONS } from "@/lib/permissions"

describe("unified app chrome & nav registry", () => {
  it("renders AppTopBar once in app/(app)/layout.tsx and strips global controls from SiteHeader", () => {
    const layout = readFileSync(resolve(process.cwd(), "app/(app)/layout.tsx"), "utf8")
    expect(layout).toContain("<AppTopBar />")
    expect(layout).not.toContain("mobile-record-navigation")

    const siteHeader = readFileSync(resolve(process.cwd(), "components/site-header.tsx"), "utf8")
    expect(siteHeader).not.toContain("SidebarTrigger")
    expect(siteHeader).not.toContain("HeaderActions")
    expect(siteHeader).not.toContain("NotificationBell")
    expect(siteHeader).not.toContain("ThemeToggle")
  })

  it("exposes /project-codes, /payment-milestones, /audit, /admin and personal Settings fallback while omitting retired routes", () => {
    const allModules = createModuleMap(MODULE_IDS)
    const adminUrls = getVisibleNavSections(new Set(ALL_PERMISSION_KEYS), true, allModules)
      .flatMap((section) => section.items.map((item) => item.resolvedUrl))
    for (const url of ["/project-codes", "/payment-milestones", "/audit", "/admin", "/settings/general"]) {
      expect(adminUrls).toContain(url)
    }
    for (const retired of ["/projects", "/sales-orders", "/billing", "/purchasing", "/intercompany", "/forecast"]) {
      expect(adminUrls).not.toContain(retired)
    }

    const viewerUrls = getVisibleNavSections(new Set([PERMISSIONS.LEAD_VIEW]), false, allModules)
      .flatMap((section) => section.items.map((item) => item.resolvedUrl))
    expect(viewerUrls).toContain("/settings/security")
    expect(viewerUrls).not.toContain("/settings/general")
    expect(viewerUrls).not.toContain("/admin")
  })

  it("removes duplicate chrome from /settings/subscription, /approvals, and /notifications", () => {
    expect(readFileSync(resolve(process.cwd(), "app/(app)/settings/subscription/page.tsx"), "utf8")).not.toContain("<SiteHeader")
    const approvalsPage = readFileSync(resolve(process.cwd(), "app/(app)/approvals/page.tsx"), "utf8")
    expect(approvalsPage.match(/<SiteHeader\b/g)).toHaveLength(1)
    expect(approvalsPage.indexOf("<SiteHeader")).toBeLessThan(approvalsPage.indexOf("<Forbidden"))
    expect(readFileSync(resolve(process.cwd(), "app/(app)/notifications/page.tsx"), "utf8")).not.toContain("<SiteHeader")
  })
})
