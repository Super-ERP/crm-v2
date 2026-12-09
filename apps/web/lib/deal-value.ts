/** Unified Funnel deal value: actual Deal Scope / Primary quotation net (`amount`) takes precedence over rep's manual estimate. */
export function dealValue(row: {
  estimatedAmount: string | null
  amount: string | null
  primaryQuotationId?: string | null
  primaryQuotationNumber?: string | null
}) {
  if (row.amount !== null) {
    return {
      amount: row.amount,
      source: row.primaryQuotationId
        ? row.primaryQuotationNumber
          ? `From ${row.primaryQuotationNumber}`
          : "Primary quotation net"
        : "Deal Scope",
    }
  }
  if (row.estimatedAmount !== null) return { amount: row.estimatedAmount, source: "Estimated" }
  return { amount: null, source: "Not set" }
}
