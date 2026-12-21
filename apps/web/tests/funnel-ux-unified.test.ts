import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock("@/app/(app)/approvals/actions", () => ({
  decideApprovalAction: vi.fn(async () => ({ ok: true, data: { status: "approved", message: "Approved" } })),
}))

import { shouldShowFunnelStatusBadge } from "@/app/(app)/funnel/stage-badge"
import { InlineApprovalBar } from "@/app/(app)/funnel/[id]/inline-approval-bar"

describe("Funnel header status badge deduplication", () => {
  it("suppresses duplicate status badge when stage kind already represents terminal state", () => {
    expect(shouldShowFunnelStatusBadge("won", "WON")).toBe(false)
    expect(shouldShowFunnelStatusBadge("lost", "LOST")).toBe(false)
    expect(shouldShowFunnelStatusBadge("on_hold", "PARKED")).toBe(false)
    expect(shouldShowFunnelStatusBadge("open", "OPEN")).toBe(false)
  })

  it("keeps status badge only when an open stage has a non-open status mismatch", () => {
    expect(shouldShowFunnelStatusBadge("on_hold", "OPEN")).toBe(true)
    expect(shouldShowFunnelStatusBadge("won", "OPEN")).toBe(true)
  })
})

describe("InlineApprovalBar", () => {
  it("renders inline Approve and Reject actions for eligible approvers", () => {
    const html = renderToStaticMarkup(
      createElement(InlineApprovalBar, {
        requestId: "req-1",
        fromStageName: "3b — Negotiation",
        targetStageName: "4a — Commit",
        requesterName: "Sam Salesperson",
        reason: "Customer signed PO",
        summaryItems: ["BOM MYR 88,000.00", "1 quotation", "3 payment milestones"],
        approvalsHref: "/approvals?tab=incoming&kind=stage&id=req-1",
        canDecide: true,
        canCancel: false,
      })
    )
    expect(html).toContain("Pending approval:")
    expect(html).toContain("3b — Negotiation")
    expect(html).toContain("4a — Commit")
    expect(html).toContain("Requested by Sam Salesperson")
    expect(html).toContain("Customer signed PO")
    expect(html).toContain("Approve")
    expect(html).toContain("Reject")
  })

  it("omits Approve and Reject actions for non-approvers", () => {
    const html = renderToStaticMarkup(
      createElement(InlineApprovalBar, {
        requestId: "req-1",
        fromStageName: "3b — Negotiation",
        targetStageName: "4a — Commit",
        requesterName: "Sam Salesperson",
        reason: "Ready for commit",
        summaryItems: [],
        approvalsHref: "/approvals?tab=mine&kind=stage&id=req-1",
        canDecide: false,
        canCancel: true,
      })
    )
    expect(html).toContain("Pending approval:")
    expect(html).not.toContain(">Approve<")
    expect(html).not.toContain(">Reject<")
    expect(html).toContain("View in Approvals")
  })
})
