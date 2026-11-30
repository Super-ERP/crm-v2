/** Renders a line's subaccount badge only when a quotation mixes subaccounts across lines. */
export function lineSubaccountLabel(
  lines: ReadonlyArray<{
    accountId?: string | null
    accountName?: string | null
    accountCode?: string | null
  }>,
  headerAccountName: string | null | undefined,
  line: {
    accountName?: string | null
    accountCode?: string | null
  }
): string | null {
  const distinctIds = new Set(lines.map((l) => l.accountId).filter(Boolean))
  const hasMixed =
    distinctIds.size > 1 ||
    lines.some((l) => Boolean(l.accountName && l.accountName !== headerAccountName))
  if (!hasMixed || !line.accountName) return null
  return line.accountCode ? `${line.accountCode} — ${line.accountName}` : line.accountName
}
