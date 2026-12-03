import { isQuotationLapsed, lapsedQuotationBlocker } from "@/lib/quotation-role-rules"
import type { QuotationStatus } from "@/lib/quotation-transitions"

/**
 * Recorded acceptance: an Owner / Admin / Sales Admin records that the
 * customer accepted a quotation, skipping the approval and send steps and
 * ignoring the validity date (the note is the record of why). Used one at a
 * time on the quotation page and in bulk to backfill Won Funnels.
 */

/**
 * The Won data a stage-approval request carries (JIE-113). Stored on
 * `stage_approval_requests.won_payload` and applied by decideApproval when the
 * Funnel's move to Closed Won is approved.
 */
export type WonRequestPayload = {
  acceptedOn: string
  note: string
  attachmentId: string | null
  noProofReason: string | null
  lapsed: boolean
  validUntil: string | null
  previousStatus: QuotationStatus
}

/** Statuses Mark as Won may start from (draft, approved and expired are Sales Admin only). */
export const WON_STARTABLE_STATUSES: readonly QuotationStatus[] = ["draft", "approved", "sent", "expired"]

export function recordAcceptanceBlocker(input: {
  status: QuotationStatus
  deleted: boolean
  funnelStatus: string
  otherAcceptedQuoteNumber: string | null
}): string | null {
  if (input.deleted) return "This quotation has been deleted."
  if (input.status === "won") return "This quotation is already accepted."
  if (input.status === "pending_approval") return "This quotation is waiting for approval. Decide or recall the approval first."
  if (input.status === "rejected" || input.status === "void") return `A ${input.status} quotation can’t be accepted. Create a revision instead.`
  if (!WON_STARTABLE_STATUSES.includes(input.status)) return "This quotation can’t be accepted."
  if (input.funnelStatus !== "open" && input.funnelStatus !== "won") return "Acceptance can only be recorded on an open or Closed Won Funnel."
  if (input.otherAcceptedQuoteNumber) return `${input.otherAcceptedQuoteNumber} is already the accepted quotation for this Funnel. Undo that acceptance first.`
  return null
}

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
  if (input.primaryStatus === "won") return { action: "skip", reason: "Already accepted" }
  if (input.acceptedOtherId) return { action: "switch_primary", reason: "An accepted quotation exists; make it primary" }
  if (!input.primaryStatus) return { action: "skip", reason: "No primary quotation — review first" }
  if (input.primaryStatus === "sent" || input.primaryStatus === "approved" || input.primaryStatus === "expired") return { action: "accept", reason: "Record acceptance" }
  if (input.primaryStatus === "draft") return { action: "skip", reason: "Draft — review first" }
  if (input.primaryStatus === "pending_approval") return { action: "skip", reason: "Waiting for approval — review first" }
  return { action: "skip", reason: `Primary quotation is ${input.primaryStatus} — review first` }
}

export type WonCheckCode =
  | "deleted" | "status" | "pending_approval" | "funnel_closed" | "lapsed" | "no_proof"
  | "other_won" | "funnel_already_won" | "needs_approval" | "nature" | "project_code" | "account_code"
  | "stage_fields" | "relink" | "billing_mismatch" | "seed_milestone" | "replace_pending" | "date"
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
  /** Below 4a and the actor can't move the Funnel directly. */
  needsApproval: boolean
  missingNature: boolean
  missingProjectCode: boolean
  missingAccountCode: boolean
  /** Labels of required stage fields that are empty. */
  missingStageFields: string[]
  milestones: { count: number; relinkable: number; totalMatches: boolean }
  pendingRequestStageName: string | null
}

/** Whether the Mark as Won button should show at all. */
export function canSeeMarkAsWon(status: QuotationStatus, funnelStatus: string, manageAny: boolean, lapsed: boolean): boolean {
  if (funnelStatus !== "open" && funnelStatus !== "won") return false
  if (manageAny) return WON_STARTABLE_STATUSES.includes(status)
  return status === "sent" && !lapsed
}

/** Everything the Mark as Won dialog should tell the user, blockers first, then warnings, then info. */
export function evaluateWonChecks(i: WonCheckInput): WonCheck[] {
  const checks: WonCheck[] = []
  const add = (level: WonCheck["level"], code: WonCheckCode, message: string) => checks.push({ code, level, message })

  if (i.deleted) add("blocker", "deleted", "This quotation has been deleted.")
  if (i.status === "won") add("blocker", "status", "This quotation is already Won.")
  else if (i.status === "pending_approval") add("blocker", "pending_approval", "This quotation is waiting for approval. Decide or recall the approval first.")
  else if (i.status === "rejected" || i.status === "void") add("blocker", "status", `A ${i.status} quotation can’t be marked as Won. Create a revision instead.`)
  else if (!i.manageAny && i.status !== "sent") add("blocker", "status", "Only a sent quotation can be marked as Won. Ask Sales Admin to mark this one.")
  else if (!WON_STARTABLE_STATUSES.includes(i.status)) add("blocker", "status", "This quotation can’t be marked as Won.")

  if (i.funnelStatus === "lost" || i.funnelStatus === "on_hold") {
    add("blocker", "funnel_closed", `This Funnel is ${i.funnelStatus === "lost" ? "Closed Lost" : "On Hold"}. Reopen the Funnel first.`)
  }

  const dateError = acceptanceDateError(i.acceptedOn, i.today, i.quoteDate)
  if (dateError) add("blocker", "date", dateError)

  const lapsed = isQuotationLapsed(i.validUntil, i.today)
  const lapsedBlock = lapsedQuotationBlocker(i.validUntil, i.today, i.manageAny, "won")
  if (lapsedBlock) add("blocker", "lapsed", lapsedBlock)

  if (!i.hasProof && !(i.manageAny && i.noProofReason?.trim())) {
    add("blocker", "no_proof", i.manageAny
      ? "Attach the Proof of Purchase, or tick “No proof” and give a reason."
      : "Attach the customer’s Proof of Purchase (PO, signed quotation or acceptance email).")
  }

  if (i.otherWonQuoteNumber) {
    add("blocker", "other_won", `${i.otherWonQuoteNumber} is already Won for this Funnel. A VO or extra PO needs a new Funnel.`)
  }

  if (i.missingAccountCode) add("blocker", "account_code", "The Account has no Account Code. Ask Sales Admin to assign the Account Code.")
  if (i.missingStageFields.length > 0) {
    add("blocker", "stage_fields", `Fill in the required Funnel fields before Closed Won: ${i.missingStageFields.join(", ")}.`)
  }
  if (i.milestones.count > 0 && !i.milestones.totalMatches) {
    add("blocker", "billing_mismatch", "The billing schedule total doesn’t match this quotation. Adjust the payment milestones so they add up.")
  }

  if (lapsed && i.manageAny) {
    add("warning", "lapsed", `This quotation’s Valid Until date lapsed on ${i.validUntil}. Marking it as Won will be recorded in the audit log.`)
  }
  if (i.needsApproval && i.funnelStatus !== "won") {
    add("warning", "needs_approval", "This skips stage 4a, so your manager must approve. The quotation becomes Won and the Funnel Closed Won together when approved.")
  }

  if (i.funnelStatus === "won") add("info", "funnel_already_won", "The Funnel is already Closed Won; only the quotation changes.")
  if (i.missingNature) add("info", "nature", "Choose the Project Nature below. It is needed to close the Funnel.")
  if (i.missingProjectCode) add("info", "project_code", "Enter the Project Code below. It is needed to close the Funnel.")
  if (i.milestones.count > 0 && i.milestones.relinkable > 0 && i.milestones.totalMatches) {
    add("info", "relink", "Payment milestones will be re-linked to this quotation.")
  }
  if (i.milestones.count === 0) {
    add("info", "seed_milestone", "A single 100% milestone will be created. You can adjust it in Payment milestones.")
  }
  if (i.pendingRequestStageName) {
    add("info", "replace_pending", `The pending request to move this Funnel to ${i.pendingRequestStageName} will be replaced.`)
  }
  return checks
}

export function hasWonBlocker(checks: WonCheck[]): boolean {
  return checks.some((c) => c.level === "blocker")
}
