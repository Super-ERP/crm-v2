import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { QuotationDocument } from "@/app/(app)/quotations/actions"
import { QuotationDocumentView } from "@/app/(app)/quotations/[id]/preview/quotation-document-view"

// Figures from a real three-line quotation: 8% SST on 71,905.00.
const line = (id: string, quantity: string, unitPrice: string, lineSubtotal: string, lineTotal: string, extra = {}) => ({
  id, description: `Item ${id}`, sku: null, quantity, uom: "unit", unitPrice, discountAmount: "0.00", lineSubtotal, lineTotal, ...extra,
})
const doc = (over: Record<string, unknown> = {}, quotation = {}) => ({
  quotation: {
    id: "q", quoteNumber: "Q-0645", quoteDate: "2026-12-15", createdAt: new Date("2026-12-15T00:00:00Z"), validUntil: "2026-12-31",
    currency: "MYR", subtotal: "71905.00", discountTotal: "0.00", taxTotal: "5752.40", total: "77657.40", taxRateSnapshot: "8.000",
    notes: null, delivery: null, paymentTerm: "30 days", ...quotation,
  },
  taxSetting: null, quotationTemplate: null, resolvedTemplateCode: null, accountQuotationTemplateCode: null, pdfTemplateKey: null,
  entityCode: "DT", entitySlug: "daltos", entityName: "DALTOS SDN BHD",
  lines: [line("1", "20.000", "2770.50", "55410.00", "59842.80"), line("2", "1.000", "4889.00", "4889.00", "5280.12"), line("3", "1.000", "11606.00", "11606.00", "12534.48")],
  company: { legalName: "DALTOS SDN BHD", address: null, registrationNo: null, sstRegistrationNo: null, phone: null, email: null, website: null, bankDetails: null, quoteFooter: null, hasLogo: false },
  account: { name: "CARSEM (M) SDN BHD", code: null, phone: null, address: null }, contact: null, ...over,
}) as unknown as QuotationDocument
const render = (value: QuotationDocument) => renderToStaticMarkup(createElement(QuotationDocumentView, { doc: value }))

describe("quotation document", () => {
  it.each([
    ["default", "DALTOS SDN BHD", "DT"],
    ["qm", "QUANDATICS (M) SDN BHD", "QM"],
    ["qa", "QUANDATICS ACADEMY SDN BHD", "QA"],
    ["qar", "Q ARMOUR SDN BHD", "QAR"],
    ["cc", "CITRUS CLOUD SDN BHD", "CC"],
  ])("%s format is chosen by company and its line amounts exclude tax", (template, entityName, entityCode) => {
    const html = render(doc({ entityName, entityCode, entitySlug: "" }))
    expect(html).toContain(`data-template="${template}"`)
    expect(html).toContain("55,410.00")
    expect(html).toContain("77,657.40")
  })
  it("default format shows tax once, in the totals, and never a tax-inclusive line", () => {
    const html = render(doc())
    for (const text of ["Total excluding tax", "71,905.00", "SST@8%", "5,752.40", "Total including tax (MYR)"]) expect(html).toContain(text)
    for (const inclusive of ["59,842.80", "5,280.12", "12,534.48"]) expect(html).not.toContain(inclusive)
    expect(html).not.toContain("Discount")
  })
  it("default format shows discounts as deductions only when there are any", () => {
    const html = render(doc(
      { lines: [line("1", "1.000", "1000.00", "900.00", "864.00", { discountAmount: "100.00" })] },
      { subtotal: "900.00", discountTotal: "100.00", taxTotal: "64.00", total: "864.00" }
    ))
    expect(html).toContain("Subtotal")
    expect(html.match(/\(100\.00\)/g)).toHaveLength(2)
    expect(html).toContain("800.00")
  })
  it("uses a company's own HTML template when it has one", () => {
    const html = render(doc({ quotationTemplate: { code: "custom", label: "Custom", legacyTemplateCode: null, renderMode: "html", htmlTemplate: "<p>{{quoteNumber}} {{subtotal}}</p>", cssTemplate: null } }))
    expect(html).toContain('data-template="custom"')
    expect(html).toContain("Q-0645 71,905.00")
  })
})
