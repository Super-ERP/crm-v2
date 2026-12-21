import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
import { FunnelProductsPanel } from "@/components/funnel-products-panel"
import type { FunnelProductRow } from "@/server/services/funnel-products"

function makeRow(over: Partial<FunnelProductRow> = {}): FunnelProductRow {
  return {
    id: "p1",
    funnelId: "f1",
    accountId: null,
    accountName: null,
    quotationId: "q1",
    quotationLineItemId: "l1",
    quoteNumber: "Q-0635",
    productId: "prod-1",
    productName: "RENEWAL - TABLEAU SERVER - CORE",
    productCode: "RENEWAL",
    projectNatureCode: "L",
    description: "Tableau Core license",
    uom: "Unit",
    quantity: "1.000",
    unitPrice: "1766400.00",
    discount: "0.00",
    totalPrice: "1652530.60",
    sortOrder: 0,
    ...over,
  }
}

function renderPanel(rows: FunnelProductRow[], extra: Partial<Parameters<typeof FunnelProductsPanel>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(FunnelProductsPanel, {
      funnelId: "f1",
      initialRows: rows,
      links: ["quotation:q1", "quotation:q2"],
      currency: "MYR",
      canEdit: true,
      catalogProducts: [],
      onSave: async () => ({ ok: true as const, data: { rows, bomVersion: 1, triggeredQuotations: [] } }),
      ...extra,
    })
  )
}

describe("FunnelProductsPanel direct UX", () => {
  it("shows computed Discount column, omits Synced/Custom scope chips and Unlock button, and enables direct Edit", () => {
    const html = renderPanel([
      makeRow({
        id: "p1",
        productName: "RENEWAL - TABLEAU SERVER - CORE",
        quantity: "1.000",
        unitPrice: "1766400.00",
        discount: "0.00",
        totalPrice: "1652530.60",
      }),
      makeRow({
        id: "p2",
        productName: "NPS - TABLEAU SERVER - STANDARD - CREATOR",
        quantity: "19.000",
        unitPrice: "8280.00",
        discount: "0.00",
        totalPrice: "147178.51",
      }),
      makeRow({
        id: "p3",
        productName: "PROFESSIONAL SERVICES - OTHERS",
        quantity: "1.000",
        unitPrice: "11000.00",
        discount: "0.00",
        totalPrice: "10290.89",
      }),
    ])

    expect(html).toContain("Discount (MYR)")
    expect(html).toContain("(113,869.40)")
    expect(html).toContain("(10,141.49)")
    expect(html).toContain("(709.11)")
    expect(html).toContain("(124,720.00)")
    expect(html).toContain("1,810,000.00")

    expect(html).not.toContain("Synced ·")
    expect(html).not.toContain("Custom scope")
    expect(html).not.toContain("Unlock BOM")
    expect(html).not.toContain("Superseded")
    expect(html).not.toContain("BOM v")
    expect(html).toContain("Edit list")
  })

  it("omits Discount column on non-discounted deals and on tax-inclusive deals", () => {
    const plain = renderPanel([
      makeRow({
        quantity: "2.000",
        unitPrice: "500.00",
        discount: "0.00",
        totalPrice: "1000.00",
      }),
    ])
    expect(plain).not.toContain("Discount (MYR)")

    const taxIncl = renderPanel(
      [
        makeRow({
          quantity: "1.000",
          unitPrice: "108.00",
          discount: "0.00",
          totalPrice: "100.00",
        }),
      ],
      { unitPriceTaxInclusive: true }
    )
    expect(taxIncl).toContain("Unit price (incl. tax) (MYR)")
    expect(taxIncl).not.toContain("Discount (MYR)")
  })

  it("shows row quotation badges when multiple quotations contribute to BOM", () => {
    const html = renderPanel([
      makeRow({
        id: "p1",
        quotationId: "q1",
        quoteNumber: "Q-0635",
        quantity: "1.000",
        unitPrice: "1000.00",
        totalPrice: "1000.00",
      }),
      makeRow({
        id: "p2",
        quotationId: "q2",
        quoteNumber: "Q-0635-ADD1",
        quantity: "1.000",
        unitPrice: "500.00",
        totalPrice: "500.00",
      }),
    ])
    expect(html).not.toContain("Custom scope")
    expect(html).not.toContain("Sync from Q-0635")
    expect(html).toContain("Q-0635-ADD1")
    expect(html).toContain(">Q-0635<")
  })

  it("renders stacked zero-scroll card editor with live auto-calculated net when editing", () => {
    const html = renderPanel(
      [
        makeRow({
          id: "p1",
          description: "Managed SecOps",
          quantity: "2.000",
          unitPrice: "500.00",
          discount: "50.00",
          totalPrice: "950.00",
        }),
      ],
      { initialEditing: true }
    )
    expect(html).toContain('data-bom-editor="stacked"')
    expect(html).toContain('data-bom-row-net="0"')
    expect(html).toContain("950.00")
    expect(html).toContain("Total (MYR)")
    expect(html).not.toContain("<table")
    expect(html).not.toContain("<select")
  })
})
