import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/funnel",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock("@/app/(app)/funnel/actions", () => ({
  advanceStageAction: vi.fn(),
  listFunnelStagePage: vi.fn(),
}))
vi.mock("@/app/(app)/funnel/stage-advance-dialog", () => ({
  StageAdvanceDialog: () => null,
}))
vi.mock("@/app/(app)/_shared/table-preference-actions", () => ({
  readTablePreferences: async () => null,
  saveTablePreferences: async () => ({ ok: true }),
  readTableFieldOptions: async () => ({}),
  readTableRelationships: async () => ({}),
}))
vi.mock("@/components/saved-view-menu", () => ({
  SavedViewMenu: () => null,
}))

import { DataTable, type DataTableSortOption } from "@/components/data-table"
import { FunnelBoardCardBody } from "@/app/(app)/funnel/funnels-board"
import type { OpportunityListRow } from "@/app/(app)/funnel/actions"

const sortOptions: readonly DataTableSortOption[] = [
  { value: "default", label: "Timeline: Latest", sort: null },
  { value: "awardDate:desc", label: "Award date: Latest", sort: { id: "awardDate", desc: true } },
  { value: "projectCode:asc", label: "Project code: A–Z", sort: { id: "projectCode", desc: false } },
]

describe("unified DataTable board/list toolbar", () => {
  it("hides Columns in Board view, renders Filters and Sort inline, and puts primary CTA at the far right", () => {
    const boardHtml = renderToStaticMarkup(
      createElement(DataTable, {
        columns: [
          { id: "id", header: "Funnel / deal name" },
          { accessorKey: "awardDate", header: "Award date" },
        ],
        data: [],
        tableId: "funnel",
        searchColumn: "name",
        leading: createElement("span", null, "BoardSwitcher"),
        sortOptions,
        showQuickFilters: true,
        toolbar: createElement("button", { type: "button" }, "New Funnel"),
        renderFilteredView: () => createElement("div", null, "KanbanBoard"),
      })
    )

    expect(boardHtml).toContain("BoardSwitcher")
    expect(boardHtml).toContain("Edit filters")
    expect(boardHtml).toContain("Sort records")
    expect(boardHtml).toContain("Timeline: Latest")
    expect(boardHtml).toContain("Export")
    expect(boardHtml).toContain("New Funnel")
    expect(boardHtml).not.toContain("Columns")
    expect(boardHtml.indexOf("Export")).toBeLessThan(boardHtml.indexOf("New Funnel"))
  })

  it("shows Columns in List view while preserving leading, Filters, Sort, and far-right CTA", () => {
    const listHtml = renderToStaticMarkup(
      createElement(DataTable, {
        columns: [
          { id: "id", header: "Funnel / deal name" },
          { accessorKey: "awardDate", header: "Award date" },
        ],
        data: [],
        tableId: "funnel",
        searchColumn: "name",
        leading: createElement("span", null, "BoardSwitcher"),
        sortOptions,
        showQuickFilters: true,
        toolbar: createElement("button", { type: "button" }, "New Funnel"),
      })
    )

    expect(listHtml).toContain("BoardSwitcher")
    expect(listHtml).toContain("Edit filters")
    expect(listHtml).toContain("Sort records")
    expect(listHtml).toContain("Columns")
    expect(listHtml).toContain("Export")
    expect(listHtml).toContain("New Funnel")
    expect(listHtml.indexOf("Columns")).toBeLessThan(listHtml.indexOf("Export"))
    expect(listHtml.indexOf("Export")).toBeLessThan(listHtml.indexOf("New Funnel"))
  })

  it("limits quick-filter pills with quickFilterIds without removing advanced filter definitions", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        columns: [
          { id: "id", header: "Funnel / deal name" },
          { id: "accountId", header: "End customer" },
          { id: "opportunityId", header: "Parent Opportunity" },
          { id: "ownerMemberId", header: "Salesperson" },
        ],
        data: [],
        tableId: "funnel",
        filters: [
          { type: "relation", columnId: "accountId", title: "End customer", options: [] },
          { type: "relation", columnId: "opportunityId", title: "Parent Opportunity", options: [] },
          { type: "relation", columnId: "ownerMemberId", title: "Salesperson", options: [] },
        ],
        quickFilterIds: ["accountId", "ownerMemberId"],
        showQuickFilters: true,
        renderFilteredView: () => createElement("div", null, "KanbanBoard"),
      })
    )

    expect(html).toContain("End customer")
    expect(html).toContain("Salesperson")
    expect(html).not.toContain("Parent Opportunity")
  })
})

const sampleFunnelCard: OpportunityListRow = {
  id: "funnel-1",
  opportunityId: "opp-1",
  name: "2028 SPRM RENEWAL - TABLEAU",
  accountId: "acc-1",
  accountName: "SURUHANJAYA PENCEGAHAN RASUAH MALAYSIA",
  accountCanView: true,
  opportunityCanView: true,
  accountOwnerMemberId: "mem-1",
  accountOwnerName: "YT Low",
  opportunityName: "QMOPP-2026-0001",
  opportunityCode: "QMOPP-2026-0001",
  projectCode: "28-QM-SPRM-L-001",
  crossDealProjectCode: "28-QM-Renewal-NPS - TABLEAU SERVER - STANDARD - CREATOR-SPRM",
  amount: "50000.00",
  estimatedAmount: "50000.00",
  recognizedPercent: "100",
  description: null,
  projectYear: 2028,
  isIntercompany: false,
  parties: [],
  currency: "MYR",
  status: "open",
  awardDate: "2026-12-01",
  expectedCloseDate: "2026-06-30",
  actualCloseDate: null,
  ownerMemberId: "mem-1",
  ownerName: "YT Low",
  stageId: "stage-4a",
  stageName: "4a — Commit",
  stageKind: "OPEN",
  stageProbability: "90",
  stageSortOrder: 5,
  pipelineId: "pipe-1",
  pipelineIsDefault: true,
  primaryQuotationId: null,
  primaryQuotationNumber: null,
  projectNatureCode: "NPS",
  projectNatures: ["NPS"],
  pain: null,
  power: null,
  vision: null,
  value: null,
  control: null,
  customFields: {},
  createdAt: "2026-01-15T00:00:00Z",
  updatedAt: "2026-10-15T00:00:00Z",
}

describe("Funnel board card decluttering", () => {
  it("omits the Salesperson prefix and Cross-deal reference while showing one full timeline date", () => {
    const html = renderToStaticMarkup(createElement(FunnelBoardCardBody, { c: sampleFunnelCard }))
    expect(html).toContain("YT Low")
    expect(html).not.toContain(">Salesperson<")
    expect(html).toContain("28-QM-SPRM-L-001")
    expect(html).not.toContain("Cross-deal reference")
    expect(html).not.toContain("28-QM-Renewal-NPS")
    expect(html).toContain("Awarded")
    expect(html).not.toContain("Updated 15 Oct 2026</span>")

    const updatedHtml = renderToStaticMarkup(
      createElement(FunnelBoardCardBody, { c: sampleFunnelCard, sortId: "updatedAt" })
    )
    expect(updatedHtml).toContain("Updated")
  })
})
