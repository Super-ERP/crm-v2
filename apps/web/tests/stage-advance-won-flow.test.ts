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

import { computeAdvanceSteps, nextLadderStage, partitionTargetStages } from "@/app/(app)/funnel/stage-advance-dialog"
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
    expect(html).toContain("2 / 3")
    expect(html).toContain("Details")
  })

  it("picks the immediate next ladder stage and partitions rollbacks cleanly", () => {
    const stages = [
      { id: "s0", code: "0e", name: "0e — Identified", kind: "OPEN", probability: "0", sortOrder: 0, requiresApprovalToEnter: false, requiredFields: [] },
      { id: "s1", code: "1d", name: "1d — Qualified", kind: "OPEN", probability: "25", sortOrder: 1, requiresApprovalToEnter: false, requiredFields: [] },
      { id: "s2", code: "2c", name: "2c — Proposal", kind: "OPEN", probability: "50", sortOrder: 2, requiresApprovalToEnter: false, requiredFields: [] },
      { id: "sw", code: "won", name: "Closed Won", kind: "WON", probability: "100", sortOrder: 3, requiresApprovalToEnter: false, requiredFields: [] },
      { id: "sl", code: "lost", name: "Closed Lost", kind: "LOST", probability: "0", sortOrder: 4, requiresApprovalToEnter: false, requiredFields: [] },
      { id: "sp", code: "KIV", name: "KIV — Keep In View", kind: "PARKED", probability: "0", sortOrder: 5, requiresApprovalToEnter: false, requiredFields: [] },
    ]
    expect(nextLadderStage(stages, "s1")?.id).toBe("s2")
    expect(nextLadderStage(stages, "s2")?.id).toBe("sw")
    expect(nextLadderStage(stages, "sw")).toBeNull()
    expect(nextLadderStage(stages, "sl")).toBeNull()
    const groups = partitionTargetStages(stages, "s1")
    expect(groups.nextStage?.id).toBe("s2")
    expect(groups.otherForward.map((s) => s.id)).toEqual(["sw"])
    expect(groups.closeOptions.map((s) => s.id)).toEqual(["sl", "sp"])
    expect(groups.rollbackStages.map((s) => s.id)).toEqual(["s0"])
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
