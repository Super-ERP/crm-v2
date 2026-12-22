import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("workspace access & sidebar Platform Admin surface", () => {
  it("renders local Workspace Access summary without duplicate SiteHeader or vendor-entitlement copy", () => {
    const page = readFileSync(
      resolve(process.cwd(), "app/(app)/settings/subscription/page.tsx"),
      "utf8"
    )
    expect(page).toContain(">Workspace Access</h1>")
    expect(page).not.toContain("<SiteHeader")
    expect(page).toContain('if (ctx.isSuperadmin) redirect("/admin")')
    expect(page).not.toContain("Quandatics operator")
    expect(page).not.toContain("vendor-issued")
  })

  it("links Platform Master directly to /admin from the shared nav registry without removed modals", () => {
    const registry = readFileSync(
      resolve(process.cwd(), "lib/nav-registry.ts"),
      "utf8"
    )
    expect(registry).toContain('title: "Platform Admin", url: "/admin"')
    expect(registry).toContain("superadminOnly: true")
    const sidebar = readFileSync(
      resolve(process.cwd(), "components/app-sidebar.tsx"),
      "utf8"
    )
    expect(sidebar).toContain("getVisibleNavSections")
    expect(sidebar).not.toContain("OperatorAlertsDialog")
    expect(sidebar).not.toContain("ManageOrganizationsDialog")
  })
})
