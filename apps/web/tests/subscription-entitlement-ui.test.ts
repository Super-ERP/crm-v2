import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("workspace access & sidebar Platform Admin surface", () => {
  it("renders local Workspace Access summary without vendor-entitlement copy", () => {
    const page = readFileSync(
      resolve(process.cwd(), "app/(app)/settings/subscription/page.tsx"),
      "utf8"
    )
    expect(page).toContain('SiteHeader title="Workspace Access"')
    expect(page).toContain('if (ctx.isSuperadmin) redirect("/admin")')
    expect(page).not.toContain("Quandatics operator")
    expect(page).not.toContain("vendor-issued")
  })

  it("links Platform Master directly to /admin from the sidebar without removed modals", () => {
    const sidebar = readFileSync(
      resolve(process.cwd(), "components/app-sidebar.tsx"),
      "utf8"
    )
    expect(sidebar).toContain('title: "Platform Admin", url: "/admin"')
    expect(sidebar).toContain("superadminOnly: true")
    expect(sidebar).not.toContain("OperatorAlertsDialog")
    expect(sidebar).not.toContain("ManageOrganizationsDialog")
  })
})
