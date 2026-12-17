import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/funnel",
  useSearchParams: () => new URLSearchParams(),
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
})
