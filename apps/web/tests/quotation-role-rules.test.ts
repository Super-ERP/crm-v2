import { describe, expect, it } from "vitest"
import { canEditQuotationAtStatus, isQuotationLapsed, lapsedQuotationBlocker, returnToDraftBlocker } from "@/lib/quotation-role-rules"

describe("quotation role rules (JIE-114)", () => {
  it("locks sent quotations for Sales, but Sales Admin and Admin edit draft, approved and sent", () => {
    expect(canEditQuotationAtStatus("draft", false)).toBe(true)
    expect(canEditQuotationAtStatus("sent", false)).toBe(false)
    expect(canEditQuotationAtStatus("approved", false)).toBe(false)
    for (const status of ["draft", "approved", "sent"]) expect(canEditQuotationAtStatus(status, true)).toBe(true)
    for (const status of ["pending_approval", "won", "void", "rejected"]) expect(canEditQuotationAtStatus(status, true)).toBe(false)
  })
  it("treats a quotation as lapsed only after its Valid Until day", () => {
    expect(isQuotationLapsed("2026-12-01", "2026-12-02")).toBe(true)
    expect(isQuotationLapsed("2026-12-02", "2026-12-02")).toBe(false)
    expect(isQuotationLapsed(null, "2026-12-02")).toBe(false)
  })
  it("blocks Sales on a lapsed quotation and lets Sales Admin and Admin go ahead", () => {
    expect(lapsedQuotationBlocker("2026-12-01", "2026-12-02", false, "sent")).toMatch(/can't be sent/)
    expect(lapsedQuotationBlocker("2026-12-01", "2026-12-02", true, "won")).toBeNull()
    expect(lapsedQuotationBlocker("2026-12-31", "2026-12-02", false, "won")).toBeNull()
  })
})

describe("Return to Draft on a Closed Won Funnel (JIE-114)", () => {
  it("blocks a salesperson once the Funnel is won", () => {
    expect(returnToDraftBlocker("won", false)).toMatch(/only Sales Admin/)
  })
  it("lets Sales Admin return it to Draft", () => {
    expect(returnToDraftBlocker("won", true)).toBeNull()
  })
  it("leaves open, lost and unknown Funnels alone", () => {
    for (const status of ["open", "lost", "on_hold", null, undefined]) {
      expect(returnToDraftBlocker(status, false)).toBeNull()
    }
  })
})
