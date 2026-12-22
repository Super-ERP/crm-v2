import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/app/(app)/payment-milestones/actions", () => ({
  reorderFunnelMilestones: vi.fn(),
  revertMilestoneInvoiced: vi.fn(),
  splitPaymentMilestone: vi.fn(),
  updateFunnelMilestone: vi.fn(),
}))
vi.mock("@/app/(app)/approvals/reversal-actions", () => ({
  requestReversalAction: vi.fn(),
}))
vi.mock("@/components/row-action-menu", () => ({
  RowActionMenu: ({ actionLabel, children }: { actionLabel: string; children?: ReactNode }) =>
    createElement("div", { "data-row-action-menu": actionLabel }, children),
}))
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) =>
    createElement("button", { role: "menuitem", disabled }, children),
  DropdownMenuSeparator: () => createElement("hr"),
}))

import { MilestoneRowActions } from "@/components/milestone-row-actions"

const DETAIL_BODIES = [
  "app/(app)/accounts/[id]/account-detail-body.tsx",
  "app/(app)/funnel/[id]/funnel-detail-body.tsx",
  "app/(app)/leads/[id]/lead-detail-body.tsx",
  "app/(app)/opportunities/[id]/opportunity-detail-body.tsx",
  "app/(app)/payment-milestones/payment-milestone-detail-body.tsx",
  "app/(app)/persons/[id]/person-detail-body.tsx",
  "app/(app)/products/product-detail-body.tsx",
]

describe("Wave 4 UX consistency", () => {
  it("uses shared inline-field primitives across all 7 detail bodies with no legacy editors", () => {
    for (const rel of DETAIL_BODIES) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8")
      expect(source, rel).toContain("@/components/inline-field")
      expect(source, rel).not.toContain("InlineValue")
      expect(source, rel).not.toContain("DraftField")
      expect(source, rel).not.toContain("DraftCombobox")
      expect(source, rel).not.toContain("function DraftValue")
      expect(source, rel).not.toContain("useRecordEditor")
    }
  })

  it("uses RecordApprovalBanner and removes dual MilestonesPanel mount on Funnel detail", () => {
    const inlineBar = readFileSync(resolve(process.cwd(), "app/(app)/funnel/[id]/inline-approval-bar.tsx"), "utf8")
    const quoteForm = readFileSync(resolve(process.cwd(), "app/(app)/quotations/quotation-form.tsx"), "utf8")
    const funnelBody = readFileSync(resolve(process.cwd(), "app/(app)/funnel/[id]/funnel-detail-body.tsx"), "utf8")
    expect(inlineBar).toContain("<RecordApprovalBanner")
    expect(quoteForm).toContain("<RecordApprovalBanner")
    expect(funnelBody).not.toContain("<MilestonesPanel")
  })

  it("renders RowActionMenu with Undo invoiced / Request undo invoiced gating on MilestoneRowActions", () => {
    const base = { funnelId: "f1", order: ["m1"], currency: "MYR" }

    const directHtml = renderToStaticMarkup(
      createElement(MilestoneRowActions, {
        ...base,
        milestone: { id: "m1", title: "Deposit", amount: "100.00", status: "invoiced", hasFinanceHistory: false },
        canReverse: true,
      })
    )
    expect(directHtml).toContain('data-row-action-menu="More actions for Deposit"')
    expect(directHtml).toContain(">Undo invoiced</button>")
    expect(directHtml).not.toContain("Request undo invoiced")

    const requestHtml = renderToStaticMarkup(
      createElement(MilestoneRowActions, {
        ...base,
        milestone: { id: "m1", title: "Deposit", amount: "100.00", status: "invoiced", hasFinanceHistory: false },
        canReverse: false,
      })
    )
    expect(requestHtml).toContain(">Request undo invoiced</button>")

    const lockedHtml = renderToStaticMarkup(
      createElement(MilestoneRowActions, {
        ...base,
        milestone: { id: "m1", title: "Deposit", amount: "100.00", status: "invoiced", hasFinanceHistory: true },
        canReverse: true,
      })
    )
    expect(lockedHtml).not.toContain("Undo invoiced")
    expect(lockedHtml).not.toContain("Request undo invoiced")
  })
})
