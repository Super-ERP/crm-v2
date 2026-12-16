/**
 * Quotation role rules (JIE-114, signed off 2 Dec 2026, decisions 2, 3 and 5).
 * People with "quotation.manage_any" (Owner, Admin, Sales Admin) edit
 * quotations freely, skip internal approval, and may send or win a quotation
 * past its Valid Until date with a warning. Everyone else edits drafts only
 * (a sent quotation is locked) and is blocked once Valid Until has passed.
 */
const FREELY_EDITABLE = ["draft", "approved", "sent"] as const

export function canEditQuotationAtStatus(status: string, manageAny: boolean): boolean {
  return manageAny ? (FREELY_EDITABLE as readonly string[]).includes(status) : status === "draft"
}

export function quotationEditBlockedMessage(manageAny: boolean): string {
  return manageAny
    ? "Only draft, approved or sent quotations can be edited. Recall a pending approval first."
    : "Only draft quotations can be edited. Ask Sales Admin to change a sent quotation."
}

/** Valid Until has passed (dates are YYYY-MM-DD in Malaysia time). */
export function isQuotationLapsed(validUntil: string | null | undefined, today: string): boolean {
  return !!validUntil && validUntil < today
}

/** Error for a lapsed quotation, or null when the action may go ahead. */
export function lapsedQuotationBlocker(validUntil: string | null | undefined, today: string, manageAny: boolean, action: "sent" | "won"): string | null {
  if (!isQuotationLapsed(validUntil, today) || manageAny) return null
  return `This quotation's Valid Until date (${validUntil}) has passed, so it can't be ${action}. Use Return to Draft (approved) or Create revision (sent), set a new Valid Until date and get it approved, or ask Sales Admin.`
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
