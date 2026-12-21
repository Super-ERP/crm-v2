/** Unified Funnel deal value: actual BOM total (`amount`) takes precedence over rep's manual estimate. */
export function dealValue(row: {
  estimatedAmount: string | null
  amount: string | null
}) {
  if (row.amount !== null) {
    return {
      amount: row.amount,
      source: "BOM",
    }
  }
  if (row.estimatedAmount !== null) return { amount: row.estimatedAmount, source: "Estimated" }
  return { amount: null, source: "Not set" }
}
