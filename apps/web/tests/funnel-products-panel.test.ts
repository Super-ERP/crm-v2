import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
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
      isWon: true,
      primaryQuotationId: "q1",
      primaryQuoteNumber: "Q-0635",
      primaryQuoteNet: "1810000.00",
      dealScopeMode: "synced",
      canToggleMode: true,
      canResyncPrimary: true,
      catalogProducts: [],
      onSave: async () => ({ ok: true as const, data: rows }),
      onToggleMode: async () => ({ ok: true as const, data: { dealScopeMode: "independent" as const } }),
      ...extra,
    })
  )
}

describe("FunnelProductsPanel direct UX", () => {
  it("shows computed Discount column on header-discounted Q-0635 deal, hides per-row quote badges and Unlock button, and enables direct Edit", () => {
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

    // Single-quote chip appears once at the top; per-row Q-0635 badges are hidden.
    expect(html.match(/Q-0635/g)).toHaveLength(1)
    expect(html).toContain("Synced ·")
    expect(html).not.toContain("Unlock Deal Scope")
    expect(html).not.toContain("Deal Scope total (excl. tax)")
    expect(html).toContain("Edit list")
  })

  it("omits Discount column on non-discounted deals and on tax-inclusive synced deals", () => {
    const plain = renderPanel(
      [
        makeRow({
          quantity: "2.000",
          unitPrice: "500.00",
          discount: "0.00",
          totalPrice: "1000.00",
        }),
      ],
      { primaryQuoteNet: "1000.00" }
    )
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
      { unitPriceTaxInclusive: true, primaryQuoteNet: "100.00" }
    )
    expect(taxIncl).toContain("Unit price (incl. tax) (MYR)")
    expect(taxIncl).not.toContain("Discount (MYR)")
  })

  it("shows row quotation badges when multiple quotations contribute to Deal Scope, and shows Sync button in Custom scope", () => {
    const html = renderPanel(
      [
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
      ],
      { dealScopeMode: "independent", primaryQuoteNet: "1000.00" }
    )
    expect(html).toContain("Custom scope")
    expect(html).toContain("Sync from Q-0635")
    expect(html).toContain("Q-0635-ADD1")
    expect(html).toContain(">Q-0635<")
  })
})
