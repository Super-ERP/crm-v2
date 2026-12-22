import { describe, expect, it } from "vitest"
import { acceptanceDateError, backfillAcceptanceDate, canSeeMarkAsWon, classifyBackfill, evaluateWonChecks, hasWonBlocker, wonSuccessTitle, type WonCheckInput } from "@/lib/quotation-won"
import { lapsedQuotationBlocker } from "@/lib/quotation-role-rules"
import { businessToday } from "@/lib/dates"

describe("acceptanceDateError", () => {
  it("accepts dates between the quotation date and today, ignoring validity", () => {
    expect(acceptanceDateError("2025-12-20", "2026-11-25", "2025-11-01")).toBeNull()
  })
  it("rejects future, pre-quotation and malformed dates", () => {
    expect(acceptanceDateError("2026-11-26", "2026-11-25", null)).toMatch(/future/)
    expect(acceptanceDateError("2025-10-01", "2026-11-25", "2025-11-01")).toMatch(/before the quotation date/)
    expect(acceptanceDateError("", "2026-11-25", null)).not.toBeNull()
    expect(acceptanceDateError("2025-13-45", "2026-11-25", null)).not.toBeNull()
  })
})

describe("backfillAcceptanceDate", () => {
  const today = "2026-11-25"
  it("uses the funnel close date", () => expect(backfillAcceptanceDate("2026-01-10", "2025-12-01", today)).toBe("2026-01-10"))
  it("falls back to today when the close date is missing or in the future", () => {
    expect(backfillAcceptanceDate(null, null, today)).toBe(today)
    expect(backfillAcceptanceDate("2030-01-01", null, today)).toBe(today)
  })
  it("never goes before the quotation date", () => expect(backfillAcceptanceDate("2025-01-01", "2025-06-01", today)).toBe("2025-06-01"))
})

describe("classifyBackfill", () => {
  it("accepts approved and expired quotations", () => {
    for (const s of ["approved", "expired"] as const) expect(classifyBackfill({ hasWonQuotation: false, candidateStatus: s }).action).toBe("accept")
  })
  it("skips when another quotation is already Won", () => {
    expect(classifyBackfill({ hasWonQuotation: true, candidateStatus: "approved" }).action).toBe("skip")
    expect(classifyBackfill({ hasWonQuotation: true, candidateStatus: null }).action).toBe("skip")
  })
  it("skips drafts, missing and dead quotations for review", () => {
    for (const s of ["draft", "pending_approval", "rejected", "void", null] as const) expect(classifyBackfill({ hasWonQuotation: false, candidateStatus: s }).action).toBe("skip")
  })
})

function base(over: Partial<WonCheckInput> = {}): WonCheckInput {
  return {
    status: "approved", deleted: false, manageAny: false,
    quoteDate: "2026-11-01", validUntil: "2026-12-31", today: "2026-12-03", acceptedOn: "2026-12-03",
    hasProof: true, noProofReason: null,
    funnelStatus: "open", otherWonQuoteNumber: null, needsApproval: false,
    missingNature: false, missingProjectCode: false, missingAccountCode: false, missingStageFields: [],
    milestones: { count: 1, relinkable: 0, totalMatches: true },
    pendingRequestStageName: null,
    ...over,
  }
}
const find = (i: Partial<WonCheckInput>, code: string) => evaluateWonChecks(base(i)).find((c) => c.code === code)

describe("evaluateWonChecks", () => {
  it("has no checks for a clean approved quotation", () => expect(evaluateWonChecks(base())).toEqual([]))
  it("blocks a quotation superseded by a BOM update", () => {
    const c = find({ bomOutdated: true, newerQuoteNumber: "QM-2" }, "bom_outdated")
    expect(c?.level).toBe("blocker")
    expect(c?.message).toContain("QM-2")
  })
  it("blocks a salesperson past Valid Until", () => {
    const c = find({ validUntil: "2026-11-30" }, "lapsed")
    expect(c).toMatchObject({ level: "blocker", message: lapsedQuotationBlocker("2026-11-30", "2026-12-03", false, "won") })
    const w = find({ validUntil: "2026-11-30", manageAny: true }, "lapsed")
    expect(w?.level).toBe("warning")
    expect(w?.message).toContain("lapsed on 2026-11-30")
  })
  it("requires Proof of Purchase unless Sales Admin gives a reason", () => {
    expect(find({ hasProof: false }, "no_proof")?.level).toBe("blocker")
    expect(find({ hasProof: false, manageAny: true, noProofReason: null }, "no_proof")?.level).toBe("blocker")
    expect(find({ hasProof: false, manageAny: true, noProofReason: "Verbal PO, email lost" }, "no_proof")).toBeUndefined()
  })
  it("blocks another Full Realised quotation when an active Realised quotation exists, and allows partial/addendum", () => {
    const c = find({ otherWonQuoteNumber: "QM-12", realisationKind: "full" }, "existing_realised")
    expect(c?.level).toBe("blocker")
    expect(c?.message).toContain("QM-12")
    expect(c?.message).toContain("Subsidiary / partial")

    const partialInfo = find(
      { otherRealisedQuotes: [{ id: "q12", quoteNumber: "QM-12", realisationKind: "full" }], realisationKind: "partial" },
      "existing_realised"
    )
    expect(partialInfo?.level).toBe("warning")
    expect(partialInfo?.message).toContain("QM-12")

    const postWonInfo = find(
      {
        funnelStatus: "won",
        otherRealisedQuotes: [{ id: "q12", quoteNumber: "QM-12", realisationKind: "full" }],
        realisationKind: "partial",
      },
      "existing_realised"
    )
    expect(postWonInfo?.level).toBe("info")
    expect(postWonInfo?.message).toContain("QM-12")
    expect(postWonInfo?.message).toContain("stay untouched")
  })
  it("blocks Lost and On Hold funnels", () => {
    for (const funnelStatus of ["lost", "on_hold"] as const) {
      const c = find({ funnelStatus }, "funnel_closed")
      expect(c?.level).toBe("blocker")
      expect(c?.message).toContain(funnelStatus === "lost" ? "Clone the Funnel" : "Reopen the Funnel first")
    }
  })
  it("only lets Sales Admin start from Draft, Approved or Expired", () => {
    expect(find({ status: "draft" }, "status")?.level).toBe("blocker")
    expect(hasWonBlocker(evaluateWonChecks(base({ status: "draft", manageAny: true })))).toBe(false)
    expect(find({ status: "pending_approval", manageAny: true }, "pending_approval")?.message).toContain("Decide or recall the approval first")
    expect(find({ status: "won", manageAny: true, funnelStatus: "won" }, "status")?.level).toBe("blocker")
    expect(find({ deleted: true }, "deleted")?.level).toBe("blocker")
  })
  it("warns when manager approval is needed", () => {
    expect(find({ needsApproval: true }, "needs_approval")?.level).toBe("warning")
    expect(find({ needsApproval: true, funnelStatus: "won" }, "needs_approval")).toBeUndefined()
  })
  it("lists missing Closed Won entry requirements", () => {
    expect(find({ missingAccountCode: true }, "account_code")).toMatchObject({ level: "blocker" })
    expect(find({ missingAccountCode: true }, "account_code")?.message).toContain("Ask Sales Admin to assign the Account Code")
    const f = find({ missingStageFields: ["Vision"] }, "stage_fields")
    expect(f?.level).toBe("blocker")
    expect(f?.message).toContain("Vision")
    expect(find({ missingNature: true }, "nature")?.level).toBe("info")
    expect(find({ missingProjectCode: true }, "project_code")?.level).toBe("info")
  })
  it("blocks a mismatched billing schedule and notes relink and seeding", () => {
    expect(find({ milestones: { count: 2, relinkable: 2, totalMatches: false } }, "billing_mismatch")?.level).toBe("blocker")
    expect(find({ milestones: { count: 2, relinkable: 2, totalMatches: true } }, "relink")?.level).toBe("info")
    expect(find({ milestones: { count: 0, relinkable: 0, totalMatches: true } }, "seed_milestone")?.level).toBe("info")
  })
  it("requires baseline milestone alignment before closing an open Funnel with an addendum, while allowing already-Won Funnels", () => {
    const openBlocker = find(
      { funnelStatus: "open", realisationKind: "addendum", milestones: { count: 0, relinkable: 0, totalMatches: false } },
      "billing_mismatch"
    )
    expect(openBlocker?.level).toBe("blocker")
    expect(openBlocker?.message).toContain("baseline payment milestones")

    expect(
      find(
        { funnelStatus: "won", realisationKind: "addendum", milestones: { count: 0, relinkable: 0, totalMatches: false } },
        "billing_mismatch"
      )
    ).toBeUndefined()
  })
  it("seeds no milestone on a Funnel that is already Closed Won (R17)", () => {
    expect(find({ funnelStatus: "won", milestones: { count: 0, relinkable: 0, totalMatches: true } }, "seed_milestone")).toBeUndefined()
  })
  it("notes an already Closed Won funnel and a pending request", () => {
    expect(find({ funnelStatus: "won" }, "funnel_already_won")?.level).toBe("info")
    const p = find({ pendingRequestStageName: "4b" }, "replace_pending")
    expect(p?.level).toBe("info")
    expect(p?.message).toContain("4b")
  })
  it("names the quotation whose pending Won request will be replaced", () => {
    const p = find({ pendingWonQuoteNumber: "QM-1" }, "replace_pending")
    expect(p).toEqual({ code: "replace_pending", level: "info", message: "The pending Won request for QM-1 will be replaced." })
  })
  it("lets a Won quotation on an open Funnel close the Funnel without re-recording the Won", () => {
    const checks = evaluateWonChecks(base({ status: "won", hasProof: false, acceptedOn: "", validUntil: "2026-01-01" }))
    expect(hasWonBlocker(checks)).toBe(false)
    expect(checks.map((c) => c.code)).toEqual(["funnel_only"])
    // Funnel-side requirements still apply.
    expect(find({ status: "won", missingAccountCode: true }, "account_code")?.level).toBe("blocker")
    expect(find({ status: "won", needsApproval: true }, "needs_approval")?.level).toBe("warning")
  })
  it("names the cause when a Won request can't take over the milestones", () => {
    const m = find({ milestones: { count: 1, relinkable: 1, totalMatches: false, plannedAgainst: "QM-7" } }, "billing_mismatch")
    expect(m).toMatchObject({ level: "blocker", message: "Payment milestones are planned against QM-7. Adjust the milestones first." })
  })
  it("blocks when the pipeline has no Closed Won stage", () => {
    const c = find({ noWonStage: true }, "no_won_stage")
    expect(c).toMatchObject({ level: "blocker", message: "This Funnel’s pipeline has no Closed Won stage. Ask an administrator to add one." })
    // An already Closed Won Funnel does not move, so the stage is not needed.
    expect(find({ noWonStage: true, funnelStatus: "won" }, "no_won_stage")).toBeUndefined()
  })
  it("blocks an actor who can't move Funnel stages when the Funnel has to move", () => {
    const c = find({ missingStageAdvance: true }, "stage_permission")
    expect(c?.level).toBe("blocker")
    expect(c?.message).toContain("permission to move Funnel stages")
    // Sales Admin can act (quotation.manage_any stands in for stage.advance, R16).
    expect(c?.message).toContain("Ask Sales Admin to mark this quotation as Won.")
    expect(find({ missingStageAdvance: true, needsApproval: true }, "stage_permission")?.level).toBe("blocker")
    expect(find({ missingStageAdvance: true, funnelStatus: "won" }, "stage_permission")).toBeUndefined()
  })
  it("rejects bad dates", () => {
    const c = find({ acceptedOn: "2026-12-04" }, "date")
    expect(c).toMatchObject({ level: "blocker", message: acceptanceDateError("2026-12-04", "2026-12-03", "2026-11-01") })
  })
  it("orders blockers, then warnings, then info", () => {
    const levels = evaluateWonChecks(base({ hasProof: false, needsApproval: true, missingNature: true })).map((c) => c.level)
    expect(levels).toEqual(["blocker", "warning", "info"])
  })
  it("blocks when quotation currency mismatches funnel currency", () => {
    const c = find({ currencyMismatch: { quoteCurrency: "USD", funnelCurrency: "MYR" } }, "currency_mismatch")
    expect(c).toMatchObject({
      level: "blocker",
      message: "Quotation currency (USD) must match the Funnel currency (MYR) before marking it as Won.",
    })
  })
})

describe("businessToday MYT boundary", () => {
  it("resolves Asia/Kuala_Lumpur calendar date across UTC midnight boundary", () => {
    expect(businessToday(new Date("2026-12-07T15:59:59Z"), "Asia/Kuala_Lumpur")).toBe("2026-12-07")
    expect(businessToday(new Date("2026-12-07T16:30:00Z"), "Asia/Kuala_Lumpur")).toBe("2026-12-08")
  })
})

describe("canSeeMarkAsWon", () => {
  it("shows a salesperson approved, not lapsed, non-superseded quotations", () => {
    expect(canSeeMarkAsWon("approved", "open", false, false)).toBe(true)
    expect(canSeeMarkAsWon("approved", "open", false, true)).toBe(false)
    expect(canSeeMarkAsWon("approved", "open", false, false, true)).toBe(false)
    expect(canSeeMarkAsWon("draft", "open", false, false)).toBe(false)
  })
  it("shows Sales Admin draft, approved and expired (unless superseded)", () => {
    for (const s of ["draft", "approved", "expired"] as const) expect(canSeeMarkAsWon(s, "open", true, true)).toBe(true)
    expect(canSeeMarkAsWon("approved", "open", true, false, true)).toBe(false)
  })
  it("shows a Won quotation on an open Funnel to anyone, so the Funnel can close", () => {
    expect(canSeeMarkAsWon("won", "open", false, true)).toBe(true)
    expect(canSeeMarkAsWon("won", "open", true, false)).toBe(true)
    expect(canSeeMarkAsWon("won", "won", true, false)).toBe(false)
    expect(canSeeMarkAsWon("won", "won", false, false)).toBe(false)
  })
  it("hides it for finished quotations and closed funnels", () => {
    for (const s of ["rejected", "void"] as const) expect(canSeeMarkAsWon(s, "open", true, false)).toBe(false)
    for (const f of ["lost", "on_hold"]) expect(canSeeMarkAsWon("approved", f, true, false)).toBe(false)
  })
})

describe("wonSuccessTitle", () => {
  it("says a Won request was sent, not that the quotation is Won (R14)", () => {
    expect(wonSuccessTitle("QM-1", "approval_requested", "Ann")).toBe("Won request sent for QM-1 · waiting for Ann to approve")
    expect(wonSuccessTitle("QM-1", "approval_requested", null)).toBe("Won request sent for QM-1 · waiting for your manager to approve")
  })
  it("keeps the moved and already Closed Won titles", () => {
    expect(wonSuccessTitle("QM-1", "moved", null)).toBe("QM-1 is Won · Funnel moved to Closed Won")
    expect(wonSuccessTitle("QM-1", "already_won", null)).toBe("QM-1 is Won · the Funnel was already Closed Won")
  })
})
