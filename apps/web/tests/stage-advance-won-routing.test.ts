import { describe, expect, it } from "vitest"
import { closedWonRoute, wonStageMoveBlockedMessage } from "@/lib/quotation-won"

describe("closedWonRoute", () => {
  it("sends Closed Won on a Funnel with an eligible quotation to Mark as Won", () => {
    expect(closedWonRoute({ targetKind: "WON", hasEligibleQuote: true, hasAnyQuote: true })).toBe("mark_won")
  })
  it("blocks Closed Won when only ineligible quotations exist", () => {
    expect(closedWonRoute({ targetKind: "WON", hasEligibleQuote: false, hasAnyQuote: true })).toBe("no_eligible_quote")
  })
  it("blocks Closed Won when a Funnel has no quotations", () => {
    expect(closedWonRoute({ targetKind: "WON", hasEligibleQuote: false, hasAnyQuote: false })).toBe("no_eligible_quote")
  })
  it("ignores non-Won targets", () => {
    expect(closedWonRoute({ targetKind: "LOST", hasEligibleQuote: true, hasAnyQuote: true })).toBe("stage_move")
    expect(closedWonRoute({ targetKind: "OPEN", hasEligibleQuote: false, hasAnyQuote: true })).toBe("stage_move")
  })
})

describe("wonStageMoveBlockedMessage", () => {
  it("names the quotation to use", () => {
    expect(wonStageMoveBlockedMessage("QM-12")).toBe("Use Mark as Won on QM-12 to close this Funnel.")
  })
})
