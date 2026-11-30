import { describe, expect, it } from "vitest"
import { voidMonetaryAmount } from "@/lib/record-void"

describe("voidMonetaryAmount", () => {
  it("uses the Funnel amount, never the PPVVC value text", () => {
    expect(voidMonetaryAmount("funnel", { amount: "1200.00", value: "Cut reporting to one day" }, "MYR")).toEqual({ amount: "1200.00", currency: "MYR" })
    expect(voidMonetaryAmount("funnel", { amount: null, value: "Cut reporting to one day" }, "MYR")).toEqual({ amount: "", currency: "MYR" })
  })
  it("uses the Opportunity estimated funnel total and its single currency", () => {
    expect(voidMonetaryAmount("opportunity", { value: "Faster close", total_estimated_funnel_amount: "500.00", estimated_totals_by_currency: [{ currency: "SGD", total: "500.00" }] }, null)).toEqual({ amount: "500.00", currency: "SGD" })
    expect(voidMonetaryAmount("opportunity", { value: "Faster close", total_estimated_funnel_amount: null, estimated_totals_by_currency: [{ currency: "SGD", total: "1" }, { currency: "MYR", total: "2" }] }, null)).toEqual({ amount: "", currency: null })
  })
  it("leaves other record types unchanged", () => {
    expect(voidMonetaryAmount("quotation", { total: "10" }, "MYR")).toBeNull()
  })
})
