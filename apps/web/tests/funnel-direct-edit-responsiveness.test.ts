import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock("@/app/(app)/funnel/actions", () => ({ updateOpportunity: vi.fn() }))
vi.mock("@/app/(app)/_shared/lookup-actions", () => ({ searchCatalogProductsAction: vi.fn() }))
vi.mock("@/app/(app)/quotations/actions", () => ({ createQuotationRevision: vi.fn() }))
vi.mock("@/app/(app)/funnel/commit-setup-actions", () => ({ changeFunnelProjectCode: vi.fn() }))

import { applyFunnelPatch, type FunnelDetailData } from "@/app/(app)/funnel/[id]/funnel-detail-body"

function makeBaseFunnel(): FunnelDetailData {
  return {
    funnelId: "f-1",
    currentStageId: "s-1",
    stages: [],
    interactive: true,
    name: "Acme Deal",
    accountId: "a-1",
    accountName: "Acme Corp",
    container: {
      id: "opp-1",
      name: "Acme Pursuit",
      vision: null,
      pain: null,
      value: null,
      control: null,
      ownerContactId: null,
      ownerBudgetLimit: null,
      powerSponsorContactId: null,
      powerSponsorBudgetLimit: null,
      estimatedBudget: null,
      estimatedCloseDate: null,
    } as unknown as FunnelDetailData["container"],
    ownerName: "Sam",
    personId: null,
    personName: null,
    persons: [
      { id: "p-1", name: "Alice Tan", accountId: "a-1", designation: "VP", department: null },
    ],
    quotedAmount: "1000.00",
    estimatedAmount: "1000.00",
    recognizedPercent: null,
    currency: "MYR",
    currencies: ["MYR", "USD"],
    quoteNumber: null,
    status: "open",
    projectNatureName: null,
    projectNatureCodes: [],
    projectNatureCatalog: [
      { code: "L", name: "License" },
      { code: "M", name: "Maintenance" },
    ],
    funnelName: "Default",
    description: null,
    projectYear: null,
    awardDate: null,
    purchaseOrderNumber: null,
    contract: null,
    expectedCloseDate: null,
    procurementStage: null,
    negotiationDone: false,
    negotiationDate: null,
    expectedInvoiceMonth: null,
    expectedInvoiceYear: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    stageName: "3b — Negotiation",
    stageKind: "OPEN",
    stageProbability: "50",
    quotations: [],
    products: [],
    canCreateQuote: true,
    canEdit: true,
    contractYears: [],
    projectNatureNames: [],
    gate: {
      satisfied: {
        estimate: true,
        closeDate: false,
        contact: false,
        nature: false,
        quote: false,
        vision: false,
        objective: false,
        ownerContact: false,
        ownerBudgetLimit: false,
        oppEstimatedBudget: false,
        oppEstimatedCloseDate: false,
        value: false,
        powerSponsorContact: false,
        powerSponsorBudgetLimit: false,
        control: false,
        procurementStage: false,
        negotiationDone: false,
        negotiationDate: false,
        expectedInvoice: false,
        projectYear: false,
        awardDate: false,
        purchaseOrderNumber: false,
        contract: false,
      },
      labels: {},
    },
    customFieldDefs: [
      { key: "cf_text", label: "Notes", type: "text" },
      { key: "cf_flag", label: "Flag", type: "checkbox" },
    ],
    customValues: {},
    activity: [],
    documents: [],
    milestones: [],
  }
}

describe("applyFunnelPatch optimistic updates", () => {
  it("updates Award & Closing fields and gate readiness immediately and resets on clear", () => {
    const base = makeBaseFunnel()
    const updated = applyFunnelPatch(base, {
      awardDate: "2026-12-01",
      purchaseOrderNumber: "PO-1001",
      contract: "CTR-2026-01",
      projectYear: 2027,
    })

    expect(updated.awardDate).toBe("2026-12-01")
    expect(updated.purchaseOrderNumber).toBe("PO-1001")
    expect(updated.contract).toBe("CTR-2026-01")
    expect(updated.projectYear).toBe(2027)
    expect(updated.gate.satisfied.awardDate).toBe(true)
    expect(updated.gate.satisfied.purchaseOrderNumber).toBe(true)
    expect(updated.gate.satisfied.contract).toBe(true)
    expect(updated.gate.satisfied.projectYear).toBe(true)

    const cleared = applyFunnelPatch(updated, {
      purchaseOrderNumber: null,
      contract: "   ",
      projectYear: null,
    })
    expect(cleared.gate.satisfied.purchaseOrderNumber).toBe(false)
    expect(cleared.gate.satisfied.contract).toBe(false)
    expect(cleared.gate.satisfied.projectYear).toBe(false)
  })

  it("updates procurement, expected invoice, container, PPVVC, nature, contact, and custom fields", () => {
    const base = makeBaseFunnel()
    const partialInvoice = applyFunnelPatch(base, {
      expectedInvoiceMonth: "March",
    })
    expect(partialInvoice.gate.satisfied.expectedInvoice).toBe(false)

    const full = applyFunnelPatch(
      partialInvoice,
      {
        primaryPersonId: "p-1",
        projectNatures: ["L"],
        procurementStage: "RFQ",
        negotiationDone: true,
        negotiationDate: "2026-11-15",
        expectedInvoiceYear: 2027,
        vision: "Scale automation",
        pain: "Manual errors",
        value: "Save 10h/wk",
        control: "CFO sponsor",
        customFields: { cf_text: "Ready", cf_flag: "true" },
      },
      {
        ownerContactId: "p-1",
        ownerBudgetLimit: "50000",
        estimatedBudget: "80000",
        estimatedCloseDate: "2026-12-31",
        powerSponsorContactId: "p-1",
        powerSponsorBudgetLimit: "100000",
      }
    )

    expect(full.personId).toBe("p-1")
    expect(full.personName).toBe("Alice Tan")
    expect(full.projectNatureNames).toEqual(["License"])
    expect(full.projectNatureName).toBe("License")
    expect(full.gate.satisfied.contact).toBe(true)
    expect(full.gate.satisfied.nature).toBe(true)
    expect(full.gate.satisfied.procurementStage).toBe(true)
    expect(full.gate.satisfied.negotiationDone).toBe(true)
    expect(full.gate.satisfied.negotiationDate).toBe(true)
    expect(full.gate.satisfied.expectedInvoice).toBe(true)
    expect(full.gate.satisfied.vision).toBe(true)
    expect(full.gate.satisfied.objective).toBe(true)
    expect(full.gate.satisfied.value).toBe(true)
    expect(full.gate.satisfied.control).toBe(true)
    expect(full.gate.satisfied.ownerContact).toBe(true)
    expect(full.gate.satisfied.ownerBudgetLimit).toBe(true)
    expect(full.gate.satisfied.oppEstimatedBudget).toBe(true)
    expect(full.gate.satisfied.oppEstimatedCloseDate).toBe(true)
    expect(full.gate.satisfied.powerSponsorContact).toBe(true)
    expect(full.gate.satisfied.powerSponsorBudgetLimit).toBe(true)
    expect(full.gate.satisfied.cf_text).toBe(true)
    expect(full.gate.satisfied.cf_flag).toBe(true)
    expect(full.container?.vision).toBe("Scale automation")
    expect(full.container?.estimatedBudget).toBe("80000")
  })
})

describe("Funnel direct-edit responsiveness invariants", () => {
  it("never unmounts direct-edit inputs during background saves and avoids redundant router.refresh()", () => {
    const funnelBody = readFileSync(
      resolve(process.cwd(), "app/(app)/funnel/[id]/funnel-detail-body.tsx"),
      "utf8"
    )
    expect(funnelBody).not.toContain("quickSaving")
    expect(funnelBody).toContain("const canDirectEdit = props.canEdit")
    expect(funnelBody).toContain("saveQueueRef")

    const enqueueBlock = funnelBody.slice(
      funnelBody.indexOf("function enqueueDirectSave"),
      funnelBody.indexOf("const contactOptions = React.useMemo")
    )
    expect(enqueueBlock).not.toContain("router.refresh()")
  })

  it("keeps DraftField optimistic committed value across blur and runs hooks before early return", () => {
    const draftFields = readFileSync(
      resolve(process.cwd(), "components/draft-fields.tsx"),
      "utf8"
    )
    expect(draftFields).toContain("setCommitted({ value: next, baseProp: value })")
    expect(draftFields).toContain("committed && committed.baseProp === value ? committed.value : null")
    expect(draftFields.indexOf("useState")).toBeLessThan(draftFields.indexOf("if (!editing)"))
    expect(draftFields).toContain('resolved as { ok?: unknown }).ok === false')
  })

  it("skips unnecessary DB queries in updateOpportunity when unrelated fields change", () => {
    const actions = readFileSync(
      resolve(process.cwd(), "app/(app)/funnel/actions.ts"),
      "utf8"
    )
    expect(actions).toContain("if (input.estimatedAmount !== undefined || input.currency !== undefined)")
    expect(actions).toContain("if (resolvedCurrency !== existing.currency)")
    expect(actions).toContain("input.customFields === undefined")
  })

  it("keeps refactored CRM UI modules free of useEffect", () => {
    const zeroEffectFiles = [
      "app/(app)/funnel/[id]/funnel-detail-body.tsx",
      "components/draft-fields.tsx",
      "components/inline-field.tsx",
      "components/missing-stage-fields-form.tsx",
      "hooks/use-direct-record.ts",
      "components/phone-input.tsx",
      "components/location-fields.tsx",
      "app/(app)/accounts/[id]/account-type-badge.tsx",
      "app/(app)/accounts/[id]/account-detail-body.tsx",
      "app/(app)/leads/[id]/lead-detail-body.tsx",
      "app/(app)/persons/[id]/person-detail-body.tsx",
      "app/(app)/opportunities/[id]/opportunity-detail-body.tsx",
      "app/(app)/products/product-detail-body.tsx",
      "app/(app)/payment-milestones/payment-milestone-detail-body.tsx",
      "components/notification-bell.tsx",
      "app/(app)/funnel/stage-advance-dialog.tsx",
      "app/(app)/quotations/mark-won-dialog.tsx",
      "app/(app)/quotations/quotation-form.tsx",
      "app/(app)/funnel/funnels-board.tsx",
      "components/quotation-billing-schedule.tsx",
      "components/record-void-button.tsx",
      "components/saved-view-menu.tsx",
      "components/project-code-picker.tsx",
      "components/product-catalog-picker.tsx",
      "app/(app)/accounts/account-form.tsx",
      "app/(app)/persons/person-form.tsx",
      "app/(app)/products/product-form.tsx",
      "components/quotation-duplicate-dialog.tsx",
      "app/(app)/approvals/approvals-client.tsx",
      "app/(app)/approvals/lead-conversion-cards.tsx",
      "app/(app)/approvals/record-void-review.tsx",
      "app/(app)/leads/[id]/convert/convert-form.tsx",
      "app/(app)/_shared/project-code-panel.tsx",
      "app/(app)/funnel/opportunity-form.tsx",
      "components/attachments/attachment-upload.tsx",
      "components/quick-create-account.tsx",
      "components/quick-create-contact.tsx",
      "app/(app)/settings/billing/tax/tax-client.tsx",
      "app/(app)/settings/taxonomy/funnel-stages/funnel-stages-client.tsx",
      "hooks/use-app-query.ts",
      "hooks/use-conversion-duplicate-check.ts",
    ]
    for (const rel of zeroEffectFiles) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8")
      expect(source, `${rel} should not use useEffect`).not.toMatch(/\buseEffect\s*\(/)
    }
  })
})
