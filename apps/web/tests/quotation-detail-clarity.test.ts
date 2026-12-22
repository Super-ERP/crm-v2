import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { buildQuotationSteps } from "@/lib/quotation-stepper"
import { recordLinkKey } from "@/lib/record-link-access"
import type { QuotationDetail } from "@/app/(app)/quotations/actions"
import { QuotationForm, type QuotationPerms } from "@/app/(app)/quotations/quotation-form"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/quotations/q-1",
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock("@/components/command-palette", () => ({
  usePermissions: () => ({ has: () => true }),
}))

vi.mock("@/app/(app)/quotations/actions", () => ({
  getQuotationFormMeta: vi.fn().mockResolvedValue({
    billingAccount: null,
    billToAccounts: [],
    accountFamily: [],
    contacts: [],
    bomItems: [],
  }),
  listOpportunityOptions: vi.fn().mockResolvedValue([]),
  updateQuotation: vi.fn(),
  createQuotationRevision: vi.fn(),
  duplicateQuotation: vi.fn(),
  submitQuotationForApproval: vi.fn(),
  approveQuotation: vi.fn(),
  rejectQuotation: vi.fn(),
  returnApprovedQuotationToDraft: vi.fn(),
  recallQuotation: vi.fn(),
  rejectCustomerQuotation: vi.fn(),
}))

vi.mock("@/app/(app)/quotations/won-actions", () => ({
  getWonPreflightAction: vi.fn(),
  markQuotationWonAction: vi.fn(),
  undoQuotationWonAction: vi.fn(),
}))

vi.mock("@/app/(app)/_shared/record-void-actions", () => ({
  previewRecordVoid: vi.fn(),
  submitRecordVoid: vi.fn(),
  listRelatedVoidRecords: vi.fn(),
}))

vi.mock("@/app/(app)/_shared/attachment-actions", () => ({
  uploadEntityAttachment: vi.fn(),
  deleteEntityAttachment: vi.fn(),
  listEntityAttachments: vi.fn(),
}))

vi.mock("@/app/(app)/funnel/clone-funnel-dialog", () => ({
  CloneFunnelDialog: () => null,
}))

function makeDetail(overrides: Partial<QuotationDetail["quotation"]> = {}): QuotationDetail {
  return {
    projectCode: "PRJ-2026-001",
    crossDealProjectCode: null,
    opportunityName: "Core Platform Deal",
    container: { id: "opp-1", name: "Core Platform Opportunity" },
    accountId: "acc-1",
    accountName: "Acme Corp",
    funnelAccountId: "acc-1",
    funnelAccountName: "Acme Corp",
    quotation: {
      id: "q-1",
      tenantId: "t-1",
      funnelId: "f-1",
      quoteNumber: "Q-2026-0042",
      status: "approved",
      currency: "MYR",
      quoteDate: "2026-12-10",
      validUntil: "2099-12-31",
      subtotal: "10000.00",
      discountTotal: "0.00",
      taxTotal: "800.00",
      total: "10800.00",
      taxSettingId: "tax-sst",
      taxRateSnapshot: "8.000",
      taxInclusive: false,
      projectNatureCode: "SVC",
      billToAccountId: null,
      attentionContactId: "person-1",
      notes: null,
      delivery: "14 days",
      paymentTerm: "30 days",
      bomSupersededAt: null,
      bomSupersededById: null,
      realisationKind: null,
      acceptedAt: null,
      createdAt: new Date("2026-12-10T00:00:00Z"),
      updatedAt: new Date("2026-12-10T00:00:00Z"),
      deletedAt: null,
      ...overrides,
    } as QuotationDetail["quotation"],
    lines: [
      {
        id: "line-1",
        quotationId: "q-1",
        opportunityProductId: "bom-1",
        productId: "prod-1",
        description: "Platform Subscription",
        uom: "lot",
        quantity: "1.000",
        unitPrice: "10000.00",
        discountAmount: "0.00",
        lineSubtotal: "10000.00",
        lineTax: "800.00",
        lineTotal: "10800.00",
        sortOrder: 0,
      } as QuotationDetail["lines"][number],
    ],
  }
}

function renderForm(
  status: QuotationDetail["quotation"]["status"],
  perms: QuotationPerms,
  overrides: Partial<QuotationDetail["quotation"]> = {}
) {
  return renderToStaticMarkup(
    createElement(QuotationForm, {
      detail: makeDetail({ status, ...overrides }),
      taxOptions: [{ id: "tax-sst", name: "SST", ratePercent: "8.00", isDefault: true }],
      taxInclusive: false,
      projectNatures: [{ code: "SVC", name: "Services" }],
      contacts: [{ id: "person-1", name: "Jane Doe", companyName: "Acme Corp", email: null, phone: null, isPrimary: true }],
      funnelStatus: "open",
      perms,
      links: [
        recordLinkKey("funnel", "f-1"),
        recordLinkKey("opportunity", "opp-1"),
        recordLinkKey("account", "acc-1"),
        recordLinkKey("person", "person-1"),
      ],
    })
  )
}

describe("buildQuotationSteps", () => {
  it("maps every lifecycle status onto the 4 stages", () => {
    const states = (input: Parameters<typeof buildQuotationSteps>[0]) =>
      buildQuotationSteps(input).map((step) => `${step.id}:${step.state}`)

    expect(states({ status: "draft" })).toEqual([
      "draft:current",
      "approval:upcoming",
      "approved:upcoming",
      "won:upcoming",
    ])
    expect(states({ status: "pending_approval" })).toEqual([
      "draft:done",
      "approval:current",
      "approved:upcoming",
      "won:upcoming",
    ])
    expect(states({ status: "approved" })).toEqual([
      "draft:done",
      "approval:done",
      "approved:current",
      "won:upcoming",
    ])
    expect(states({ status: "sent" })).toEqual([
      "draft:done",
      "approval:done",
      "approved:current",
      "won:upcoming",
    ])
    expect(states({ status: "approved", pendingWonRequest: true })).toEqual([
      "draft:done",
      "approval:done",
      "approved:done",
      "won:current",
    ])
    expect(states({ status: "won" })).toEqual([
      "draft:done",
      "approval:done",
      "approved:done",
      "won:done",
    ])
    expect(states({ status: "rejected" })).toEqual([
      "draft:done",
      "approval:done",
      "approved:rejected",
      "won:upcoming",
    ])
    expect(states({ status: "expired" })).toEqual([
      "draft:done",
      "approval:done",
      "approved:current",
      "won:upcoming",
    ])
  })
})

describe("QuotationForm clarity SSR", () => {
  it("renders approved read mode without noisy banners, inputs, or Workflow actions card", () => {
    const html = renderForm("approved", {
      canUpdate: true,
      canApprove: true,
      canAccept: true,
      canDelete: true,
      canCreateProject: true,
      canCreateRevision: true,
      canMarkWon: true,
      canUndoWon: false,
      canManageAny: false,
    })

    // Unified header breadcrumb + Mark as Won action
    expect(html).toContain('aria-label="Breadcrumb"')
    expect(html).toContain("/quotations")
    expect(html).toContain("/funnel/f-1")
    expect(html).toContain("Q-2026-0042")
    const actionsMatch = html.match(/aria-label="Quotation actions"[\s\S]*?<\/div>/)
    expect(actionsMatch?.[0]).toContain("Mark as Won")

    // Visual lifecycle stepper & read-only facts grid
    expect(html).toContain("data-quotation-stepper")
    expect(html).toContain('data-quotation-facts="readonly"')
    expect(html).not.toMatch(/<input\b/i)
    expect(html).not.toMatch(/<textarea\b/i)

    // Noisy grey banner and Workflow actions sidebar card removed
    expect(html).not.toContain("This quotation is approved and ready to be marked as Won.")
    expect(html).not.toContain("Workflow actions")

    // Financial Summary hides zero discount / net total and combines tax rate inline
    const summaryStart = html.indexOf("Financial Summary")
    const relatedStart = html.indexOf(">Related<")
    expect(summaryStart).toBeGreaterThan(-1)
    expect(relatedStart).toBeGreaterThan(summaryStart)
    const summaryHtml = html.slice(summaryStart, relatedStart)
    expect(summaryHtml).not.toContain("Discount")
    expect(summaryHtml).not.toContain("Net total (excl. tax)")
    expect(summaryHtml).toContain("Tax (8.00%)")
    expect(summaryHtml).not.toContain("Project nature")
  })

  it("renders inline discount and net total rows when discount is non-zero", () => {
    const html = renderForm(
      "approved",
      {
        canUpdate: false,
        canApprove: false,
        canAccept: false,
        canDelete: false,
        canCreateProject: false,
        canCreateRevision: false,
      },
      { discountTotal: "500.00", subtotal: "10000.00", taxTotal: "760.00", total: "10260.00" }
    )
    const summaryStart = html.indexOf("Financial Summary")
    const relatedStart = html.indexOf(">Related<")
    const summaryHtml = html.slice(summaryStart, relatedStart)
    expect(summaryHtml).toContain("Discount")
    expect(summaryHtml).toContain("Net total (excl. tax)")
  })

  it("renders inline approval bar with Approve and Return to Draft for approvers", () => {
    const html = renderForm("pending_approval", {
      canUpdate: true,
      canApprove: true,
      canAccept: false,
      canDelete: false,
      canCreateProject: false,
      canCreateRevision: true,
      canMarkWon: false,
      canUndoWon: false,
    })

    expect(html).toContain("data-quotation-approval-bar")
    expect(html).toContain("Pending approval")
    expect(html).toContain("Approve")
    expect(html).toContain("Return to Draft")
    expect(html).not.toContain("This quotation is pending approval and is now read-only.")
    expect(html).not.toContain("Workflow actions")
  })
})
