/**
 * Tax line label for a quotation document. A sent quotation keeps its frozen
 * rate even if the live tax setting is edited later; a draft uses the selected
 * setting's own name.
 */
export function quotationTaxLabel(doc: {
  quotation: { taxRateSnapshot: string | number | null }
  taxSetting?: { name: string; ratePercent: string } | null
}): string {
  const snapshot = doc.quotation.taxRateSnapshot
  const selected = doc.taxSetting
  if (selected?.name.trim() && (snapshot == null || Number(snapshot) === Number(selected.ratePercent))) {
    return selected.name.trim()
  }
  const rate = snapshot ?? selected?.ratePercent
  const numericRate = rate == null ? NaN : Number(rate)
  return Number.isFinite(numericRate) ? `SST@${numericRate}%` : "Tax"
}
