/** Primary quotation eligibility: only approved, sent, or accepted quotes can be primary. */
export const PRIMARY_ELIGIBLE_STATUSES = ["approved", "sent", "accepted"] as const

export function isPrimaryEligibleStatus(status: string | null | undefined): boolean {
  return status === "approved" || status === "sent" || status === "accepted"
}

export function canSetQuotationPrimary(
  quotation: {
    isPrimary: boolean
    status?: string | null
    deletedAt: unknown
    currency?: string | null
  },
  canUpdate: boolean,
  options?: {
    funnelCurrency?: string | null
    funnelStatus?: string | null
    hasOtherAccepted?: boolean
  }
): boolean {
  if (!canUpdate || quotation.isPrimary || quotation.deletedAt != null) return false
  if (!isPrimaryEligibleStatus(quotation.status)) return false
  if (options?.funnelStatus === "won" || options?.funnelStatus === "lost") return false
  if (options?.hasOtherAccepted && quotation.status !== "accepted") return false
  if (options?.funnelCurrency && quotation.currency && quotation.currency !== options.funnelCurrency) {
    return false
  }
  return true
}
