import { describe, expect, it, vi } from "vitest"

vi.mock("@/db", () => ({
  db: {},
  runInTenant: vi.fn(),
}))
vi.mock("@/lib/server-context", () => ({
  requireContext: vi.fn(),
}))
vi.mock("@/lib/access-scope", () => ({
  visibleMemberIds: vi.fn(),
  accountReadScope: vi.fn(),
}))

import { clampLookupLimit, normalizeLookupSearch } from "@/lib/lookups"

describe("clampLookupLimit", () => {
  it("uses default fallback when limit is omitted or non-finite", () => {
    expect(clampLookupLimit(undefined)).toBe(50)
    expect(clampLookupLimit(Number.NaN)).toBe(50)
    expect(clampLookupLimit(Number.POSITIVE_INFINITY)).toBe(50)
    expect(clampLookupLimit(Number.NEGATIVE_INFINITY)).toBe(50)
  })

  it("uses fallback when limit is below 1", () => {
    expect(clampLookupLimit(0)).toBe(50)
    expect(clampLookupLimit(-10)).toBe(50)
    expect(clampLookupLimit(0.5)).toBe(50)
  })

  it("floors valid positive limits and caps them at max", () => {
    expect(clampLookupLimit(1)).toBe(1)
    expect(clampLookupLimit(25.9)).toBe(25)
    expect(clampLookupLimit(200)).toBe(200)
    expect(clampLookupLimit(999)).toBe(200)
  })

  it("respects custom fallback and max bounds", () => {
    expect(clampLookupLimit(undefined, 20, 100)).toBe(20)
    expect(clampLookupLimit(150, 20, 100)).toBe(100)
    expect(clampLookupLimit(-1, 150, 100)).toBe(100)
    expect(clampLookupLimit(5, 0, 0)).toBe(1)
  })
})

describe("normalizeLookupSearch", () => {
  it("returns empty string for omitted or blank input", () => {
    expect(normalizeLookupSearch()).toBe("")
    expect(normalizeLookupSearch("")).toBe("")
    expect(normalizeLookupSearch("   \t\n  ")).toBe("")
  })

  it("trims surrounding whitespace and preserves inner text", () => {
    expect(normalizeLookupSearch("  Acme Corp  ")).toBe("Acme Corp")
  })

  it("truncates to 100 characters after trimming", () => {
    const input = `  ${"a".repeat(125)}  `
    expect(normalizeLookupSearch(input)).toBe("a".repeat(100))
    expect(normalizeLookupSearch(input).length).toBe(100)
  })

  it("handles non-string inputs safely at runtime", () => {
    expect(normalizeLookupSearch(null as unknown as string)).toBe("")
  })
})
