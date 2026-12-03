import { describe, expect, it } from "vitest"
import { formatQuantity } from "./quotation-quantity"

describe("formatQuantity", () => {
  it("drops the zero decimals the database adds", () => {
    expect(formatQuantity("1.000")).toBe("1")
    expect(formatQuantity("12.000")).toBe("12")
    expect(formatQuantity("100.000")).toBe("100")
  })

  it("keeps real decimals, without trailing zeros", () => {
    expect(formatQuantity("1.500")).toBe("1.5")
    expect(formatQuantity("0.250")).toBe("0.25")
    expect(formatQuantity("2.125")).toBe("2.125")
  })

  it("leaves already clean values alone", () => {
    expect(formatQuantity("3")).toBe("3")
    expect(formatQuantity(2)).toBe("2")
    expect(formatQuantity(1.5)).toBe("1.5")
  })

  it("returns an empty string for missing values and passes through text it can't read", () => {
    expect(formatQuantity(null)).toBe("")
    expect(formatQuantity(undefined)).toBe("")
    expect(formatQuantity("")).toBe("")
    expect(formatQuantity("abc")).toBe("abc")
  })
})
