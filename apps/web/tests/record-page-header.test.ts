import fs from "node:fs"
import path from "node:path"
import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/components/command-palette", () => ({ usePermissions: () => ({ has: () => true }) }))
vi.mock("@/hooks/use-direct-record", () => ({
  useDirectRecord: ({ initial }: { initial: object }) => ({
    record: initial,
    saving: false,
    pendingCount: 0,
    error: "",
    savePatch: vi.fn().mockResolvedValue(true),
  }),
}))
vi.mock("@/components/record-void-button", () => ({ RecordVoidButton: () => null }))
vi.mock("@/app/(app)/opportunities/actions", () => ({
  updateOpportunityContainer: vi.fn(),
  listOpportunityFunnelPage: vi.fn(),
  listOpportunityQuotationPage: vi.fn(),
}))
vi.mock("@/components/activity/activity-timeline", () => ({ ActivityTimeline: () => null }))
vi.mock("@/components/documents-section", () => ({ DocumentsSection: () => null }))
vi.mock("@/components/opportunity-analysis", () => ({ OpportunityAnalysis: () => null }))
vi.mock("@/components/draft-fields", () => ({ DraftField: () => null, DraftSelect: () => null, DraftCombobox: () => null }))
vi.mock("@/app/(app)/funnel/clone-funnel-dialog", () => ({ CloneFunnelDialog: () => null }))
vi.mock("@/components/data-table", () => ({
  DataTable: ({ toolbar, leading }: { toolbar?: ReactNode; leading?: ReactNode }) =>
    createElement("div", null, leading, toolbar),
  SortableHeader: () => null,
  linkCell: () => null,
  moneyCell: () => null,
  rightHeader: () => null,
}))
vi.mock("@/components/ui/tabs", () => {
  const container = ({ children }: { children: ReactNode }) => createElement("div", null, children)
  return { Tabs: container, TabsContent: container, TabsList: container, TabsTrigger: container }
})

import { RecordPageHeader } from "@/components/record-page-header"
import { OpportunityDetailBody } from "@/app/(app)/opportunities/[id]/opportunity-detail-body"

function findDetailPages(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...findDetailPages(full))
    } else if (
      entry.isFile() &&
      entry.name === "page.tsx" &&
      full.endsWith(`${path.sep}[id]${path.sep}page.tsx`)
    ) {
      out.push(full)
    }
  }
  return out.sort()
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("RecordPageHeader", () => {
  it("renders breadcrumb links, plain parent crumbs, current page, title, badges, meta, and actions", () => {
    const html = renderToStaticMarkup(
      createElement(RecordPageHeader, {
        breadcrumbs: [
          { label: "Opportunities", href: "/opportunities" },
          { label: "Restricted Account" },
          { label: "Platform Deal", href: "/opportunities/opp-1" },
        ],
        title: "Platform Deal",
        badges: createElement("span", { "data-badge": "code" }, "OPP-01"),
        meta: createElement("span", null, "Owner: Sam"),
        actions: createElement("button", { type: "button" }, "Edit"),
        actionsAriaLabel: "Record header actions",
      })
    )

    expect(html).toContain("data-record-page-header")
    expect(html).toContain('aria-label="Breadcrumb"')
    expect(html).toContain('<a class="truncate hover:text-foreground hover:underline" href="/opportunities">Opportunities</a>')
    expect(html).toContain(">Restricted Account<")
    expect(html).not.toContain('href="/opportunities/opp-1"')
    expect(html).toContain('aria-current="page">Platform Deal</span>')
    expect(html).toContain("<h1")
    expect(html).toContain("Platform Deal</h1>")
    expect(html).toContain("OPP-01")
    expect(html).toContain("Owner: Sam")
    expect(html).toContain('aria-label="Record header actions"')
    expect(html).toContain(">Edit</button>")
  })
})

describe("OpportunityDetailBody RSC element props", () => {
  it("renders unkeyed server-like button props without emitting React key warnings", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const html = renderToStaticMarkup(
      createElement(OpportunityDetailBody, {
        detail: {
          opportunity: {
            id: "opp-1",
            name: "Globex Platform Expansion",
            code: "OPP-001",
            currency: "USD",
            projectNatures: [],
            estimatedTotalsByCurrency: [],
          },
          funnels: [],
          quotations: [],
          products: [],
          accountId: "acc-1",
          accountName: "Crescent Energy",
          accountCurrency: "USD",
          ownerName: "Sara Seller",
          accountOwnerName: "Sara Seller",
          ownerContact: null,
          powerSponsorContact: null,
        } as unknown as React.ComponentProps<typeof OpportunityDetailBody>["detail"],
        activity: [],
        documents: [],
        projectNatures: [{ code: "T", name: "Training" }],
        persons: [],
        canEdit: true,
        reassignAccountButton: createElement("button", { type: "button" }, "Reassign"),
        newFunnelButton: createElement("button", { type: "button" }, "New funnel"),
      })
    )

    expect(html).toContain("Reassign")
    expect(html).toContain("New funnel")
    const keyWarnings = errorSpy.mock.calls.filter((call) =>
      String(call[0]).includes('unique "key" prop')
    )
    expect(keyWarnings).toEqual([])
  })
})

describe("Detail page breadcrumb coverage", () => {
  it("ensures every [id]/page.tsx renders RecordPageHeader or delegates to QuotationForm", () => {
    const appDir = path.resolve(process.cwd(), "app/(app)")
    const detailPages = findDetailPages(appDir)
    expect(detailPages.length).toBeGreaterThanOrEqual(8)

    const missing: string[] = []
    for (const file of [
      ...detailPages,
      path.resolve(process.cwd(), "app/(app)/project-codes/view/page.tsx"),
      path.resolve(process.cwd(), "app/(app)/leads/[id]/convert/page.tsx"),
    ]) {
      const source = fs.readFileSync(file, "utf8")
      const usesHeader = source.includes("RecordPageHeader")
      const delegatesToQuotationForm = source.includes("<QuotationForm")
      if (!usesHeader && !delegatesToQuotationForm) {
        missing.push(path.relative(process.cwd(), file))
      }
    }
    expect(missing).toEqual([])
  })

  it("ensures no detail page or QuotationForm passes duplicate meta= subtitle to RecordPageHeader", () => {
    const appDir = path.resolve(process.cwd(), "app/(app)")
    const detailPages = findDetailPages(appDir)
    const files = [
      ...detailPages,
      path.resolve(process.cwd(), "app/(app)/project-codes/view/page.tsx"),
      path.resolve(process.cwd(), "app/(app)/leads/[id]/convert/page.tsx"),
      path.resolve(process.cwd(), "app/(app)/quotations/quotation-form.tsx"),
    ]
    const withMeta = files
      .filter((file) => {
        const source = fs.readFileSync(file, "utf8")
        return /<RecordPageHeader[\s\S]*?\/>/.test(source) && /<RecordPageHeader[\s\S]*?\bmeta\s*=[\s\S]*?\/>/.test(source)
      })
      .map((file) => path.relative(process.cwd(), file))
    expect(withMeta).toEqual([])
  })
})
