import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AdvancedFilterEditor } from "@/components/table-controls/advanced-filter-editor"
import { SortableHeader } from "@/components/data-table"
import { formatMoney } from "@/lib/format"
import { EMPTY_FILTER_TREE, type TableFieldDefinition } from "@/lib/table-controls/types"

const sampleFields: readonly TableFieldDefinition[] = [
  {
    id: "amount",
    label: "Amount",
    type: "money",
    operators: ["equals", "between"],
    sortable: true,
    required: false,
    defaultVisible: true,
    defaultWidth: 176,
    minWidth: 96,
  },
]

describe("AdvancedFilterEditor alignment", () => {
  it("right-aligns the trigger button when fieldId is set and align is right", () => {
    const html = renderToStaticMarkup(
      createElement(AdvancedFilterEditor, {
        fields: sampleFields,
        value: EMPTY_FILTER_TREE,
        onApply: () => {},
        timezone: "Asia/Kuala_Lumpur",
        fieldId: "amount",
        title: "Amount",
        align: "right",
      })
    )

    expect(html).toContain("w-full")
    expect(html).toContain("justify-end")
    expect(html).toContain("-mr-2")
    expect(html).toContain("min-h-9")
    expect(html).toContain("px-2")
    expect(html).not.toContain("-ml-2")
    expect(html).not.toContain("justify-start")
  })

  it("keeps the trigger button left-aligned by default when fieldId is set", () => {
    const html = renderToStaticMarkup(
      createElement(AdvancedFilterEditor, {
        fields: sampleFields,
        value: EMPTY_FILTER_TREE,
        onApply: () => {},
        timezone: "Asia/Kuala_Lumpur",
        fieldId: "amount",
        title: "Amount",
      })
    )

    expect(html).toContain("-ml-2")
    expect(html).toContain("justify-start")
    expect(html).not.toContain("justify-end")
  })
})

describe("SortableHeader alignment", () => {
  const column = {
    getIsSorted: () => false as const,
    toggleSorting: () => {},
  }

  it("right-aligns header button when align is right", () => {
    const html = renderToStaticMarkup(
      createElement(SortableHeader, {
        column,
        title: "Total",
        align: "right",
      })
    )

    expect(html).toContain("ml-auto")
    expect(html).toContain("-mr-2")
    expect(html).toContain("justify-end")
    expect(html).not.toContain("-ml-2")
  })

  it("left-aligns header button by default", () => {
    const html = renderToStaticMarkup(
      createElement(SortableHeader, {
        column,
        title: "Name",
      })
    )

    expect(html).toContain("-ml-2")
    expect(html).not.toContain("ml-auto")
    expect(html).not.toContain("justify-end")
  })
})

describe("formatMoney invalid-string handling", () => {
  it("returns an em-dash for non-empty non-finite values", () => {
    expect(formatMoney("invalid")).toBe("—")
    expect(formatMoney("abc", "USD")).toBe("—")
    expect(formatMoney(Number.NaN)).toBe("—")
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe("—")
    expect(formatMoney(Number.NEGATIVE_INFINITY)).toBe("—")
  })

  it("preserves existing zero formatting for null, undefined, and empty string", () => {
    const zero = formatMoney(0)
    expect(formatMoney(null)).toBe(zero)
    expect(formatMoney(undefined)).toBe(zero)
    expect(formatMoney("")).toBe(zero)
  })

  it("formats valid numeric values and strings normally", () => {
    expect(formatMoney("1234.5")).toContain("1,234.50")
    expect(formatMoney(42, "MYR")).toContain("42.00")
  })
})
