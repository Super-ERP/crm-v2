export const BILLING_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const

export type BillingScheduleInput = {
  id?: string
  title: string
  amount: string
  expectedInvoiceMonth: string
  expectedInvoiceYear: number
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

export function validateBillingSchedule(rows: BillingScheduleInput[]) {
  if (!rows.length) throw new Error("Configure at least one billing schedule row before advancing to 4a.")
  for (const row of rows) {
    validateMilestoneDetails(row)
    if (!row.title.trim()) throw new Error("Every billing row needs a title.")
    if (!Number.isFinite(Number(row.amount)) || Number(row.amount) <= 0 || !/^\d+(\.\d{1,2})?$/.test(row.amount)) {
      throw new Error("Every billing row needs a positive amount in whole cents.")
    }
    if (
      !(BILLING_MONTHS as readonly string[]).includes(row.expectedInvoiceMonth) ||
      !Number.isInteger(row.expectedInvoiceYear) ||
      row.expectedInvoiceYear < 1900 ||
      row.expectedInvoiceYear > 9999
    ) {
      throw new Error("Every billing row requires a valid expected invoice month and year.")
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
      title: item.description,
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

const PRESET_WEIGHTS: Record<MilestonePreset, number[]> = {
  "100": [100],
  "50-50": [50, 50],
  "30-40-30": [30, 40, 30],
  "40-30-30": [40, 30, 30],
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
  return weights.map((pct, index) => {
    const isLast = index === weights.length - 1
    const partCents = isLast ? remaining : Math.floor((totalCents * pct) / 100)
    remaining -= partCents
    return {
      title: weights.length === 1 ? "Full payment (100%)" : `Instalment ${index + 1} (${pct}%)`,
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
  fallbackName = "Customer / Unassigned"
): AccountMilestoneBalance[] {
  const names = new Map(accounts.map(a => [a.id, a.name]))
  const buckets = new Map<string, { accountId: string | null; productCents: number; milestoneCents: number }>()
  const ensure = (accId: string | null | undefined) => {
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
    accountName: b.accountId ? names.get(b.accountId) ?? "Subaccount" : fallbackName,
    productCents: b.productCents,
    milestoneCents: b.milestoneCents,
    deltaCents: b.milestoneCents - b.productCents,
  }))
}

export type ProductTotal = { id: string; description: string; totalPrice: string }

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
): { productId: string; description: string; productCents: number; milestoneCents: number }[] {
  return products.map(product => ({
    productId: product.id,
    description: product.description,
    productCents: moneyCents(product.totalPrice),
    milestoneCents: rows
      .filter(row => row.opportunityProductId === product.id)
      .reduce((sum, row) => sum + moneyCents(row.amount), 0),
  }))
}

/**
 * Every milestone picks a product; each product's milestones equal its total. No-op without products.
 * With `stored` (the plan before this save), a product already off by the same amount is left alone:
 * invoiced amounts are frozen, so historical mismatches can't block unrelated edits.
 */
export function validateProductAllocation(
  rows: readonly Pick<BillingScheduleInput, "title" | "amount" | "opportunityProductId">[],
  products: readonly ProductTotal[],
  stored?: readonly Pick<BillingScheduleInput, "amount" | "opportunityProductId">[]
): void {
  if (!products.length) return
  const ids = new Set(products.map(product => product.id))
  for (const row of rows) {
    if (!row.opportunityProductId || !ids.has(row.opportunityProductId)) {
      throw new Error(`Pick a product for milestone "${row.title.trim()}".`)
    }
  }
  const before = stored ? new Map(summarizeMilestonesByProduct(stored, products).map(item => [item.productId, item.milestoneCents])) : null
  for (const item of summarizeMilestonesByProduct(rows, products)) {
    if (item.milestoneCents !== item.productCents && before?.get(item.productId) !== item.milestoneCents) {
      throw new Error(
        `${item.description}: milestones total ${formatRinggit(item.milestoneCents)}, must equal the product total ${formatRinggit(item.productCents)} excluding tax.`
      )
    }
  }
}

export function exceedsProductTotal(
  products: readonly ProductTotal[],
  productId: string,
  otherCents: number,
  newCents: number
): boolean {
  const product = products.find(item => item.id === productId)
  return !!product && otherCents + newCents > moneyCents(product.totalPrice)
}

/** Starter plan with a Product List: one row per non-zero product, linked to it. */
export function billingRowsFromProducts(
  products: readonly { id: string; description: string; totalPrice: string; accountId?: string | null }[]
): BillingScheduleInput[] {
  return products
    .filter(product => moneyCents(product.totalPrice) > 0)
    .map(product => ({
      title: product.description,
      amount: (moneyCents(product.totalPrice) / 100).toFixed(2),
      opportunityProductId: product.id,
      accountId: product.accountId ?? null,
      expectedInvoiceMonth: "",
      expectedInvoiceYear: 0,
    }))
}
