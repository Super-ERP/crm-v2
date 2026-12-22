import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock("@/components/command-palette", () => ({ usePermissions: () => ({ has: () => true }) }))
vi.mock("@/app/(app)/funnel/commit-setup-actions", () => ({
  getCommitSetup: vi.fn(),
  getStageAdvanceContext: vi.fn(),
  getStageMissingFieldsData: vi.fn(),
  searchAssignableProjectCodes: vi.fn(),
}))
vi.mock("@/app/(app)/funnel/actions", () => ({
  advanceStageAction: vi.fn(),
  canMoveStageDirectly: vi.fn(),
  updateOpportunity: vi.fn(),
}))
vi.mock("@/app/(app)/quotations/actions", () => ({ createQuotationRevision: vi.fn() }))
vi.mock("@/app/(app)/quotations/won-actions", () => ({
  getWonPreflightAction: vi.fn(),
  markQuotationWonAction: vi.fn(),
}))
vi.mock("@/app/(app)/funnel/clone-funnel-dialog", () => ({ CloneFunnelDialog: () => null }))

import { computeAdvanceSteps } from "@/app/(app)/funnel/stage-advance-dialog"
import { computeWonSteps, StepProgress } from "@/app/(app)/quotations/mark-won-dialog"

describe("computeAdvanceSteps", () => {
  it("skips already-satisfied steps and keeps target picker when not preselected", () => {
    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: false,
        hasMissingFields: false,
        commitRequired: false,
        showReason: false,
        wonMode: false,
      })
    ).toEqual(["target", "confirm"])
  })

  it("skips target on Kanban drop and goes straight to confirm when clean", () => {
    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: true,
        hasMissingFields: false,
        commitRequired: false,
        showReason: false,
        wonMode: false,
      })
    ).toEqual(["confirm"])
  })

  it("includes missing fields, project code, and payment plan for Commit without wasting a confirm click", () => {
    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: false,
        hasMissingFields: true,
        commitRequired: true,
        showReason: false,
        wonMode: false,
      })
    ).toEqual(["target", "missing", "project_code", "payment_plan"])

    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: true,
        hasMissingFields: false,
        commitRequired: true,
        showReason: true,
        wonMode: false,
      })
    ).toEqual(["project_code", "payment_plan", "confirm"])
  })

  it("routes Closed Won seamlessly into embedded MarkWonFlow with optional quote picker", () => {
    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: false,
        hasMissingFields: true,
        commitRequired: false,
        showReason: true,
        wonMode: true,
        needsQuotePicker: false,
      })
    ).toEqual(["target", "won"])

    expect(
      computeAdvanceSteps({
        hasPreselectedTarget: true,
        hasMissingFields: false,
        commitRequired: false,
        showReason: false,
        wonMode: true,
        needsQuotePicker: true,
      })
    ).toEqual(["won_quote", "won"])
  })
})

describe("computeWonSteps", () => {
  it("skips blockers and classification when unnecessary", () => {
    expect(
      computeWonSteps({ hasBlockers: false, funnelOnly: false, askClassification: false })
    ).toEqual(["acceptance", "confirm"])
  })

  it("includes blockers, acceptance, and classification in order when needed", () => {
    expect(
      computeWonSteps({ hasBlockers: true, funnelOnly: false, askClassification: true })
    ).toEqual(["blockers", "acceptance", "classification", "confirm"])
  })

  it("collapses to confirm only for funnel-only Won with no blockers or classification", () => {
    expect(
      computeWonSteps({ hasBlockers: false, funnelOnly: true, askClassification: false })
    ).toEqual(["confirm"])
  })
})

describe("StepProgress and zero-useEffect invariant", () => {
  it("hides the progress bar on single-step flows and renders it on multi-step flows", () => {
    expect(renderToStaticMarkup(createElement(StepProgress, { steps: [{ id: "only", label: "Confirm" }], activeIndex: 0 }))).toBe("")
    const html = renderToStaticMarkup(
      createElement(StepProgress, {
        steps: [
          { id: "a", label: "Stage" },
          { id: "b", label: "Details" },
          { id: "c", label: "Confirm" },
        ],
        activeIndex: 1,
      })
    )
    expect(html).toContain("Step 2 of 3")
    expect(html).toContain("Details")
  })

  it("keeps missing-stage-fields-form, stage-advance-dialog, and mark-won-dialog free of useEffect", () => {
    for (const rel of [
      "components/missing-stage-fields-form.tsx",
      "app/(app)/funnel/stage-advance-dialog.tsx",
      "app/(app)/quotations/mark-won-dialog.tsx",
    ]) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8")
      expect(source, `${rel} should not use useEffect`).not.toMatch(/\buseEffect\s*\(/)
    }
  })

  it("never nests MarkWonDialog inside StageAdvanceDialog", () => {
    const source = readFileSync(resolve(process.cwd(), "app/(app)/funnel/stage-advance-dialog.tsx"), "utf8")
    expect(source).not.toContain("<MarkWonDialog")
    expect(source).toContain("<MarkWonFlow")
  })
})
