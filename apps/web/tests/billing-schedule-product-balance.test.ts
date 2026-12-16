import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { BillingScheduleEditor } from "@/components/billing-schedule-editor"

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/funnel/demo" }))

const products = [
  { id: "training", description: "Training", totalPrice: "10000.00" },
  { id: "ps", description: "PS", totalPrice: "100000.00" },
]
const row = (id: string, title: string, amount: string, opportunityProductId: string | null, status = "pending_invoicing") => ({
  id, title, amount, opportunityProductId, status, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027,
})
const render = (rows: ReturnType<typeof row>[], currency = "MYR") =>
  renderToStaticMarkup(createElement(BillingScheduleEditor, { rows, onChange: () => {}, products, currency, targetNet: "110000.00" }))

describe("payment plan editor optional product link", () => {
  it('reconciles each linked product against Deal Scope in the funnel currency, as a guide and not an error', () => {
    const html = render([row("m1", "Training", "20000.00", "training"), row("m2", "PS", "90000.00", "ps")])
    expect(html).toContain("Per-Product Balance (excl. tax)")
    const ps = html.match(/<tr[^>]*data-product-balance="ps"[\s\S]*?<\/tr>/)?.[0] ?? ""
    expect(ps).toContain("100,000.00")
    expect(ps).toContain("90,000.00")
    expect(ps).toContain("(10,000.00)")
    expect(ps).not.toContain("aria-invalid")
    expect(ps).not.toContain("destructive")

    const usd = render([row("m1", "Training", "10000.00", "training"), row("m2", "PS", "100000.00", "ps")], "USD")
    expect(usd).toContain("Deal Scope (USD)")
    expect(usd).not.toContain("RM")
  })

  it("shows no product balance while every milestone covers the whole deal", () => {
    expect(render([row("m1", "Deposit", "110000.00", null)])).not.toContain("Per-Product Balance")
  })

  it("accounts for whole-deal milestones so the product balance still adds up", () => {
    const html = render([row("m1", "Training", "10000.00", "training"), row("m2", "Rest", "100000.00", null)])
    expect(html).toContain("Whole deal (no product)")
  })

  it('offers "Whole deal (flexible)" and does not flag a row without a product', () => {
    const html = render([row("m1", "Deposit", "110000.00", null)])
    expect(html).toContain("Whole deal (flexible)")
    expect(html).not.toContain("Pick a product")
    const trigger = html.match(/<button[^>]*aria-label="Billing row 1 product"[^>]*>/)?.[0] ?? ""
    expect(trigger).not.toMatch(/aria-invalid="true"/)
  })

  it("locked rows keep an editable product picker while other fields stay read-only", () => {
    const html = render([row("m1", "Imported", "10000.00", null, "invoiced"), row("m2", "PS", "100000.00", "ps")])
    const trigger = html.match(/<button[^>]*aria-label="Billing row 1 product"[^>]*>/)?.[0] ?? ""
    expect(trigger).not.toBe("")
    expect(trigger).not.toMatch(/\sdisabled(=|\s|>)|data-disabled/)
    expect(html).toMatch(/<input[^>]*aria-label="Billing row 1 title"[^>]*disabled/)
  })

  it("treats a blank subaccount and the deal's own customer as one account", () => {
    const html = renderToStaticMarkup(createElement(BillingScheduleEditor, {
      rows: [{ ...row("m1", "Renewal", "116635.68", null), accountId: "gamuda" }],
      onChange: () => {}, currency: "MYR", targetNet: "116635.68",
      products: [{ id: "p", description: "Talend", totalPrice: "116635.68", accountId: null }],
      accounts: [{ id: "gamuda", name: "GAMUDA BERHAD" }, { id: "other", name: "GAMUDA LAND" }],
      fallbackAccountName: "GAMUDA BERHAD", defaultAccountId: "gamuda",
    }))
    expect(html).not.toContain("Per-Subaccount Balance")
  })
})
