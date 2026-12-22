/**
 * Quotation role rules:
 * Only draft quotations can be edited (including line descriptions). Approved,
 * pending, won, rejected, and void quotations stay frozen; changes go through
 * Return to Draft or Create Revision. People with "quotation.manage_any"
 * (Owner, Admin, Sales Admin) may still skip internal approval, return a
 * quotation on a Closed Won Funnel to Draft, or win a lapsed quotation.
 */
export function canEditQuotationAtStatus(status: string, _manageAny: boolean): boolean {
  return status === "draft"
}

export function quotationEditBlockedMessage(_manageAny: boolean): string {
  return "Only draft quotations can be edited. Return an approved quotation to Draft or create a revision first."
}

/** Valid Until has passed (dates are YYYY-MM-DD in Malaysia time). */
export function isQuotationLapsed(validUntil: string | null | undefined, today: string): boolean {
  return !!validUntil && validUntil < today
}

/** Error for a lapsed quotation, or null when the action may go ahead. */
export function lapsedQuotationBlocker(validUntil: string | null | undefined, today: string, manageAny: boolean, action: "won" = "won"): string | null {
  if (!isQuotationLapsed(validUntil, today) || manageAny) return null
  return `This quotation's Valid Until date (${validUntil}) has passed, so it can't be marked as ${action}. Use Return to Draft, set a new Valid Until date and get it approved, or ask Sales Admin.`
}

/**
 * Return to Draft on an approved quotation whose Funnel is already Closed Won
 * is for "quotation.manage_any" only (JIE-114, decided 3 Dec 2026). A
 * salesperson asks Sales Admin instead of reworking a won deal's quotation.
 */
export function returnToDraftBlocker(funnelStatus: string | null | undefined, manageAny: boolean): string | null {
  if (manageAny || funnelStatus !== "won") return null
  return "This Funnel is Closed Won, so only Sales Admin can return its quotation to Draft."
}
