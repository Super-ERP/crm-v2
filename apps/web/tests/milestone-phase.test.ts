import { describe, expect, it } from "vitest"
import { milestonePhase } from "@/lib/payment-milestone-lifecycle"

const base = { status: "pending_invoicing", stageCode: "4a", stageKind: "OPEN", funnelStatus: "open", quotationStatus: "accepted" }

describe("payment milestone billing stage (JIE-115)", () => {
  it("is Planned at 4a until the quotation is won", () => {
    expect(milestonePhase({ ...base, quotationStatus: "sent" })).toBe("planned")
    expect(milestonePhase({ ...base, quotationStatus: "approved" })).toBe("planned")
  })
  it("is Ready to invoice once the quotation is won at 4a or Closed Won", () => {
    expect(milestonePhase(base)).toBe("ready")
    expect(milestonePhase({ ...base, stageCode: "won", stageKind: "WON", funnelStatus: "won" })).toBe("ready")
  })
  it("falls back to Planned if the Funnel moves back below 4a or is lost", () => {
    expect(milestonePhase({ ...base, stageCode: "3b" })).toBe("planned")
    expect(milestonePhase({ ...base, funnelStatus: "lost" })).toBe("planned")
  })
  it("is Invoiced once marked invoiced, whatever happens to the Funnel", () => {
    expect(milestonePhase({ ...base, status: "invoiced", stageCode: "3b" })).toBe("invoiced")
  })
})
