import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { OpportunityAnalysis } from "@/components/opportunity-analysis"
import { REQUIRABLE_FIELD_KEYS } from "@/lib/stage-gate"
import type { OpportunityContainerDetail } from "@/app/(app)/opportunities/actions"

const baseOpp = {
  id: "opp-1",
  currency: "MYR",
  control: "Exec sign-off pending",
  pain: "Manual reporting",
  vision: "Automated close",
  value: "Save 12h/wk",
  ownerContactId: "p-owner",
  ownerBudgetLimit: "50000",
  powerSponsorContactId: "p-ps",
  powerSponsorBudgetLimit: "100000",
  estimatedBudget: "80000",
  estimatedCloseDate: "2026-12-31",
} as unknown as OpportunityContainerDetail["opportunity"]

describe("OpportunityAnalysis completeness", () => {
  it("renders Control under 5-C: Control in both read and edit modes", () => {
    const readHtml = renderToStaticMarkup(
      createElement(OpportunityAnalysis, {
        opportunity: baseOpp,
        contactOptions: [],
        canEdit: false,
        onSave: vi.fn(),
      })
    )
    expect(readHtml).toContain("5-C: Control")
    expect(readHtml).toContain("Exec sign-off pending")
    expect(readHtml).not.toContain("Opportunity Owner Contact")

    const editHtml = renderToStaticMarkup(
      createElement(OpportunityAnalysis, {
        opportunity: baseOpp,
        contactOptions: [],
        canEdit: true,
        onSave: vi.fn(),
      })
    )
    expect(editHtml).toContain('aria-label="Edit control"')
    expect(editHtml).toContain("Exec sign-off pending")
  })

  it("renders Opportunity Owner section and header controls when requested", () => {
    const readHtml = renderToStaticMarkup(
      createElement(OpportunityAnalysis, {
        opportunity: baseOpp,
        ownerContact: { id: "p-owner", name: "Alice Tan", designation: "VP Finance" },
        ownerContactCanView: true,
        showOpportunityOwner: true,
        headerNotice: "Shared with parent Opportunity",
        headerActions: createElement("button", { type: "button" }, "Edit"),
        contactOptions: [{ value: "p-owner", label: "Alice Tan" }],
        canEdit: false,
        onSave: vi.fn(),
      })
    )
    expect(readHtml).toContain("Shared with parent Opportunity")
    expect(readHtml).toContain(">Edit</button>")
    expect(readHtml).toContain("Opportunity Owner Contact")
    expect(readHtml).toContain("Alice Tan")
    expect(readHtml).toContain("VP Finance")
    expect(readHtml).toContain("Opportunity Owner Budget Limit")
    expect(readHtml).toMatch(/RM[\s\u00a0]50,000\.00/)

    const editHtml = renderToStaticMarkup(
      createElement(OpportunityAnalysis, {
        opportunity: baseOpp,
        showOpportunityOwner: true,
        contactOptions: [{ value: "p-owner", label: "Alice Tan" }],
        canEdit: true,
        onSave: vi.fn(),
      })
    )
    expect(editHtml).toContain('aria-label="Opportunity owner contact"')
    expect(editHtml).toContain('aria-label="Edit opportunity owner budget limit"')
  })
})

describe("Funnel stage-gate permanent field homes", () => {
  it("gives every preset stage-gate field a permanent home outside stageField()", () => {
    const funnelBody = readFileSync(
      resolve(process.cwd(), "app/(app)/funnel/[id]/funnel-detail-body.tsx"),
      "utf8"
    )
    const analysisSource = readFileSync(
      resolve(process.cwd(), "components/opportunity-analysis.tsx"),
      "utf8"
    )
    const outsideStageField =
      funnelBody.slice(0, funnelBody.indexOf("function stageField(")) +
      funnelBody.slice(funnelBody.indexOf("const realisedTotalValue"))

    const homeChecks: Record<(typeof REQUIRABLE_FIELD_KEYS)[number], boolean> = {
      estimate: outsideStageField.includes("Estimated value (excl. tax)"),
      closeDate: outsideStageField.includes("Expected close"),
      contact: outsideStageField.includes('label="Contact"'),
      nature: outsideStageField.includes('label="Project nature(s)"'),
      quote: outsideStageField.includes("Quotations"),
      vision: analysisSource.includes("o.vision"),
      objective: analysisSource.includes("o.pain"),
      ownerContact: analysisSource.includes("o.ownerContactId"),
      ownerBudgetLimit: analysisSource.includes("o.ownerBudgetLimit"),
      oppEstimatedBudget: analysisSource.includes("o.estimatedBudget"),
      oppEstimatedCloseDate: analysisSource.includes("o.estimatedCloseDate"),
      value: analysisSource.includes("o.value"),
      powerSponsorContact: analysisSource.includes("o.powerSponsorContactId"),
      powerSponsorBudgetLimit: analysisSource.includes("o.powerSponsorBudgetLimit"),
      control: analysisSource.includes("o.control"),
      procurementStage: outsideStageField.includes('label="Procurement Process Stage"'),
      negotiationDone: outsideStageField.includes('label="Negotiation Done?"'),
      negotiationDate: outsideStageField.includes('label="Negotiation Date"'),
      expectedInvoice: outsideStageField.includes("Expected Invoice"),
      projectYear: outsideStageField.includes('label="Project / License Year"'),
      awardDate: outsideStageField.includes('label="Award Date"'),
      purchaseOrderNumber: outsideStageField.includes('label="Purchase Order Number"'),
      contract: outsideStageField.includes('label="Contract"'),
    }

    for (const key of REQUIRABLE_FIELD_KEYS) {
      expect(homeChecks[key], `Missing permanent home for stage-gate key "${key}"`).toBe(true)
    }
    expect(outsideStageField).toContain("Award &amp; Closing")
    expect(funnelBody).toContain("showOpportunityOwner")
  })
})
