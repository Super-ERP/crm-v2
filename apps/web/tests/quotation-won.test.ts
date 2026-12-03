import { describe, expect, it } from "vitest"
import { acceptanceDateError, backfillAcceptanceDate, canSeeMarkAsWon, classifyBackfill, evaluateWonChecks, hasWonBlocker, recordAcceptanceBlocker, type WonCheckInput } from "@/lib/quotation-won"
import { lapsedQuotationBlocker } from "@/lib/quotation-role-rules"

const recordBase = { deleted: false, funnelStatus: "won", otherAcceptedQuoteNumber: null }

describe("recordAcceptanceBlocker", () => {
  it("allows draft, approved, sent and expired quotations on open or won funnels", () => {
    for (const status of ["draft", "approved", "sent", "expired"] as const) {
      expect(recordAcceptanceBlocker({ ...recordBase, status })).toBeNull()
      expect(recordAcceptanceBlocker({ ...recordBase, status, funnelStatus: "open" })).toBeNull()
    }
  })
  it("blocks terminal, pending and already-accepted quotations", () => {
    for (const status of ["won", "pending_approval", "rejected", "void"] as const) expect(recordAcceptanceBlocker({ ...recordBase, status })).not.toBeNull()
  })
  it("blocks lost or parked funnels, deleted quotations and a second accepted quotation", () => {
    expect(recordAcceptanceBlocker({ ...recordBase, status: "sent", funnelStatus: "lost" })).toMatch(/open or Closed Won/)
    expect(recordAcceptanceBlocker({ ...recordBase, status: "sent", funnelStatus: "on_hold" })).toMatch(/open or Closed Won/)
    expect(recordAcceptanceBlocker({ ...recordBase, status: "sent", deleted: true })).toMatch(/deleted/)
    expect(recordAcceptanceBlocker({ ...recordBase, status: "sent", otherAcceptedQuoteNumber: "Q1-1" })).toMatch(/Q1-1/)
  })
})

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
  it("accepts sent, approved and expired primaries", () => {
    for (const s of ["sent", "approved", "expired"] as const) expect(classifyBackfill({ primaryStatus: s, acceptedOtherId: null }).action).toBe("accept")
  })
  it("switches primary when another quotation is already accepted", () => {
    expect(classifyBackfill({ primaryStatus: "sent", acceptedOtherId: "x" }).action).toBe("switch_primary")
    expect(classifyBackfill({ primaryStatus: null, acceptedOtherId: "x" }).action).toBe("switch_primary")
  })
  it("skips drafts, missing primaries and dead quotations for review", () => {
    for (const s of ["draft", "pending_approval", "rejected", "void", null] as const) expect(classifyBackfill({ primaryStatus: s, acceptedOtherId: null }).action).toBe("skip")
  })
})

function base(over: Partial<WonCheckInput> = {}): WonCheckInput {
  return {
    status: "sent", deleted: false, manageAny: false,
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
  it("has no checks for a clean sent quotation", () => expect(evaluateWonChecks(base())).toEqual([]))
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
  it("blocks a second Won quotation and points to a new Funnel", () => {
    const c = find({ otherWonQuoteNumber: "QM-12" }, "other_won")
    expect(c?.level).toBe("blocker")
    expect(c?.message).toContain("QM-12 is already Won for this Funnel")
    expect(c?.message).toContain("new Funnel")
  })
  it("blocks Lost and On Hold funnels", () => {
    for (const funnelStatus of ["lost", "on_hold"] as const) {
      const c = find({ funnelStatus }, "funnel_closed")
      expect(c?.level).toBe("blocker")
      expect(c?.message).toContain("Reopen the Funnel first")
    }
  })
  it("only lets Sales Admin start from Draft, Approved or Expired", () => {
    expect(find({ status: "draft" }, "status")?.level).toBe("blocker")
    expect(hasWonBlocker(evaluateWonChecks(base({ status: "draft", manageAny: true })))).toBe(false)
    expect(find({ status: "pending_approval", manageAny: true }, "pending_approval")?.message).toContain("Decide or recall the approval first")
    expect(find({ status: "won", manageAny: true }, "status")?.level).toBe("blocker")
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
  it("notes an already Closed Won funnel and a pending request", () => {
    expect(find({ funnelStatus: "won" }, "funnel_already_won")?.level).toBe("info")
    const p = find({ pendingRequestStageName: "4b" }, "replace_pending")
    expect(p?.level).toBe("info")
    expect(p?.message).toContain("4b")
  })
  it("rejects bad dates", () => {
    const c = find({ acceptedOn: "2026-12-04" }, "date")
    expect(c).toMatchObject({ level: "blocker", message: acceptanceDateError("2026-12-04", "2026-12-03", "2026-11-01") })
  })
  it("orders blockers, then warnings, then info", () => {
    const levels = evaluateWonChecks(base({ hasProof: false, needsApproval: true, missingNature: true })).map((c) => c.level)
    expect(levels).toEqual(["blocker", "warning", "info"])
  })
})

describe("canSeeMarkAsWon", () => {
  it("shows a salesperson sent, not lapsed quotations", () => {
    expect(canSeeMarkAsWon("sent", "open", false, false)).toBe(true)
    expect(canSeeMarkAsWon("sent", "open", false, true)).toBe(false)
    expect(canSeeMarkAsWon("draft", "open", false, false)).toBe(false)
  })
  it("shows Sales Admin draft, approved, sent and expired", () => {
    for (const s of ["draft", "approved", "sent", "expired"] as const) expect(canSeeMarkAsWon(s, "open", true, true)).toBe(true)
  })
  it("hides it for finished quotations and closed funnels", () => {
    for (const s of ["won", "rejected", "void"] as const) expect(canSeeMarkAsWon(s, "open", true, false)).toBe(false)
    for (const f of ["lost", "on_hold"]) expect(canSeeMarkAsWon("sent", f, true, false)).toBe(false)
  })
})
