import { describe, expect, it } from "vitest"
import { DEFAULT_HIDDEN_COLUMNS, getTableFields } from "@/lib/table-controls/registry"
import { normalizeTableLayout } from "@/lib/table-controls/state"

describe("default hidden table columns", () => {
  it("hides each configured noisy column by default while allowing it to be toggled on", () => {
    for (const [tableKey, hiddenColumns] of Object.entries(DEFAULT_HIDDEN_COLUMNS)) {
      const fields = getTableFields(tableKey)
      const defaultLayout = normalizeTableLayout({}, fields)

      for (const col of hiddenColumns) {
        const field = fields.find((f) => f.id === col)
        expect(field, `${tableKey}.${col} should exist`).toBeDefined()
        expect(field?.required, `${tableKey}.${col} should not be required`).toBe(false)
        expect(field?.defaultVisible, `${tableKey}.${col} defaultVisible`).toBe(false)
        expect(defaultLayout.visibility[col], `${tableKey}.${col} default visibility`).toBe(false)

        const toggled = normalizeTableLayout({ visibility: { [col]: true } }, fields)
        expect(toggled.visibility[col], `${tableKey}.${col} toggled visibility`).toBe(true)
      }
    }
  })

  it("keeps accounts name and code visible by default", () => {
    const fields = getTableFields("accounts")
    const layout = normalizeTableLayout({}, fields)

    expect(fields.find((f) => f.id === "name")?.defaultVisible).toBe(true)
    expect(fields.find((f) => f.id === "code")?.defaultVisible).toBe(true)
    expect(layout.visibility.name).not.toBe(false)
    expect(layout.visibility.code).not.toBe(false)
  })

  it("keeps global cross-deal reference columns hidden by default and toggleable", () => {
    const cases: Array<[string, string]> = [
      ["funnel", "crossDealProjectCode"],
      ["quotations", "crossDealProjectCode"],
      ["opportunities", "crossDealProjectCodes"],
    ]

    for (const [tableKey, col] of cases) {
      const fields = getTableFields(tableKey)
      expect(fields.find((f) => f.id === col)?.defaultVisible).toBe(false)
      expect(normalizeTableLayout({}, fields).visibility[col]).toBe(false)
      expect(normalizeTableLayout({ visibility: { [col]: true } }, fields).visibility[col]).toBe(true)
    }
  })

  it("uses tuned default widths for compact numeric and money columns", () => {
    expect(getTableFields("quotations", ["lineItemCount", "subtotal", "taxTotal", "total"]).map((f) => f.defaultWidth))
      .toEqual([104, 176, 176, 176])
    expect(getTableFields("opportunities", ["funnelCount", "totalEstimatedFunnelAmount"]).map((f) => f.defaultWidth))
      .toEqual([104, 176])
    expect(getTableFields("funnel-products", ["quoteCount"]).map((f) => f.defaultWidth)).toEqual([104])
    expect(getTableFields("opp-products", ["quantity", "unitPrice"]).map((f) => f.defaultWidth)).toEqual([104, 176])
    expect(getTableFields("settings-funnel-stages", ["order"]).map((f) => f.defaultWidth)).toEqual([104])
    expect(getTableFields("funnel-contract", ["year", "amount"]).map((f) => f.defaultWidth)).toEqual([104, 176])
  })

  it("hides secondary project-codes columns by default while keeping them toggleable", () => {
    const fields = getTableFields("project-codes")
    const layout = normalizeTableLayout({}, fields)
    for (const col of ["relationship", "funnelCount", "expectedCloseDate"]) {
      expect(fields.find((f) => f.id === col)?.defaultVisible).toBe(false)
      expect(layout.visibility[col]).toBe(false)
      expect(normalizeTableLayout({ visibility: { [col]: true } }, fields).visibility[col]).toBe(true)
    }
    expect(fields.find((f) => f.id === "code")?.defaultVisible).toBe(true)
  })
})
