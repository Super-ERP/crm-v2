import { describe, expect, it } from "vitest"
import { dealValue } from "./deal-value"

describe("effective deal value provenance", () => {
  it("prefers actual BOM amount over manual estimates", () => {
    expect(dealValue({ estimatedAmount: "0", amount: "500" })).toEqual({ amount: "500", source: "BOM" })
    expect(dealValue({ estimatedAmount: "0", amount: null })).toEqual({ amount: "0", source: "Estimated" })
  })
  it("identifies BOM, estimated, and missing values", () => {
    expect(dealValue({ estimatedAmount: null, amount: "75" })).toEqual({ amount: "75", source: "BOM" })
    expect(dealValue({ estimatedAmount: "120", amount: null })).toEqual({ amount: "120", source: "Estimated" })
    expect(dealValue({ estimatedAmount: null, amount: null })).toEqual({ amount: null, source: "Not set" })
  })
})
