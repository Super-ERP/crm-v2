import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { canEditQuotationAtStatus } from "@/lib/quotation-role-rules"
import { evaluateWonChecks, type WonCheckInput } from "@/lib/quotation-won"
import { recordLinkKey } from "@/lib/record-link-access"
import type { QuotationDetail } from "@/app/(app)/quotations/actions"
import { QuotationForm } from "@/app/(app)/quotations/quotation-form"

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
  deleteQuotation: vi.fn(),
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

function baseWonInput(overrides: Partial<WonCheckInput> = {}): WonCheckInput {
  return {
    status: "approved",
    deleted: false,
    manageAny: false,
    quoteDate: "2026-12-01",
    validUntil: "2099-12-31",
    today: "2026-12-22",
    acceptedOn: "2026-12-22",
    hasProof: true,
    noProofReason: null,
    funnelStatus: "open",
    otherWonQuoteNumber: null,
    otherRealisedQuotes: [],
    realisationKind: "full",
    needsApproval: false,
    missingNature: false,
    missingProjectCode: false,
    missingAccountCode: false,
    missingStageFields: [],
    milestones: { count: 0, relinkable: 0, totalMatches: true },
    pendingRequestStageName: null,
    ...overrides,
  }
}

function makeDetail(status: "approved" | "won"): QuotationDetail {
  return {
    projectCode: "PRJ-2026-001",
    crossDealProjectCode: null,
    opportunityName: "Globex Deal",
    container: { id: "opp-1", name: "Globex Deal" },
    accountId: "acc-1",
    accountName: "Crescent Energy",
    funnelAccountId: "acc-1",
    funnelAccountName: "Crescent Energy",
    quotation: {
      id: "q-1",
      tenantId: "t-1",
      funnelId: "f-1",
      quoteNumber: "Q-0001",
      status,
      currency: "USD",
      quoteDate: "2026-12-22",
      validUntil: null,
      subtotal: "1810900.00",
      discountTotal: "0.00",
      taxTotal: "90545.00",
      total: "1901445.00",
      taxSettingId: "tax-vat",
      taxRateSnapshot: "5.000",
      taxInclusive: false,
      projectNatureCode: "H",
      billToAccountId: null,
      attentionContactId: null,
      notes: null,
      delivery: null,
      paymentTerm: null,
      bomSupersededAt: null,
      bomSupersededById: null,
      realisationKind: status === "won" ? "full" : null,
      acceptedAt: status === "won" ? new Date("2026-12-22T00:00:00Z") : null,
      createdAt: new Date("2026-12-22T00:00:00Z"),
      updatedAt: new Date("2026-12-22T00:00:00Z"),
      deletedAt: null,
    } as QuotationDetail["quotation"],
    lines: [
      {
        id: "line-1",
        quotationId: "q-1",
        opportunityProductId: "bom-1",
        productId: null,
        description: "# Scope A\n**Delivered** items",
        uom: "Day",
        quantity: "1.000",
        unitPrice: "1810900.00",
        discountAmount: "0.00",
        lineSubtotal: "1810900.00",
        lineTax: "90545.00",
        lineTotal: "1901445.00",
        sortOrder: 0,
      } as QuotationDetail["lines"][number],
    ],
  }
}

describe("Quotation chevron stepper, frozen snapshots, and BOM tally", () => {
  it("renders Funnel-style chevron StagePathView, Frozen snapshot header, View Funnel BOM, and mismatch banner", () => {
    for (const status of ["approved", "won"] as const) {
      const html = renderToStaticMarkup(
        createElement(QuotationForm, {
          detail: makeDetail(status),
          taxOptions: [{ id: "tax-vat", name: "VAT 5%", ratePercent: "5.00", isDefault: true }],
          taxInclusive: false,
          bomItems: [
            {
              id: "bom-1",
              accountId: null,
              accountName: null,
              productId: null,
              productName: null,
              projectNatureCode: null,
              description: "# Scope A\n**Delivered** items",
              uom: "Day",
              quantity: "1.000",
              unitPrice: "1810900.00",
              discountAmount: "0.00",
              totalPrice: "1810900.00",
              sortOrder: 0,
            },
            {
              id: "bom-2",
              accountId: null,
              accountName: null,
              productId: "prod-2",
              productName: "Coaching - Business Intelligence",
              projectNatureCode: null,
              description: "Coaching - Business Intelligence",
              uom: "Day",
              quantity: "1.000",
              unitPrice: "9000.00",
              discountAmount: "0.00",
              totalPrice: "9000.00",
              sortOrder: 1,
            },
          ],
          funnelStatus: status === "won" ? "won" : "open",
          perms: {
            canUpdate: true,
            canApprove: true,
            canAccept: true,
            canDelete: true,
            canCreateProject: false,
            canCreateRevision: true,
            canMarkWon: true,
            canUndoWon: false,
            canManageAny: true,
          },
          links: [recordLinkKey("funnel", "f-1")],
        })
      )

      expect(html).toContain("data-quotation-stepper")
      expect(html).toContain("clip-path:polygon")
      expect(html).toContain("Frozen snapshot")
      expect(html).toContain("View Funnel BOM")
      expect(html).not.toContain("Edit BOM")
      expect(html).not.toContain(">Edit</button>")
      expect(html).toContain('data-bom-tally-banner="mismatch"')
      expect(html).toContain("Does not match full Funnel BOM")
      expect(html).toContain("1 of 2")
      expect(html).toContain("Coaching - Business Intelligence")
      expect(html).toContain("<strong>Delivered</strong>")
    }
  })

  it("blocks full realisation when quotation does not tally with BOM and allows partial with info", () => {
    const shortFull = evaluateWonChecks(
      baseWonInput({
        realisationKind: "full",
        bomMismatch: { quoteNet: "1810900.00", bomTotal: "1819900.00", currency: "USD", direction: "short" },
      })
    )
    expect(shortFull.find((c) => c.code === "bom_mismatch")?.level).toBe("blocker")

    const overFull = evaluateWonChecks(
      baseWonInput({
        realisationKind: "full",
        bomMismatch: { quoteNet: "2000000.00", bomTotal: "1819900.00", currency: "USD", direction: "over" },
      })
    )
    expect(overFull.find((c) => c.code === "bom_mismatch")?.level).toBe("blocker")

    const shortPartial = evaluateWonChecks(
      baseWonInput({
        realisationKind: "partial",
        bomMismatch: { quoteNet: "1810900.00", bomTotal: "1819900.00", currency: "USD", direction: "short" },
      })
    )
    expect(shortPartial.find((c) => c.code === "bom_mismatch")?.level).toBe("info")
    expect(shortPartial.some((c) => c.level === "blocker")).toBe(false)
  })

  it("freezes approved quotations for every role including manage_any", () => {
    expect(canEditQuotationAtStatus("draft", false)).toBe(true)
    expect(canEditQuotationAtStatus("draft", true)).toBe(true)
    expect(canEditQuotationAtStatus("approved", false)).toBe(false)
    expect(canEditQuotationAtStatus("approved", true)).toBe(false)
  })

  it("keeps 0 useEffect calls in new/updated Markdown and BOM UI components", () => {
    const files = [
      "components/quotation-description.tsx",
      "components/quotation-description-editor-client.tsx",
      "components/quotation-bom-selector.tsx",
      "components/funnel-products-panel.tsx",
    ]
    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8")
      expect(src, `${rel} must not call useEffect`).not.toMatch(/\buseEffect\(/)
    }
  })
})
