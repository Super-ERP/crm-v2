export const PAYMENT_MILESTONE_STATUSES = ["pending_invoicing", "invoiced"] as const

export type PaymentMilestoneStatus = (typeof PAYMENT_MILESTONE_STATUSES)[number]

export function canTransitionPaymentMilestone(
  from: PaymentMilestoneStatus,
  to: PaymentMilestoneStatus
): boolean {
  return from === to || (from === "pending_invoicing" && to === "invoiced")
}

/** Escape hatch for billing/finance reversal holders when no live finance document is linked. */
export function canRevertInvoicedMilestone(input: {
  status: string
  hasActiveFinanceDocs: boolean
  canReverse: boolean
}): boolean {
  return input.status === "invoiced" && !input.hasActiveFinanceDocs && input.canReverse
}

/** Eligibility is separate from invoicing state; rollback never rewrites history. */
export function isPaymentMilestoneEligible(input: {
  stageCode: string | null | undefined
  stageKind: string | null | undefined
  funnelStatus: string | null | undefined
  quotationStatus: string | null | undefined
}): boolean {
  if (input.funnelStatus === "won" && input.stageKind === "WON") return true
  return input.quotationStatus === "won" &&
    (input.funnelStatus === "open" || input.funnelStatus === "won") &&
    (input.stageKind === "WON" || (input.stageKind === "OPEN" && input.stageCode === "4a"))
}

/**
 * Billing stage shown to users (JIE-115): the 100% schedule is planned at 4a
 * for forecasting, but only becomes invoiceable once its quotation is won.
 * Derived, never stored, so it always follows the quotation and Funnel.
 */
export const MILESTONE_PHASES = ["planned", "ready", "invoiced"] as const
export type MilestonePhase = (typeof MILESTONE_PHASES)[number]

export const MILESTONE_PHASE_OPTIONS: { value: MilestonePhase; label: string }[] = [
  { value: "planned", label: "Planned" },
  { value: "ready", label: "Ready to invoice" },
  { value: "invoiced", label: "Invoiced" },
]

export function milestonePhase(input: {
  status: string
  stageCode: string | null | undefined
  stageKind: string | null | undefined
  funnelStatus: string | null | undefined
  quotationStatus: string | null | undefined
}): MilestonePhase {
  if (input.status === "invoiced") return "invoiced"
  return isPaymentMilestoneEligible(input) ? "ready" : "planned"
}
