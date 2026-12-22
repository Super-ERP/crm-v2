import { beforeEach, describe, expect, it, vi } from "vitest"

import type { ModuleId } from "@/lib/module-registry"

const mocks = vi.hoisted(() => ({
  requireRoute: vi.fn(),
  requireContext: vi.fn(),
  auditList: vi.fn(),
  getSettings: vi.fn(),
  listTaxSettings: vi.fn(),
  documentsClient: vi.fn(),
}))

vi.mock("@/lib/module-guard", () => ({
  requireEntitledRoute: mocks.requireRoute,
}))
vi.mock("@/lib/server-context", () => ({
  requireContext: mocks.requireContext,
}))
vi.mock("@/lib/lookups", () => ({ listAccountOptions: vi.fn() }))

vi.mock("@/app/(app)/audit/actions", () => ({ listAudit: mocks.auditList }))
vi.mock("@/app/(app)/settings/actions", () => ({
  getSettings: mocks.getSettings,
}))
vi.mock("@/app/(app)/settings/billing/tax/actions", () => ({
  listTaxSettings: mocks.listTaxSettings,
}))

vi.mock("@/components/site-header", () => ({ SiteHeader: vi.fn() }))
vi.mock("@/components/page-header", () => ({ PageBody: vi.fn() }))
vi.mock("@/components/ui/button", () => ({ Button: vi.fn() }))
vi.mock("@/components/ui/card", () => ({
  Card: vi.fn(),
  CardDescription: vi.fn(),
  CardHeader: vi.fn(),
  CardTitle: vi.fn(),
}))
vi.mock("@/app/(app)/audit/audit-table", () => ({ AuditTable: vi.fn() }))
vi.mock("@/app/(app)/settings/billing/numbering/numbering-client", () => ({ NumberingClient: vi.fn() }))
vi.mock("@/app/(app)/settings/billing/tax/tax-client", () => ({ TaxClient: vi.fn() }))
vi.mock("@/app/(app)/settings/documents/documents-client", () => ({
  DocumentsClient: mocks.documentsClient,
}))

import AuditPage from "@/app/(app)/audit/page"
import NumberingSettingsPage from "@/app/(app)/settings/billing/numbering/page"
import TaxSettingsPage from "@/app/(app)/settings/billing/tax/page"
import DocumentsSettingsPage from "@/app/(app)/settings/documents/page"
import { SETTINGS_NAV } from "@/app/(app)/settings/_nav"

describe("real optional page denial matrix", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireRoute.mockImplementation(async (moduleId: ModuleId) => {
      throw Object.assign(new Error(`denied:${moduleId}`), { moduleId })
    })
  })

  it.each([
    ["audit", () => AuditPage(), mocks.auditList],
  ] as const)("denies the real %s page before loader work", async (moduleId, invoke, loader) => {
    await expect(invoke()).rejects.toMatchObject({ moduleId })
    expect(mocks.requireRoute).toHaveBeenCalledWith(moduleId)
    if (loader) expect(loader).not.toHaveBeenCalled()
    expect(mocks.requireContext).not.toHaveBeenCalled()
  })
})

describe("core quotation configuration pages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireRoute.mockImplementation(async (moduleId: ModuleId) => {
      throw Object.assign(new Error(`denied:${moduleId}`), { moduleId })
    })
    mocks.getSettings.mockResolvedValue({})
    mocks.listTaxSettings.mockResolvedValue([])
  })

  it("keeps quotation numbering reachable without finance", async () => {
    await expect(NumberingSettingsPage()).resolves.toBeDefined()
    expect(mocks.getSettings).toHaveBeenCalledOnce()
    expect(mocks.requireRoute).not.toHaveBeenCalled()
  })

  it("keeps quotation tax configuration reachable without finance", async () => {
    await expect(TaxSettingsPage()).resolves.toBeDefined()
    expect(mocks.listTaxSettings).toHaveBeenCalledOnce()
    expect(mocks.requireRoute).not.toHaveBeenCalled()
  })

  it("keeps quotation defaults reachable from CRM settings without finance", async () => {
    await expect(DocumentsSettingsPage()).resolves.toBeDefined()
    expect(mocks.getSettings).toHaveBeenCalledOnce()
    expect(mocks.requireRoute).not.toHaveBeenCalled()
  })

  it("links the quotation-defaults route once from the settings navigation", () => {
    const documents = SETTINGS_NAV.flatMap((group) =>
      group.items.filter((item) => item.href === "/settings/documents")
    )
    expect(documents).toEqual([
      {
        label: "Documents",
        href: "/settings/documents",
        permission: "tenant.settings",
      },
    ])
  })
})
