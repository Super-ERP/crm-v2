export type LeadConversionAccountMode = "individual" | "subaccount" | "existing"

export type LeadConversionInput = {
  leadId: string
  createOpportunity?: boolean
  opportunityName?: string | null
  funnelName?: string | null
  projectNatureCode?: string | null
  expectedCloseDate?: string | null
  accountMode?: LeadConversionAccountMode | null
  existingAccountId?: string | null
  parentAccountId?: string | null
  existingOpportunityId?: string | null
  newAccount?: {
    accountType?: "client" | "reseller" | null
    code?: string | null
    registrationNumber?: string | null
    phone?: string | null
    address?: Record<string, string | null | undefined> | null
  } | null
}

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`
  return JSON.stringify(value)
}

/** Lead fields that flow into the converted Account, Contact and Funnel, or decide whether conversion is allowed.
 * Timestamps, status and unrelated fields (stage, activity) may change during review; converted or disqualified Leads are rejected separately without invalidating the request. */
export const CONVERSION_SNAPSHOT_FIELDS = ["name", "email", "phone", "mobile", "companyName", "country", "ownerMemberId"] as const
const SNAPSHOT_LABELS: Record<string, string> = { name: "name", email: "email", phone: "phone", mobile: "mobile", companyName: "company", country: "country", ownerMemberId: "owner" }

/** Names the conversion-relevant Lead fields that differ from the submitted copy. Missing fields in older snapshots count as unchanged. */
export function changedConversionFields(saved: unknown, current: unknown): string[] {
  const before = (saved ?? {}) as Record<string, unknown>, after = (current ?? {}) as Record<string, unknown>
  return CONVERSION_SNAPSHOT_FIELDS.filter(key => key in before && canonical(before[key] ?? null) !== canonical(after[key] ?? null)).map(key => SNAPSHOT_LABELS[key])
}

export function assertConversionSnapshot(saved: unknown, current: unknown, role: "reviewer" | "requester" = "reviewer"): void {
  const changed = [...new Set(changedConversionFields(saved, current))]
  if (!changed.length) return
  throw new Error(`The Lead's ${changed.join(", ")} changed after this conversion was submitted. ${role === "reviewer"
    ? "Reject the request with a note so the salesperson can check the Lead and convert again."
    : "Cancel this request and convert the Lead again."}`)
}

export function validateConversionInput(input: LeadConversionInput, accountReviewed = true): void {
  if (!input.leadId) throw new Error("Lead is required")
  if (input.accountMode === "subaccount" && !input.parentAccountId) {
    throw new Error("Parent account is required for a subaccount")
  }
  if (input.accountMode === "existing" && !input.existingAccountId) {
    throw new Error("Select an existing account")
  }
  const hasParentSubaccount = Boolean(input.parentAccountId) || input.accountMode === "subaccount"
  if (
    accountReviewed &&
    !input.existingAccountId &&
    !hasParentSubaccount &&
    !normalizeRegistrationNumber(input.newAccount?.registrationNumber)
  ) {
    throw new Error("SSM registration number is required for the new account")
  }
  if (input.createOpportunity && !input.projectNatureCode?.trim()) throw new Error("Project Nature is required")
  if (input.expectedCloseDate && (!/^\d{4}-\d{2}-\d{2}$/.test(input.expectedCloseDate) || Number.isNaN(Date.parse(input.expectedCloseDate)) || new Date(input.expectedCloseDate).toISOString().slice(0, 10) !== input.expectedCloseDate))
    throw new Error("Enter a valid expected close date")
}

export type LeadConversionReview = {
  existingAccountId?: string | null
  newAccount?: LeadConversionInput["newAccount"]
  parentAccountId?: string | null
  accountCode?: string
  registrationChecked?: boolean
  independentAccountConfirmed?: boolean
}

/** Punctuation and spacing do not identify independent registered companies. */
export function normalizeRegistrationNumber(value?: string | null): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")
}

export function validateConversionReview(input: LeadConversionInput, review?: LeadConversionReview): LeadConversionInput {
  if (review?.existingAccountId) {
    return {
      ...input,
      accountMode: "existing",
      existingAccountId: review.existingAccountId,
      parentAccountId: null,
      newAccount: null,
    }
  }
  if (input.existingAccountId) return input
  const code = (review?.accountCode ?? "").trim().toUpperCase()
  if (!/^[A-Z0-9]{2,6}$/.test(code)) throw new Error("A company code (2–6 letters/digits) is required for the new account")
  const parentAccountId =
    review?.parentAccountId !== undefined
      ? review.parentAccountId || null
      : input.parentAccountId || null
  return {
    ...input,
    accountMode: parentAccountId ? "subaccount" : input.accountMode === "subaccount" ? "individual" : input.accountMode,
    parentAccountId,
    newAccount: { ...input.newAccount, ...review?.newAccount, code },
  }
}
