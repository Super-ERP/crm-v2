import { describe, expect, it } from "vitest"
import { dealValue } from "./deal-value"

describe("effective deal value provenance", () => {
  it("prefers actual Deal Scope / Primary net amount over manual estimates", () => {
    expect(dealValue({ estimatedAmount: "0", amount: "500" })).toEqual({ amount: "500", source: "Deal Scope" })
    expect(dealValue({ estimatedAmount: "0", amount: null })).toEqual({ amount: "0", source: "Estimated" })
  })
  it("identifies Primary quotation net, Deal Scope, and missing values", () => {
    expect(dealValue({ estimatedAmount: null, amount: "500", primaryQuotationId: "q", primaryQuotationNumber: "Q100-2" })).toEqual({ amount: "500", source: "From Q100-2" })
    expect(dealValue({ estimatedAmount: null, amount: "500", primaryQuotationId: "q" })).toEqual({ amount: "500", source: "Primary quotation net" })
    expect(dealValue({ estimatedAmount: null, amount: "75" })).toEqual({ amount: "75", source: "Deal Scope" })
    expect(dealValue({ estimatedAmount: null, amount: null })).toEqual({ amount: null, source: "Not set" })
  })
})
