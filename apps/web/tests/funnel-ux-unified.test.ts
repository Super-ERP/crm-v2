import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock("@/app/(app)/approvals/actions", () => ({
  decideApprovalAction: vi.fn(async () => ({ ok: true, data: { status: "approved", message: "Approved" } })),
}))

import { shouldShowFunnelStatusBadge } from "@/app/(app)/funnel/stage-badge"
import { InlineApprovalBar } from "@/app/(app)/funnel/[id]/inline-approval-bar"
import { ProjectCodeLink } from "@/components/project-code-link"
import { QuotationBomSelector } from "@/components/quotation-bom-selector"
import { StagePathView } from "@/components/stage-path-view"
import { funnelRecordTabs } from "@/lib/crm-record-tabs"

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

describe("ProjectCodeLink and Funnel qualification tab", () => {
  it("keeps project codes on a single line without mid-code wrapping", () => {
    const html = renderToStaticMarkup(createElement(ProjectCodeLink, { code: "2026-DEMO-ACME-L-002" }))
    expect(html).toContain("whitespace-nowrap")
    expect(html).not.toContain("break-all")
    expect(html).toContain("2026-DEMO-ACME-L-002")
  })

  it("includes qualification tab only when enabled", () => {
    expect(
      funnelRecordTabs({
        milestoneVisible: true,
        projectsEnabled: false,
        financeEnabled: false,
        contractEnabled: false,
        qualificationEnabled: true,
      })
    ).toContain("qualification")
    expect(
      funnelRecordTabs({
        milestoneVisible: true,
        projectsEnabled: false,
        financeEnabled: false,
        contractEnabled: false,
      })
    ).not.toContain("qualification")
  })
})

describe("QuotationBomSelector", () => {
  const baseItem = {
    id: "bom-1",
    accountId: null,
    accountName: null,
    productId: "prod-1",
    productName: "License",
    projectNatureCode: null,
    description: "Annual license",
    uom: "Unit",
    quantity: "2",
    unitPrice: "500.00",
    discountAmount: "0.00",
    totalPrice: "1000.00",
    sortOrder: 0,
  }

  it("hides Discount column when all discounts are 0 and shows it when discounted (bomItems and fallbackLines)", () => {
    const plainBom = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [baseItem],
        selectedIds: ["bom-1"],
        editable: true,
      })
    )
    expect(plainBom).not.toContain(">Discount<")

    const discountedBom = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [{ ...baseItem, discountAmount: "50.00", totalPrice: "950.00" }],
        selectedIds: ["bom-1"],
        editable: true,
      })
    )
    expect(discountedBom).toContain(">Discount<")
    expect(discountedBom).toContain("50.00")

    const plainFallback = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [],
        selectedIds: [],
        editable: false,
        fallbackLines: [
          {
            id: "line-1",
            description: "Annual license",
            uom: "Unit",
            quantity: "2",
            unitPrice: "500.00",
            discountAmount: "0.00",
            lineSubtotal: "1000.00",
          },
        ],
      })
    )
    expect(plainFallback).not.toContain(">Discount<")

    const discountedFallback = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [],
        selectedIds: [],
        editable: false,
        fallbackLines: [
          {
            id: "line-1",
            description: "Annual license",
            uom: "Unit",
            quantity: "2",
            unitPrice: "500.00",
            discountAmount: "25.00",
            lineSubtotal: "975.00",
          },
        ],
      })
    )
    expect(discountedFallback).toContain(">Discount<")
    expect(discountedFallback).toContain("25.00")
  })

  it("renders crisp 1-line empty BOM state with Open Funnel BOM button", () => {
    const html = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [],
        selectedIds: [],
        editable: true,
      })
    )
    expect(html).toContain("No BOM items on this Funnel yet.")
    expect(html).toContain("Open Funnel BOM")
    expect(html).not.toContain("Quotations always pull their pricing")
  })

  it("badges BOM items already linked to a Won quotation", () => {
    const html = renderToStaticMarkup(
      createElement(QuotationBomSelector, {
        funnelId: "f-1",
        currency: "MYR",
        bomItems: [{ ...baseItem, wonQuoteNumber: "Q-0001" }],
        selectedIds: ["bom-1"],
        editable: true,
      })
    )
    expect(html).toContain("Won · Q-0001")
  })
})

describe("StagePathView visual hierarchy and selection", () => {
  it("highlights the inspected chevron and uses calm primary tones", () => {
    const html = renderToStaticMarkup(
      createElement(StagePathView, {
        selectedId: "s2",
        onStepSelect: vi.fn(),
        steps: [
          { id: "s1", label: "0e — Identified", state: "done", clickable: true },
          { id: "s2", label: "3b — Negotiation", state: "done", clickable: true },
          { id: "s3", label: "4a — Commit", state: "current", clickable: true },
        ],
      })
    )
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("bg-primary/15")
    expect(html).not.toContain("bg-foreground text-background")
  })
})
