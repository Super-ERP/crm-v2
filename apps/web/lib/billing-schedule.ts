export const BILLING_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const

export type BillingScheduleInput = {
  id?: string
  title: string
  amount: string
  expectedInvoiceMonth: string
  expectedInvoiceYear: number
  quotationId?: string | null
  quotationLineItemId?: string | null
  opportunityProductId?: string | null
  accountId?: string | null
  description?: string | null
  dueDate?: string | null
  locked?: boolean
}

export function isForecastOnlyMilestoneUpdate(input: object) {
  const keys = Object.keys(input)
  return keys.length > 0 && keys.every(key => key === "expectedInvoiceMonth" || key === "expectedInvoiceYear")
}

export function validateMilestoneDetails(row: { description?: string | null; dueDate?: string | null }) {
  if (row.description !== undefined && row.description !== null && typeof row.description !== "string") {
    throw new Error("Remarks must be text.")
  }
  if (
    row.dueDate &&
    (
      !/^\d{4}-\d{2}-\d{2}$/.test(row.dueDate) ||
      !Number.isFinite(Date.parse(row.dueDate)) ||
      new Date(row.dueDate).toISOString().slice(0, 10) !== row.dueDate
    )
  ) {
    throw new Error("Enter a valid payment due date.")
  }
}

export function validateBillingSchedule(
  rows: BillingScheduleInput[],
  opts?: { allowEmpty?: boolean; lockedZeroIds?: ReadonlySet<string> }
) {
  if (!rows.length) {
    if (opts?.allowEmpty) return
    throw new Error("Configure at least one payment milestone row before advancing to 4a.")
  }
  for (const row of rows) {
    validateMilestoneDetails(row)
    if (!row.title.trim()) throw new Error("Every billing row needs a title.")
    const allowLockedZero = Boolean(row.id && opts?.lockedZeroIds?.has(row.id))
    const parsedAmount = Number(row.amount)
    if (
      !Number.isFinite(parsedAmount) ||
      (allowLockedZero ? parsedAmount < 0 : parsedAmount <= 0) ||
      !/^\d+(\.\d{1,2})?$/.test(row.amount)
    ) {
      throw new Error("Every billing row needs a positive amount in whole cents.")
    }
    if (
      !(BILLING_MONTHS as readonly string[]).includes(row.expectedInvoiceMonth) ||
      !Number.isInteger(row.expectedInvoiceYear) ||
      row.expectedInvoiceYear < 1900 ||
      row.expectedInvoiceYear > 9999
    ) {
      throw new Error(`“${row.title.trim()}” needs an expected invoice month and year. Set it in Payment Milestones.`)
    }
  }
}

export type BillingQuotationItem = { id: string; description: string; lineSubtotal: string | null }

/** Allocate quotation-level discount proportionally, preserving the exact net cents. */
export function quotationItemAllocations(lines: readonly BillingQuotationItem[], netValue: string) {
  const target = BigInt(Math.max(0, Math.round(Number(netValue) * 100)))
  const weights = lines.map(line => BigInt(Math.max(0, Math.round(Number(line.lineSubtotal || 0) * 100))))
  const total = weights.reduce((sum, value) => sum + value, BigInt(0))
  if (!total) return lines.map(line => ({ ...line, billingAmount: "0.00" }))
  const shares = weights.map(weight => target * weight / total)
  let remainder = target - shares.reduce((sum, value) => sum + value, BigInt(0))
  const order = weights
    .map((weight, index) => ({ index, remainder: (target * weight) % total }))
    .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1))
  for (const row of order) {
    if (!remainder) break
    shares[row.index]++
    remainder--
  }
  return lines.map((line, index) => ({
    ...line,
    billingAmount: `${shares[index] / BigInt(100)}.${String(shares[index] % BigInt(100)).padStart(2, "0")}`,
  }))
}

export function billingRowsFromQuotationItems(
  items: readonly { id: string; description: string; billingAmount: string }[]
): BillingScheduleInput[] {
  return items
    .filter(item => Number(item.billingAmount) > 0)
    .map(item => ({
      title: formatMilestoneTitle(item.description, 64),
      amount: item.billingAmount,
      quotationLineItemId: item.id,
      expectedInvoiceMonth: "",
      expectedInvoiceYear: 0,
    }))
}

export function validateQuotationItemAllocation(
  rows: BillingScheduleInput[],
  items: readonly { id: string; description: string; billingAmount: string }[]
) {
  if (!items.length) return
  for (const row of rows) {
    if (!row.quotationLineItemId || !items.some(item => item.id === row.quotationLineItemId)) {
      throw new Error(`Select a quotation item for milestone "${row.title}".`)
    }
  }
  for (const [index, item] of items.entries()) {
    const scheduled = rows
      .filter(row => row.quotationLineItemId === item.id)
      .reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0)
    if (scheduled !== Math.round(Number(item.billingAmount) * 100)) {
      throw new Error(`Quotation item ${index + 1}: milestone amounts must total ${item.billingAmount} excluding tax.`)
    }
  }
}

export type MilestonePreset = "100" | "50-50" | "30-40-30" | "40-30-30"

export function amountFromPercent(netAmount: string, percent: number): string {
  const totalCents = Math.max(0, Math.round(Number(netAmount || 0) * 100))
  const share = Math.max(0, Math.round((totalCents * percent) / 100))
  return (share / 100).toFixed(2)
}

export function percentFromAmount(netAmount: string, amount: string): string {
  const totalCents = Math.round(Number(netAmount || 0) * 100)
  if (totalCents <= 0) return "0"
  const rowCents = Math.round(Number(amount || 0) * 100)
  const pct = (rowCents * 100) / totalCents
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/\.?0+$/, "")
}

const PRESET_WEIGHTS: Record<MilestonePreset, { pct: number; label: string }[]> = {
  "100": [{ pct: 100, label: "Full payment (100%)" }],
  "50-50": [
    { pct: 50, label: "Deposit (50%)" },
    { pct: 50, label: "Final payment (50%)" },
  ],
  "30-40-30": [
    { pct: 30, label: "Deposit (30%)" },
    { pct: 40, label: "Delivery (40%)" },
    { pct: 30, label: "Final payment (30%)" },
  ],
  "40-30-30": [
    { pct: 40, label: "Deposit (40%)" },
    { pct: 30, label: "Delivery (30%)" },
    { pct: 30, label: "Final payment (30%)" },
  ],
}

/** Build milestone rows from a percentage preset with exact whole-cent remainder on the final row. */
export function milestonePresetRows(
  totalAmount: string,
  preset: MilestonePreset,
  defaultMonth = "",
  defaultYear = 0
): BillingScheduleInput[] {
  const totalCents = Math.max(0, Math.round(Number(totalAmount || 0) * 100))
  const weights = PRESET_WEIGHTS[preset]
  let remaining = totalCents
  return weights.map(({ pct, label }, index) => {
    const isLast = index === weights.length - 1
    const partCents = isLast ? remaining : Math.floor((totalCents * pct) / 100)
    remaining -= partCents
    return {
      title: label,
      amount: (partCents / 100).toFixed(2),
      expectedInvoiceMonth: defaultMonth,
      expectedInvoiceYear: defaultYear,
    }
  })
}

export type AccountMilestoneBalance = {
  accountId: string | null
  accountName: string
  productCents: number
  milestoneCents: number
  deltaCents: number
}

export function summarizeMilestonesByAccount(
  milestones: readonly { accountId?: string | null; amount: string }[],
  products: readonly { accountId?: string | null; totalPrice: string }[],
  accounts: readonly { id: string; name: string }[],
  fallbackName = "Customer / Unassigned",
  /** The deal's own customer: a blank account means this one, so both share a row. */
  defaultAccountId?: string | null
): AccountMilestoneBalance[] {
  const names = new Map(accounts.map(a => [a.id, a.name]))
  const buckets = new Map<string, { accountId: string | null; productCents: number; milestoneCents: number }>()
  const ensure = (rowAccountId: string | null | undefined) => {
    const accId = rowAccountId || defaultAccountId
    const key = accId || "__unassigned__"
    let entry = buckets.get(key)
    if (!entry) {
      entry = { accountId: accId || null, productCents: 0, milestoneCents: 0 }
      buckets.set(key, entry)
    }
    return entry
  }
  for (const p of products) {
    ensure(p.accountId).productCents += Math.round(Number(p.totalPrice || 0) * 100)
  }
  for (const m of milestones) {
    ensure(m.accountId).milestoneCents += Math.round(Number(m.amount || 0) * 100)
  }
  return [...buckets.values()].map(b => ({
    accountId: b.accountId,
    accountName: b.accountId
      ? names.get(b.accountId) ?? (b.accountId === defaultAccountId ? fallbackName : "Subaccount")
      : fallbackName,
    productCents: b.productCents,
    milestoneCents: b.milestoneCents,
    deltaCents: b.milestoneCents - b.productCents,
  }))
}

export type ProductTotal = { id: string; productName?: string | null; description: string; totalPrice: string }

function stripMarkdownLine(raw: string): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(Boolean) ?? raw.trim()
  let clean = firstLine
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
  if (clean.length >= 2 && clean.startsWith('"') && clean.endsWith('"')) {
    clean = clean.slice(1, -1).trim()
  }
  return clean
}

function truncateClean(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  const slice = text.slice(0, maxLen - 1)
  const lastSpace = slice.lastIndexOf(" ")
  const cut = lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice
  return `${cut.trimEnd()}…`
}

/** Concise, Markdown-free milestone display/seed title truncated on word boundaries. */
export function formatMilestoneTitle(raw: string, maxLen = 64): string {
  return truncateClean(stripMarkdownLine(raw), maxLen)
}

/** Clean default title when seeding payment milestones from Funnel BOM items. */
export function defaultBomMilestoneTitle(
  product: { productName?: string | null; description: string },
  index: number,
  total: number
): string {
  const label = conciseProductLabel(product, 48)
  if (total === 1) {
    return label ? formatMilestoneTitle(`Full payment — ${label}`, 64) : "Full payment (100%)"
  }
  return label ? formatMilestoneTitle(`Milestone ${index + 1} — ${label}`, 64) : `Milestone ${index + 1}`
}

/** Clean split milestone title that never chains repeated Part/instalment suffixes. */
export function splitMilestoneTitle(baseTitle: string, part: 1 | 2): string {
  const cleaned = formatMilestoneTitle(baseTitle, 120)
    .replace(/\s*(?:[—-]\s*(?:part|instalment)\s*\d+|\(\s*(?:part|instalment)\s*\d+\s*\))\s*$/i, "")
    .trim()
  const base = truncateClean(cleaned, 48).replace(/…$/, "").trim()
  return `${base || "Milestone"} — Part ${part}`
}

/** Concise 1-line title for a Deal Scope or billing product row, preferring catalog name. */
export function conciseProductLabel(
  product: { productName?: string | null; description: string },
  maxLen = 90
): string {
  const catalogName = product.productName?.trim()
  if (catalogName) return catalogName
  const clean = stripMarkdownLine(product.description)
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

const moneyCents = (value: string | null | undefined) => Math.round(Number(value || 0) * 100)

export function formatRinggit(cents: number): string {
  const sign = cents < 0 ? "-" : ""
  const abs = Math.abs(cents)
  const whole = Math.floor(abs / 100).toLocaleString("en-US")
  return `${sign}RM ${whole}.${String(abs % 100).padStart(2, "0")}`
}

export function summarizeMilestonesByProduct(
  rows: readonly Pick<BillingScheduleInput, "amount" | "opportunityProductId">[],
  products: readonly ProductTotal[]
): { productId: string; productName?: string | null; description: string; productCents: number; milestoneCents: number }[] {
  return products.map(product => ({
    productId: product.id,
    ...(product.productName !== undefined ? { productName: product.productName } : {}),
    description: product.description,
    productCents: moneyCents(product.totalPrice),
    milestoneCents: rows
      .filter(row => row.opportunityProductId === product.id)
      .reduce((sum, row) => sum + moneyCents(row.amount), 0),
  }))
}
