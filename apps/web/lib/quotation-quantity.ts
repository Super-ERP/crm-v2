/**
 * Quotation line quantities are stored as numeric(12,3), so PostgreSQL returns
 * "1.000" for a typed 1. Show quantities as typed: drop trailing zero decimals
 * ("1.000" → "1", "1.500" → "1.5"). Works on the decimal string directly, so no
 * floating-point rounding is introduced.
 */
export function formatQuantity(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ""
  const text = String(value).trim()
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text
  if (!text.includes(".")) return text
  return text.replace(/0+$/, "").replace(/\.$/, "")
}
