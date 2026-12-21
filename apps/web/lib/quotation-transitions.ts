export const QUOTATION_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "won",
  "rejected",
  "expired",
  "void",
] as const

export type QuotationStatus = (typeof QUOTATION_STATUSES)[number]

export type QuotationAction =
  | "submit_for_approval"
  | "approve"
  | "reject_approval"
  | "return_to_draft"
  | "recall"
  | "reject_customer"

export type QuotationPermissionSet = {
  canUpdate: boolean
  canApprove: boolean
  canAccept: boolean
}

export function assertQuotationTransition(
  from: QuotationStatus,
  to: QuotationStatus
): void {
  const allowed =
    (from === "draft" && to === "pending_approval") ||
    (from === "pending_approval" && (to === "approved" || to === "draft")) ||
    (from === "approved" && (to === "won" || to === "rejected" || to === "draft"))

  if (allowed) return

  if (to === "won") {
    throw new Error("Only approved quotations can be marked as Won")
  }
  if (to === "rejected") {
    throw new Error("Only approved quotations can be rejected by the customer")
  }
  throw new Error(`Quotation cannot transition from ${from} to ${to}`)
}

export function assertApprovalRejectionReason(reason: string): string {
  const normalized = reason.trim()
  if (!normalized) throw new Error("Approval rejection reason is required")
  if (normalized.length > 2000) {
    throw new Error("Approval rejection reason must be 2000 characters or fewer")
  }
  return normalized
}

export function quotationActionsFor(
  status: QuotationStatus,
  permissions: QuotationPermissionSet
): QuotationAction[] {
  switch (status) {
    case "draft":
      return permissions.canUpdate ? ["submit_for_approval"] : []
    case "pending_approval":
      return [
        ...(permissions.canApprove ? ["approve" as const, "reject_approval" as const] : []),
        ...(permissions.canUpdate ? ["recall" as const] : []),
      ]
    case "approved":
      // Won goes through Mark as Won (canSeeMarkAsWon), not this list.
      return [
        ...(permissions.canUpdate ? ["return_to_draft" as const] : []),
        ...(permissions.canAccept ? ["reject_customer" as const] : []),
      ]
    default:
      return []
  }
}
