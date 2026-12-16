import { isQuotationLapsed, lapsedQuotationBlocker } from "@/lib/quotation-role-rules"
import type { QuotationStatus } from "@/lib/quotation-transitions"

/**
 * Mark as Won (JIE-113): the pure checks behind the Mark as Won dialog and
 * service. A quotation becomes Won and its Funnel moves to Closed Won
 * together; Sales Admin / Admin may also backfill older deals.
 */

/**
 * The Won data a stage-approval request carries (JIE-113). Stored on
 * `stage_approval_requests.won_payload` and applied by decideApproval when the
 * Funnel's move to Closed Won is approved.
 */
export type RealisationKind = "full" | "partial" | "addendum"

export function realisationKindLabel(kind: string | null | undefined): string {
  switch (kind) {
    case "partial":
      return "Realised · Subsidiary"
    case "addendum":
      return "Realised · Addendum"
    case "full":
      return "Realised · Full"
    default:
      return "Realised"
  }
}

export type WonRequestPayload = {
  acceptedOn: string
  note: string
  attachmentId: string | null
  noProofReason: string | null
  lapsed: boolean
  validUntil: string | null
  previousStatus: QuotationStatus
  realisationKind?: RealisationKind
}

/** Shown when a quotation with a pending Won request is edited or changes status. */
export const PENDING_WON_LOCK_MESSAGE = "This quotation is Won — waiting for approval. Ask your manager to decide, or cancel the request first."

/** Statuses Mark as Won may start from (draft, approved and expired are Sales Admin only). */
export const WON_STARTABLE_STATUSES: readonly QuotationStatus[] = ["draft", "approved", "sent", "expired"]

/** Validate a user-entered acceptance date (YYYY-MM-DD). Returns an error or null. */
export function acceptanceDateError(date: string, today: string, quoteDate: string | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return "Enter the date the customer accepted."
  if (date > today) return "The acceptance date can’t be in the future."
  if (quoteDate && date < quoteDate) return `The acceptance date can’t be before the quotation date (${quoteDate}).`
  return null
}

/**
 * Backfill date: the Funnel's close date, falling back to today when it is
 * missing or in the future; never earlier than the quotation date.
 */
export function backfillAcceptanceDate(closeDate: string | null, quoteDate: string | null, today: string): string {
  let date = closeDate && closeDate <= today ? closeDate : today
  if (quoteDate && date < quoteDate && quoteDate <= today) date = quoteDate
  return date
}

export type BackfillAction = "accept" | "switch_primary" | "skip"

export function classifyBackfill(input: {
  primaryStatus: QuotationStatus | null
  acceptedOtherId: string | null
}): { action: BackfillAction; reason: string } {
  if (input.primaryStatus === "won") return { action: "skip", reason: "Already Won" }
  if (input.acceptedOtherId) return { action: "switch_primary", reason: "A Won quotation exists; make it primary" }
  if (!input.primaryStatus) return { action: "skip", reason: "No primary quotation — review first" }
  if (input.primaryStatus === "sent" || input.primaryStatus === "approved" || input.primaryStatus === "expired") return { action: "accept", reason: "Mark as Won" }
  if (input.primaryStatus === "draft") return { action: "skip", reason: "Draft — review first" }
  if (input.primaryStatus === "pending_approval") return { action: "skip", reason: "Waiting for approval — review first" }
  return { action: "skip", reason: `Primary quotation is ${input.primaryStatus} — review first` }
}

export type WonCheckCode =
  | "deleted" | "status" | "pending_approval" | "funnel_closed" | "currency_mismatch" | "lapsed" | "no_proof"
  | "other_won" | "existing_realised" | "zero_value" | "funnel_already_won" | "needs_approval" | "nature" | "project_code" | "account_code"
  | "stage_fields" | "relink" | "billing_mismatch" | "seed_milestone" | "replace_pending" | "date"
  | "becomes_primary" | "funnel_only" | "no_won_stage" | "stage_permission"
export type WonCheck = { code: WonCheckCode; level: "blocker" | "warning" | "info"; message: string }

export type WonCheckInput = {
  status: QuotationStatus
  deleted: boolean
  manageAny: boolean
  quoteDate: string | null
  validUntil: string | null
  today: string
  acceptedOn: string
  hasProof: boolean
  noProofReason: string | null
  funnelStatus: "open" | "won" | "lost" | "on_hold"
  otherWonQuoteNumber: string | null
  /** Existing Realised quotations on the same Funnel (excluding this one). */
  otherRealisedQuotes?: Array<{ id: string; quoteNumber: string; realisationKind: RealisationKind | null }>
  /** Chosen or inferred realisation mode for this quotation. */
  realisationKind?: RealisationKind
  /** Net total ex-tax equals RM 0.00 (Decision 3: zero payment milestones needed). */
  zeroValue?: boolean
  /** Primary quotation currency mismatches the parent Funnel currency. */
  currencyMismatch?: { quoteCurrency: string; funnelCurrency: string } | null
  /** Below 4a and the actor can't move the Funnel directly. */
  needsApproval: boolean
  missingNature: boolean
  missingProjectCode: boolean
  missingAccountCode: boolean
  /** Labels of required stage fields that are empty. */
  missingStageFields: string[]
  milestones: {
    count: number
    relinkable: number
    totalMatches: boolean
    /** The rows are planned against this other quotation and can't follow this one yet (a Won request on a Draft / Expired, non-Primary quotation). */
    plannedAgainst?: string | null
  }
  pendingRequestStageName: string | null
  /** Another quotation's pending Won request on this Funnel, which this Mark as Won replaces. */
  pendingWonQuoteNumber?: string | null
  /** A Won request makes this quotation the Primary one at request time. */
  becomesPrimaryQuoteNumber?: string | null
  /** The Funnel products follow this other (Primary) quotation and don't add up to this one. */
  productsFollowQuoteNumber?: string | null
  /** The Funnel's pipeline has no Closed Won stage to move to. */
  noWonStage?: boolean
  /** The actor lacks both `stage.advance` and `quotation.manage_any`, one of which moving (or requesting to move) the Funnel needs. */
  missingStageAdvance?: boolean
}

/** A Won quotation on an open Funnel: Mark as Won only closes the Funnel (idempotent on the quotation). */
export function isFunnelOnlyWon(status: QuotationStatus, funnelStatus: string): boolean {
  return status === "won" && funnelStatus === "open"
}

/** Whether the Mark as Won button should show at all. */
export function canSeeMarkAsWon(status: QuotationStatus, funnelStatus: string, manageAny: boolean, lapsed: boolean): boolean {
  if (funnelStatus !== "open" && funnelStatus !== "won") return false
  // Already Won on an open Funnel: Mark as Won again only closes the Funnel.
  if (status === "won") return funnelStatus === "open"
  if (manageAny) return WON_STARTABLE_STATUSES.includes(status)
  return status === "sent" && !lapsed
}

/** Everything the Mark as Won dialog should tell the user, blockers first, then warnings, then info. */
export function evaluateWonChecks(i: WonCheckInput): WonCheck[] {
  const checks: WonCheck[] = []
  const add = (level: WonCheck["level"], code: WonCheckCode, message: string) => checks.push({ code, level, message })
  // Won already recorded (date, proof, validity); only the Funnel still has to close.
  const funnelOnly = isFunnelOnlyWon(i.status, i.funnelStatus)

  if (i.deleted) add("blocker", "deleted", "This quotation has been deleted.")
  if (funnelOnly) { /* no quotation-side checks */ }
  else if (i.status === "won") add("blocker", "status", "This quotation is already Won.")
  else if (i.status === "pending_approval") add("blocker", "pending_approval", "This quotation is waiting for approval. Decide or recall the approval first.")
  else if (i.status === "rejected" || i.status === "void") add("blocker", "status", `A ${i.status} quotation can’t be marked as Won. Create a revision instead.`)
  else if (!i.manageAny && i.status !== "sent") add("blocker", "status", "Only a sent quotation can be marked as Won. Ask Sales Admin to mark this one.")
  else if (!WON_STARTABLE_STATUSES.includes(i.status)) add("blocker", "status", "This quotation can’t be marked as Won.")

  if (i.funnelStatus === "lost" || i.funnelStatus === "on_hold") {
    add("blocker", "funnel_closed", i.funnelStatus === "lost"
      ? "This Funnel is Closed Lost and can’t be reopened. Clone the Funnel, then duplicate this quotation into the clone."
      : "This Funnel is On Hold. Reopen the Funnel first.")
  }
  if (i.currencyMismatch) {
    add(
      "blocker",
      "currency_mismatch",
      `Quotation currency (${i.currencyMismatch.quoteCurrency}) must match the Funnel currency (${i.currencyMismatch.funnelCurrency}) before marking it as Won.`
    )
  }

  const dateError = funnelOnly ? null : acceptanceDateError(i.acceptedOn, i.today, i.quoteDate)
  if (dateError) add("blocker", "date", dateError)

  const lapsed = !funnelOnly && isQuotationLapsed(i.validUntil, i.today)
  const lapsedBlock = funnelOnly ? null : lapsedQuotationBlocker(i.validUntil, i.today, i.manageAny, "won")
  if (lapsedBlock) add("blocker", "lapsed", lapsedBlock)

  if (!funnelOnly && !i.hasProof && !(i.manageAny && i.noProofReason?.trim())) {
    add("blocker", "no_proof", i.manageAny
      ? "Attach the Proof of Purchase, or tick “No proof” and give a reason."
      : "Attach the customer’s Proof of Purchase (PO, signed quotation or acceptance email).")
  }

  const realisationKind = i.realisationKind ?? "full"
  const existingRealised = i.otherRealisedQuotes ?? (
    i.otherWonQuoteNumber ? [{ id: "", quoteNumber: i.otherWonQuoteNumber, realisationKind: "full" as const }] : []
  )
  if (existingRealised.length > 0 && !funnelOnly) {
    const names = existingRealised.map((q) => q.quoteNumber).join(", ")
    const hasFull = existingRealised.find((q) => (q.realisationKind ?? "full") === "full")
    if (realisationKind === "full") {
      add(
        "blocker",
        "existing_realised",
        `${names} is already Realised on this Funnel. Choose “Subsidiary / partial realisation” or “Additional scope (Addendum)”, or Undo Won on ${existingRealised[0].quoteNumber} first.`
      )
    } else if (realisationKind === "partial" && hasFull) {
      add(
        "warning",
        "existing_realised",
        `${hasFull.quoteNumber} is already marked Full Realised on this Funnel. Confirm this quotation is part of that Deal Scope (or Undo Won on ${hasFull.quoteNumber} if it was only an estimation).`
      )
    } else {
      add(
        "info",
        "existing_realised",
        `Joins existing Realised quotation${existingRealised.length > 1 ? "s" : ""}: ${names}.`
      )
    }
  } else if (realisationKind === "addendum" && !funnelOnly) {
    add("info", "existing_realised", "Adds this quotation’s line items to Deal Scope and grows the Funnel value.")
  }

  // Only an open Funnel moves; an already Closed Won one needs neither the stage nor the right.
  const funnelMoves = i.funnelStatus === "open"
  if (funnelMoves && i.noWonStage) add("blocker", "no_won_stage", "This Funnel’s pipeline has no Closed Won stage. Ask an administrator to add one.")
  if (funnelMoves && i.missingStageAdvance) {
    add("blocker", "stage_permission", "You don’t have permission to move Funnel stages, so you can’t close this Funnel. Ask Sales Admin to mark this quotation as Won.")
  }
  if (i.missingAccountCode) add("blocker", "account_code", "The Account has no Account Code. Ask Sales Admin to assign the Account Code.")
  if (i.missingStageFields.length > 0) {
    add("blocker", "stage_fields", `Fill in the required Funnel fields before Closed Won: ${i.missingStageFields.join(", ")}.`)
  }
  const allowZeroWithoutMilestones = !!i.zeroValue && i.milestones.count === 0
  if (
    !allowZeroWithoutMilestones &&
    !i.milestones.totalMatches &&
    (realisationKind === "addendum" ? i.funnelStatus === "open" : i.milestones.count > 0)
  ) {
    add("blocker", "billing_mismatch", i.milestones.plannedAgainst
      ? `Payment milestones are planned against ${i.milestones.plannedAgainst}. Adjust the milestones first.`
      : realisationKind === "addendum"
        ? "Plan the baseline payment milestones so they match Deal Scope before closing this open Funnel with an addendum."
        : "The billing schedule total doesn’t match Deal Scope. Adjust the payment milestones so they add up.")
  }
  if (realisationKind === "full" && i.productsFollowQuoteNumber) {
    add("blocker", "billing_mismatch", `Deal Scope follows ${i.productsFollowQuoteNumber} and doesn’t add up to this quotation. Adjust Deal Scope first.`)
  }

  if (lapsed && i.manageAny) {
    add("warning", "lapsed", `This quotation’s Valid Until date lapsed on ${i.validUntil}. Marking it as Won will be recorded in the audit log.`)
  }
  if (i.needsApproval && i.funnelStatus !== "won") {
    add("warning", "needs_approval", "This skips stage 4a, so your manager must approve. The quotation becomes Realised (Won) and the Funnel Closed Won together when approved.")
  }

  if (funnelOnly) add("info", "funnel_only", "This quotation is already Realised (Won). Marking it again only moves the Funnel to Closed Won.")
  if (i.funnelStatus === "won") add("info", "funnel_already_won", "The Funnel is already Closed Won; only this quotation is marked Realised.")
  if (i.becomesPrimaryQuoteNumber) add("info", "becomes_primary", `${i.becomesPrimaryQuoteNumber} becomes the Primary quotation now.`)
  if (i.missingNature) add("info", "nature", "Choose the Project Nature below. It is needed to close the Funnel.")
  if (i.missingProjectCode) add("info", "project_code", "Enter the Project Code below. It is needed to close the Funnel.")
  if (realisationKind === "full" && i.milestones.count > 0 && i.milestones.relinkable > 0 && i.milestones.totalMatches) {
    add("info", "relink", "Payment milestones will be re-linked to this quotation.")
  }
  if (i.zeroValue && i.milestones.count === 0) {
    add("info", "zero_value", "No payment milestones required for a zero-value quotation.")
  } else if (realisationKind === "addendum" && !i.zeroValue && !funnelOnly) {
    add("info", "seed_milestone", "Appends this quotation’s scope and a matching payment milestone to the Funnel.")
  } else if (i.milestones.count === 0 && i.funnelStatus !== "won") {
    // Ruling R17: a Funnel that is already Closed Won gets no default milestone for full/partial.
    add("info", "seed_milestone", "A single 100% milestone will be created. You can adjust it in Payment milestones.")
  }
  if (i.pendingRequestStageName) {
    add("info", "replace_pending", `The pending request to move this Funnel to ${i.pendingRequestStageName} will be replaced.`)
  }
  if (i.pendingWonQuoteNumber) {
    add("info", "replace_pending", `The pending Won request for ${i.pendingWonQuoteNumber} will be replaced.`)
  }
  return checks
}

export function hasWonBlocker(checks: WonCheck[]): boolean {
  return checks.some((c) => c.level === "blocker")
}

/**
 * Success toast title after Mark as Won. A Won request has not made the
 * quotation Won yet (ruling R14), so it says the request was sent.
 */
export function wonSuccessTitle(quoteNumber: string, outcome: "moved" | "approval_requested" | "already_won", approverName: string | null): string {
  if (outcome === "approval_requested") return `Won request sent for ${quoteNumber} · waiting for ${approverName ?? "your manager"} to approve`
  if (outcome === "already_won") return `${quoteNumber} is Won · the Funnel was already Closed Won`
  return `${quoteNumber} is Won · Funnel moved to Closed Won`
}

/**
 * Where a move to a Closed Won stage must go. A Funnel with a Primary quotation
 * that isn't Won closes through Mark as Won ("mark_won"); a Primary that is
 * already Won, a Funnel with no Primary, or no quotations at all keeps the
 * plain stage move (the billing gate already requires a Primary at 4A/Won).
 */
export function closedWonRoute(input: {
  targetKind: string
  primaryQuotationStatus: QuotationStatus | null
  hasQuotations: boolean
}): "mark_won" | "stage_move" | "already_won" {
  if (input.targetKind !== "WON") return "stage_move"
  if (input.primaryQuotationStatus === null) return "stage_move"
  return input.primaryQuotationStatus === "won" ? "already_won" : "mark_won"
}

/** Server error when a plain stage move to Closed Won is attempted past a live Primary quotation. */
export function wonStageMoveBlockedMessage(quoteNumber: string): string {
  return `Use Mark as Won on ${quoteNumber} to close this Funnel.`
}
