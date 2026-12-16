import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/app/(app)/payment-milestones/actions", () => ({}))
import { QuotationBillingSchedule } from "@/components/quotation-billing-schedule"
import { MilestoneBalances } from "@/components/milestone-balances"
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
  it("hides the duplicate summary strip when hideSummary is set on a balanced read-only schedule", () => {
    const balanced = render([m("a", "1000.00")], { canManage: false, hideSummary: true })
    expect(balanced).not.toContain("Unscheduled")
    expect(balanced).not.toContain("Quotation net (excl. tax)")

    const unbalanced = render([m("a", "900.00")], { canManage: false, hideSummary: true })
    expect(unbalanced).toContain("Unscheduled")
    expect(unbalanced).toContain("100.00")
  })
  it("explains that new milestones can be added when all existing rows are invoiced below quotation net", () => {
    const html = render(
      [
        m("a", "125504.50", "invoiced", { invoiceNumber: "QMI-288" }),
      ],
      { canManage: true, netValue: "134000.00" }
    )
    expect(html).toContain("add new milestones for the remaining balance")
    expect(html).not.toContain("Only forecast month and year can be corrected.")
    expect(html).toContain("Edit payment plan")
  })
})

describe("MilestoneBalances layout", () => {
  const singleProduct = [{
    id: "p1",
    productName: "Tableau Creator",
    description: "Very long raw CSV description line that should only appear in tooltip",
    accountId: "a1",
    totalPrice: "1000.00",
  }]

  it("hides balanced 1-product, 1-account tables", () => {
    const html = renderToStaticMarkup(createElement(MilestoneBalances, {
      rows: [{ amount: "1000.00", opportunityProductId: "p1", accountId: "a1" }],
      products: singleProduct,
      accounts: [{ id: "a1", name: "Acme Corp" }],
      currency: "MYR",
      fallbackAccountName: "Acme Corp",
      defaultAccountId: "a1",
    }))
    expect(html).toBe("")
  })

  it("uses a single-column grid with non-wrapping Difference header and concise product name on mismatch", () => {
    const html = renderToStaticMarkup(createElement(MilestoneBalances, {
      rows: [{ amount: "900.00", opportunityProductId: "p1", accountId: "a1" }],
      products: singleProduct,
      accounts: [{ id: "a1", name: "Acme Corp" }],
      currency: "MYR",
      fallbackAccountName: "Acme Corp",
      defaultAccountId: "a1",
    }))
    expect(html).toContain("grid-cols-1")
    expect(html).not.toContain("xl:grid-cols-2")
    expect(html).toContain("whitespace-nowrap\">Difference")
    expect(html).toContain(">Tableau Creator<")
  })

  it("uses two columns when both product and subaccount balance tables are shown", () => {
    const html = renderToStaticMarkup(createElement(MilestoneBalances, {
      rows: [
        { amount: "600.00", opportunityProductId: "p1", accountId: "a1" },
        { amount: "400.00", opportunityProductId: "p2", accountId: "a2" },
      ],
      products: [
        { id: "p1", productName: "Product One", description: "One", accountId: "a1", totalPrice: "600.00" },
        { id: "p2", productName: "Product Two", description: "Two", accountId: "a2", totalPrice: "400.00" },
      ],
      accounts: [
        { id: "a1", name: "HQ" },
        { id: "a2", name: "Branch" },
      ],
      currency: "MYR",
      fallbackAccountName: "HQ",
      defaultAccountId: "a1",
    }))
    expect(html).toContain("xl:grid-cols-2")
    expect(html).toContain("Per-Product Balance")
    expect(html).toContain("Per-Subaccount Balance")
  })
})
