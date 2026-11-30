import { describe, expect, it } from "vitest"
import {
  PAYMENT_MILESTONE_STATUSES,
  canTransitionPaymentMilestone,
  isPaymentMilestoneEligible,
} from "@/lib/payment-milestone-lifecycle"

describe("payment milestone lifecycle", () => {
  it("uses invoicing statuses independent of funnel closure", () => {
    expect(PAYMENT_MILESTONE_STATUSES).toEqual(["pending_invoicing", "invoiced"])
    expect(canTransitionPaymentMilestone("pending_invoicing", "invoiced")).toBe(true)
    expect(canTransitionPaymentMilestone("invoiced", "pending_invoicing")).toBe(false)
  })
  it.each(["4a", "won"])("allows an accepted quotation at %s", (stageCode) => {
    expect(isPaymentMilestoneEligible({ stageCode, stageKind: stageCode === "won" ? "WON" : "OPEN", funnelStatus: stageCode === "won" ? "won" : "open", quotationStatus: "accepted" })).toBe(true)
  })
  it.each(["0e", "1d", "2c", "3b", "lost", "kiv"])("hides milestones at %s", (stageCode) => {
    expect(isPaymentMilestoneEligible({ stageCode, stageKind: "OPEN", funnelStatus: "open", quotationStatus: "accepted" })).toBe(false)
  })
  it.each(["draft", "pending_approval", "approved", "sent", "rejected", "void", null])("requires customer acceptance, not %s", (quotationStatus) => {
    expect(isPaymentMilestoneEligible({ stageCode: "4a", stageKind: "OPEN", funnelStatus: "open", quotationStatus })).toBe(false)
  })
  it.each(["lost", "on_hold"])("blocks eligibility for %s funnels", (funnelStatus) => {
    expect(isPaymentMilestoneEligible({ stageCode: "4a", stageKind: "OPEN", funnelStatus, quotationStatus: "accepted" })).toBe(false)
  })
})
