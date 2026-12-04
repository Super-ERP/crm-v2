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
const render = (rows: ReturnType<typeof row>[]) =>
  renderToStaticMarkup(createElement(BillingScheduleEditor, { rows, onChange: () => {}, products, currency: "MYR", targetNet: "110000.00" }))

describe("payment plan editor per-product balance", () => {
  it('shows a Per-Product Balance row "PS RM 90,000.00 / RM 100,000.00" marked as off', () => {
    const html = render([row("m1", "Training", "20000.00", "training"), row("m2", "PS", "90000.00", "ps")])
    expect(html).toContain("Per-Product Balance (excl. tax)")
    expect(html).toMatch(/data-product-balance="ps"[^>]*aria-invalid="true"/)
    expect(html).toContain("RM 90,000.00 / RM 100,000.00")
  })

  it('has no "Whole deal" option when the Funnel has products', () => {
    const html = render([row("m1", "Deposit", "110000.00", null)])
    expect(html).not.toContain("Whole deal")
    expect(html).toContain("Pick a product")
  })

  it("locked rows keep an editable product picker while other fields stay read-only", () => {
    const html = render([row("m1", "Imported", "10000.00", null, "invoiced"), row("m2", "PS", "100000.00", "ps")])
    const trigger = html.match(/<button[^>]*aria-label="Billing row 1 product"[^>]*>/)?.[0] ?? ""
    expect(trigger).not.toBe("")
    expect(trigger).not.toMatch(/\sdisabled(=|\s|>)|data-disabled/)
    expect(html).toMatch(/<input[^>]*aria-label="Billing row 1 title"[^>]*disabled/)
  })
})
