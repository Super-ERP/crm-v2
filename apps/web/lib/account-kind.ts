/**
 * Account kind (JIE-116, signed off 2 Dec 2026). Two independent facts:
 * - Reseller or end user (`accounts.account_type`: "reseller" | "client").
 * - Client or Prospect (`accounts.is_customer`: true | false). Mutually
 *   exclusive by construction; a reseller may have neither (null).
 */
export type AccountKind = "client" | "prospect" | "reseller" | "reseller-client" | "reseller-prospect"

export const ACCOUNT_KINDS: readonly { value: AccountKind; label: string; accountType: "client" | "reseller"; isCustomer: boolean | null }[] = [
  { value: "client", label: "Client", accountType: "client", isCustomer: true },
  { value: "prospect", label: "Prospect", accountType: "client", isCustomer: false },
  { value: "reseller", label: "Reseller", accountType: "reseller", isCustomer: null },
  { value: "reseller-client", label: "Reseller + Client", accountType: "reseller", isCustomer: true },
  { value: "reseller-prospect", label: "Reseller + Prospect", accountType: "reseller", isCustomer: false },
]

/** An end user is always Client or Prospect; only a reseller may be neither. */
export function normalizeCustomerStatus(accountType: string | null | undefined, isCustomer: boolean | null | undefined): boolean | null {
  if (accountType === "reseller") return isCustomer ?? null
  return isCustomer ?? false
}

export function accountKindOf(account: { accountType?: string | null; isCustomer?: boolean | null }): AccountKind {
  const reseller = account.accountType === "reseller"
  const customer = normalizeCustomerStatus(account.accountType, account.isCustomer)
  if (reseller) return customer === null ? "reseller" : customer ? "reseller-client" : "reseller-prospect"
  return customer ? "client" : "prospect"
}

export function accountKindLabel(account: { accountType?: string | null; isCustomer?: boolean | null }): string {
  const kind = accountKindOf(account)
  return ACCOUNT_KINDS.find(item => item.value === kind)!.label
}

export function accountKindFields(kind: string): { accountType: "client" | "reseller"; isCustomer: boolean | null } {
  const item = ACCOUNT_KINDS.find(entry => entry.value === kind)
  if (!item) throw new Error("Choose an account type.")
  return { accountType: item.accountType, isCustomer: item.isCustomer }
}

/** A converted lead becomes a plain Reseller or, for an end user, a Prospect. */
export function convertedLeadAccountFields(requestedType: string | null | undefined): { accountType: "client" | "reseller"; isCustomer: boolean | null } {
  return accountKindFields(requestedType === "reseller" ? "reseller" : "prospect")
}

export const PURE_RESELLER_DEAL_ERROR =
  "Pure Reseller accounts cannot own Opportunities or Funnels. Select the End User Account here and choose the Reseller under Quotation → Bill To (or mark the account Reseller + Client if buying directly)."

/** True when the account is a pure channel Reseller (not Reseller + Client / Prospect). */
export function isPureResellerAccount(account: {
  accountType?: string | null
  isCustomer?: boolean | null
}): boolean {
  return accountKindOf(account) === "reseller"
}
