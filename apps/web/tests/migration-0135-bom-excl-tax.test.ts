import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

function readFile(rel: string) {
  return readFileSync(resolve(process.cwd(), rel), "utf8")
}

describe("migration 0135_normalize_bom_totals_excl_tax", () => {
  const sql = readFile("db/migrations/0135_normalize_bom_totals_excl_tax.sql")
  const journal = JSON.parse(readFile("db/migrations/meta/_journal.json")) as {
    entries: Array<{ idx: number; tag: string; when: number }>
  }

  it("is registered as entry 135 in _journal.json after 0134", () => {
    const entry = journal.entries.find((e) => e.idx === 135)
    expect(entry).toBeDefined()
    expect(entry?.tag).toBe("0135_normalize_bom_totals_excl_tax")
    const prev = journal.entries.find((e) => e.idx === 134)
    expect(prev).toBeDefined()
    expect(entry!.when).toBeGreaterThan(prev!.when)
  })

  it("normalizes BOM totals excl-tax, restores flat discounts, and recomputes funnels & opportunities", () => {
    expect(sql).toContain('UPDATE "opportunity_products" op')
    expect(sql).toContain('quotation_line_items')
    expect(sql).toContain('discount_percent')
    expect(sql).toContain("BOOL_AND(exact_match)")
    expect(sql).toContain('UPDATE "funnels" f')
    expect(sql).toContain('UPDATE "opportunities" o')
    expect(sql).toContain("estimated_totals_by_currency")
    expect(sql).toContain("total_estimated_funnel_amount")
  })

  it("guards voided records and never drops retired tables or historical rows", () => {
    expect(sql).toContain("record_void_requests")
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i)
    expect(sql).not.toMatch(/\bDROP\s+COLUMN\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })
})
