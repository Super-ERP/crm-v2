import { describe, expect, it } from "vitest"
import { closedWonRoute, wonStageMoveBlockedMessage } from "@/lib/quotation-won"

describe("closedWonRoute", () => {
  it("sends Closed Won on a Funnel with a live Primary quotation to Mark as Won", () => {
    expect(closedWonRoute({ targetKind: "WON", primaryQuotationStatus: "sent", hasQuotations: true })).toBe("mark_won")
    expect(closedWonRoute({ targetKind: "WON", primaryQuotationStatus: "draft", hasQuotations: true })).toBe("mark_won")
  })
  it("allows the plain move when the Primary quotation is already Won", () => {
    expect(closedWonRoute({ targetKind: "WON", primaryQuotationStatus: "won", hasQuotations: true })).toBe("already_won")
  })
  it("keeps the plain move for Funnels with no quotations or no Primary", () => {
    expect(closedWonRoute({ targetKind: "WON", primaryQuotationStatus: null, hasQuotations: false })).toBe("stage_move")
    expect(closedWonRoute({ targetKind: "WON", primaryQuotationStatus: null, hasQuotations: true })).toBe("stage_move")
  })
  it("ignores non-Won targets", () => {
    expect(closedWonRoute({ targetKind: "LOST", primaryQuotationStatus: "sent", hasQuotations: true })).toBe("stage_move")
    expect(closedWonRoute({ targetKind: "OPEN", primaryQuotationStatus: "sent", hasQuotations: true })).toBe("stage_move")
  })
})

describe("wonStageMoveBlockedMessage", () => {
  it("names the quotation to use", () => {
    expect(wonStageMoveBlockedMessage("QM-12")).toBe("Use Mark as Won on QM-12 to close this Funnel.")
  })
})
