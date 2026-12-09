import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { BillingScheduleEditor } from "@/components/billing-schedule-editor"
import { formatMoney } from "@/lib/format"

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
  it('shows per-product balance guide using the funnel currency, not an error', () => {
    const html = render([row("m1", "Training", "20000.00", "training"), row("m2", "PS", "90000.00", "ps")])
    expect(html).toContain("Per-Product Balance (excl. tax)")
    expect(html).toContain(`${formatMoney(90000, "MYR")} / ${formatMoney(100000, "MYR")}`)
    const psd = html.match(/<div[^>]*data-product-balance="ps"[^>]*>/)?.[0] ?? ""
    expect(psd).not.toBe("")
    expect(psd).not.toContain("aria-invalid")
    expect(psd).not.toContain("destructive")

    const usdHtml = render([row("m1", "Training", "10000.00", "training"), row("m2", "PS", "100000.00", "ps")], "USD")
    expect(usdHtml).toContain(formatMoney(100000, "USD"))
    expect(usdHtml).not.toContain("RM 100,000.00")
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
})
