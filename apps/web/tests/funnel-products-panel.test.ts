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

  it("locks UOM read-only on catalog rows, keeps UOM editable on custom rows, omits per-row Nature, and resolves Subaccount labels", () => {
    const rawProductId = "1542ebbf-f306-5713-96de-b037d978cc67"
    const rawAccountId = "aa00bb11-cc22-dd33-ee44-ff5566778899"
    const html = renderPanel(
      [
        makeRow({
          id: "row-1",
          productId: rawProductId,
          productName: "Coaching - Business Intelligence",
          productCode: "COACHING",
          projectNatureCode: "H",
          accountId: null,
          description: "Coaching - Business Intelligence",
          uom: "Unit",
          quantity: "1.000",
          unitPrice: "15000.00",
          discount: "0.00",
          totalPrice: "15000.00",
        }),
        makeRow({
          id: "row-2",
          productId: null,
          productName: null,
          productCode: null,
          projectNatureCode: null,
          accountId: rawAccountId,
          description: "Custom onboarding workshop",
          uom: "Session",
          quantity: "1.000",
          unitPrice: "5000.00",
          discount: "0.00",
          totalPrice: "5000.00",
        }),
      ],
      {
        initialEditing: true,
        currency: "USD",
        catalogProducts: [
          {
            id: rawProductId,
            name: "Coaching - Business Intelligence",
            description: "BI coaching",
            standardPrice: "15000.00",
            currency: "USD",
            uom: "Day",
            productCode: "COACHING",
            subcategory: "DATA_ANALYTICS",
          },
        ],
        productCategories: [
          {
            code: "COACHING",
            name: "Coaching",
            subcategories: [{ code: "DATA_ANALYTICS", name: "Data Analytics" }],
          },
        ],
        projectNatures: [
          { code: "H", name: "Hardware" },
          { code: "L", name: "License" },
        ],
        accountFamily: [
          { id: rawAccountId, name: "Acme HQ", label: "Acme HQ (HQ)" },
          { id: "sub-2", name: "Acme APAC", label: "Acme APAC (APAC)" },
        ],
      }
    )

    // Resolved product name & category badge
    expect(html).toContain("Coaching - Business Intelligence")
    expect(html).toContain(">Coaching<")
    // Catalog row hides UOM field box and shows unit in Qty label
    expect(html).toContain("Qty (Day)")
    expect(html).not.toContain('data-bom-uom-readonly="true"')
    expect(html).not.toContain('id="bom-uom-row-1"')
    // Custom row keeps editable UOM input
    expect(html).toContain('id="bom-uom-row-2"')
    // Per-row Nature editor & labels removed
    expect(html).not.toContain("Project nature")
    expect(html).not.toContain(">Nature<")
    expect(html).not.toContain(">Inherit<")
    expect(html).not.toContain("Hardware")
    // Subaccount labels & toolbar CTAs
    expect(html).toContain("Default")
    expect(html).toContain("Acme HQ (HQ)")
    expect(html).toContain("Add from catalog")
    expect(html).toContain("Custom item")

    // Strip Base UI's aria-hidden form submission inputs before checking visible text/labels.
    const visibleHtml = html.replace(/<input[^>]*aria-hidden="true"[^>]*\/>/g, "")
    expect(visibleHtml).not.toContain(rawProductId)
    expect(visibleHtml).not.toContain(rawAccountId)
    expect(visibleHtml).not.toContain("__none__")

    // Read mode also omits per-row Nature badges
    const readHtml = renderPanel(
      [
        makeRow({
          id: "row-1",
          productId: rawProductId,
          productName: "Coaching - Business Intelligence",
          productCode: "COACHING",
          projectNatureCode: "H",
          description: "Coaching - Business Intelligence",
          uom: "Day",
        }),
      ],
      {
        initialEditing: false,
        productCategories: [
          { code: "COACHING", name: "Coaching", subcategories: [] },
        ],
        projectNatures: [{ code: "H", name: "Hardware" }],
      }
    )
    expect(readHtml).toContain(">Coaching<")
    expect(readHtml).not.toContain("Hardware")
  })

  it("shows supersede warning badge in edit mode only when approvedQuoteNumbers is non-empty", () => {
    const withApproved = renderPanel([makeRow()], {
      initialEditing: true,
      approvedQuoteNumbers: ["Q-0011"],
    })
    expect(withApproved).toContain("data-bom-supersede-badge")
    expect(withApproved).toContain("Supersedes Q-0011 → new Draft")

    const withoutApproved = renderPanel([makeRow()], {
      initialEditing: true,
      approvedQuoteNumbers: [],
    })
    expect(withoutApproved).not.toContain("data-bom-supersede-badge")
    expect(withoutApproved).not.toContain("Supersedes ")
  })
})
