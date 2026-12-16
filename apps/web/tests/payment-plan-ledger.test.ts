import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/app/(app)/payment-milestones/actions", () => ({}))
import { QuotationBillingSchedule } from "@/components/quotation-billing-schedule"
import { formatAccounting } from "@/lib/format"

const m = (id: string, amount: string, status = "pending_invoicing", extra = {}) => ({
  id, title: `Milestone ${id}`, amount, status, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027, ...extra,
})
const render = (initial: ReturnType<typeof m>[], props = {}) =>
  renderToStaticMarkup(createElement(QuotationBillingSchedule, {
    funnelId: "f", quotationId: "q", initial, currency: "MYR", netValue: "1000.00", canManage: true, ...props,
  }))

describe("accounting figures", () => {
  it("shows negatives in brackets with fixed decimals and no currency symbol", () => {
    expect(formatAccounting(-22029)).toBe("(220.29)")
    expect(formatAccounting(11663568)).toBe("116,635.68")
    expect(formatAccounting(0)).toBe("0.00")
  })
})

describe("payment plan ledger", () => {
  it("separates invoiced from still to invoice and totals the rows", () => {
    const html = render([m("a", "400.00", "invoiced", { invoiceNumber: "QMI-1", invoiceDate: "2026-03-09" }), m("b", "600.00")])
    for (const text of ["Scheduled", "Invoiced", "Not yet invoiced", "Unscheduled", "Total scheduled", "QMI-1"]) expect(html).toContain(text)
    expect(html.match(/<tfoot[\s\S]*<\/tfoot>/)?.[0]).toContain("1,000.00")
    expect(html).toContain("40.00%")
    expect(html).toContain("60.00%")
    expect(html).not.toContain("Difference")
  })
  it("shows the billing phase, so a planned milestone does not read as ready to invoice", () => {
    const html = render([m("a", "400.00", "pending_invoicing", { phase: "planned" }), m("b", "600.00", "pending_invoicing", { phase: "ready" })])
    expect(html).toContain(">Planned<")
    expect(html).toContain(">Ready to invoice<")
    expect(html).not.toContain("Pending invoicing")
  })
  it("ends with the difference when the plan does not add up", () => {
    const foot = render([m("a", "1220.29")]).match(/<tfoot[\s\S]*<\/tfoot>/)?.[0] ?? ""
    expect(foot).toContain("Quotation net")
    expect(foot).toContain("Difference")
    expect(foot).toContain("220.29")
    expect(foot).not.toContain("(220.29)")
  })
  it("brackets a shortfall, the same way the balance tables do", () => {
    const foot = render([m("a", "900.00")]).match(/<tfoot[\s\S]*<\/tfoot>/)?.[0] ?? ""
    expect(foot).toContain("(100.00)")
  })
  it("handles a zero-value quotation without invalid percentages", () => {
    expect(render([m("a", "0.00")], { netValue: "0.00" })).not.toMatch(/NaN|Infinity/)
  })
  it("offers row actions only when the caller allows invoicing", () => {
    expect(render([m("a", "1000.00")], { canOperate: true })).toContain("More actions for Milestone a")
    expect(render([m("a", "1000.00")])).not.toContain("More actions for")
  })
  it("links to the quotation's plan when it can't be edited here", () => {
    const html = render([m("a", "1000.00")], { canManage: false, planHref: "/quotations/q?tab=milestones" })
    expect(html).toContain("/quotations/q?tab=milestones")
  })
})
