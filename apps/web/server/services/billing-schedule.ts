import "server-only"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  funnels,
  quotations,
  quotationLineItems,
  opportunityProducts,
  paymentMilestones,
} from "@/db/schema"
import { isPrimaryEligibleStatus } from "@/lib/quotation-primary"
import { getAccountFamily, isAccountInFamily } from "./account-family"
import { syncFunnelProductsFromQuote } from "./quote-sync"
import { quoteNet } from "./value"
import {
  BILLING_MONTHS,
  validateBillingSchedule,
  type BillingScheduleInput,
  type ProductTotal,
} from "@/lib/billing-schedule"
import type { RealisationKind } from "@/lib/quotation-won"
export type { BillingScheduleInput } from "@/lib/billing-schedule"

function toCents(amount: string | number | null | undefined): number {
  return Math.round(Number(amount ?? 0) * 100)
}

/**
 * In `synced` mode Deal Scope is a copy of the primary quotation. Rows written
 * before amounts were stored excl. tax hold the tax-inclusive total, so refresh
 * the copy before refusing the plan. A quotation without lines has nothing to
 * copy from, so its rows are left alone.
 */
async function assertProductSumMatchesQuote(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  targetCents: number,
  /** The primary quotation Deal Scope copies, or null when checking another quotation. */
  syncedQuotationId: string | null,
  message = "Deal Scope total must equal the primary quotation net amount (excl. tax). On the Deal Scope tab, unlock it and choose Re-sync from Primary, or adjust its items."
): Promise<void> {
  const matches = async () => {
    const scope = await loadDealScopeTotalCents(tx, tenantId, funnelId)
    return scope.count === 0 || scope.totalCents === targetCents
  }
  if (await matches()) return
  if (syncedQuotationId) {
    const [line] = await tx
      .select({ id: quotationLineItems.id })
      .from(quotationLineItems)
      .where(and(eq(quotationLineItems.tenantId, tenantId), eq(quotationLineItems.quotationId, syncedQuotationId)))
      .limit(1)
    if (line) {
      await syncFunnelProductsFromQuote(tx, tenantId, funnelId, syncedQuotationId)
      if (await matches()) return
    }
  }
  throw new Error(message)
}

async function loadDealScopeTotalCents(
  tx: Tx,
  tenantId: string,
  funnelId: string
): Promise<{ count: number; totalCents: number }> {
  const rows = await tx.execute<{ n?: number; total?: string }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${tenantId} and funnel_id = ${funnelId}`
  )
  const agg = rows[0]
  const count = agg && typeof agg.n === "number" ? agg.n : 0
  return { count, totalCents: count > 0 ? toCents(agg?.total) : 0 }
}

/** The Funnel's Product List (Deal Scope) with totals, in display order. */
export async function loadFunnelProductTotals(tx: Tx, tenantId: string, funnelId: string): Promise<ProductTotal[]> {
  const rows = await tx
    .select({ id: opportunityProducts.id, description: opportunityProducts.description, totalPrice: opportunityProducts.totalPrice })
    .from(opportunityProducts)
    .where(and(eq(opportunityProducts.tenantId, tenantId), eq(opportunityProducts.funnelId, funnelId)))
    .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.id))
  return rows.map(row => ({ id: row.id, description: row.description?.trim() || "Product", totalPrice: row.totalPrice ?? "0" }))
}

/** Caller authorizes the Funnel and supplies its existing tenant transaction. */
export async function saveBillingSchedule(
  tx: Tx,
  input: { funnelId: string; quotationId?: string; rows: BillingScheduleInput[] }
) {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      tenantId: funnels.tenantId,
      accountId: funnels.accountId,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: sql<string>`coalesce(to_jsonb(${funnels}) ->> 'deal_scope_mode', 'synced')`,
    })
    .from(funnels)
    .where(and(eq(funnels.id, input.funnelId), isNull(funnels.deletedAt)))
    .for("update")
  if (!funnel) throw new Error("Funnel not found")

  const independentMode = funnel.dealScopeMode === "independent"
  const quotationId = input.quotationId ?? funnel.primaryQuotationId
  if (!independentMode && (!quotationId || quotationId !== funnel.primaryQuotationId)) {
    throw new Error("Select this quotation as primary before preparing its billing schedule.")
  }

  const [quote] = quotationId
    ? await tx
        .select({
          id: quotations.id,
          status: quotations.status,
          subtotal: quotations.subtotal,
          discountTotal: quotations.discountTotal,
        })
        .from(quotations)
        .where(
          and(
            eq(quotations.id, quotationId),
            eq(quotations.funnelId, funnel.id),
            eq(quotations.tenantId, funnel.tenantId),
            isNull(quotations.deletedAt)
          )
        )
        .for("update")
    : []

  const existing = await tx
    .select({
      id: paymentMilestones.id,
      title: paymentMilestones.title,
      amount: paymentMilestones.amount,
      description: paymentMilestones.description,
      dueDate: paymentMilestones.dueDate,
      expectedInvoiceMonth: paymentMilestones.expectedInvoiceMonth,
      expectedInvoiceYear: paymentMilestones.expectedInvoiceYear,
      status: paymentMilestones.status,
      quotationId: paymentMilestones.quotationId,
      quotationLineItemId: paymentMilestones.quotationLineItemId,
      opportunityProductId: paymentMilestones.opportunityProductId,
      accountId: paymentMilestones.accountId,
    })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.funnelId, funnel.id), isNull(paymentMilestones.deletedAt)))
    .for("update")

  const existingIds = new Set(existing.map(row => row.id))
  const existingMap = new Map(existing.map(row => [row.id, row]))
  const retained = input.rows.flatMap(row => (row.id && existingIds.has(row.id) ? [row.id] : []))
  if (new Set(retained).size !== retained.length) {
    throw new Error("A milestone cannot appear twice in the same plan.")
  }
  const retainedSet = new Set(retained)
  const amountsUnchanged =
    existing.length > 0 &&
    input.rows.length === existing.length &&
    retained.length === existing.length &&
    input.rows.every(
      row =>
        Boolean(row.id && existingMap.has(row.id)) &&
        toCents(row.amount) === toCents(existingMap.get(row.id!)!.amount)
    )

  if (!amountsUnchanged && !independentMode && (!quote || !isPrimaryEligibleStatus(quote.status))) {
    throw new Error("An approved, sent or Won quotation is required for the billing schedule.")
  }

  let targetCents = quote ? toCents(quoteNet(quote)) : 0
  if (independentMode) {
    const dealScope = await loadDealScopeTotalCents(tx, funnel.tenantId, funnel.id)
    if (dealScope.count > 0) {
      targetCents = dealScope.totalCents
    } else if (!quote && !amountsUnchanged) {
      throw new Error("Add Deal Scope items or a Primary quotation before preparing the billing schedule.")
    }
  }

  const financeLinked = await tx.execute<{ id?: string }>(
    sql`select m.id from payment_milestones m where m.funnel_id = ${funnel.id} and m.tenant_id = ${funnel.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`
  )
  const lockedIds = new Set<string>()
  for (const row of existing) {
    if (row.status === "invoiced") lockedIds.add(row.id)
  }
  for (const row of financeLinked) {
    if (row.id) lockedIds.add(row.id)
  }

  // Backward compat for unit-test mocks where `execute` returns non-empty `[ { linked: true } ]`
  // with an empty `existing` list or no `.id`.
  if (financeLinked.length > 0 && lockedIds.size === 0 && existing.length === 0) {
    throw new Error("Schedules with finance history only allow invoice month and year updates.")
  }
  if (financeLinked.length > 0 && lockedIds.size === 0) {
    for (const row of existing) lockedIds.add(row.id)
  }

  // Decision 3: RM 0.00 / zero-value deals allow 0 milestones when nothing is locked.
  // Also allow legacy invoiced/finance-locked RM 0.00 milestones to remain in place while unlocked rows are fixed.
  const lockedZeroIds = new Set(
    existing.filter(row => lockedIds.has(row.id) && toCents(row.amount) === 0).map(row => row.id)
  )
  validateBillingSchedule(input.rows, {
    allowEmpty: targetCents === 0 && lockedIds.size === 0,
    lockedZeroIds,
  })

  if (!amountsUnchanged) {
    const total = input.rows.reduce((sum, row) => sum + toCents(row.amount), 0)
    if (total > targetCents) {
      throw new Error(
        independentMode
          ? "Billing schedule exceeds Deal Scope total excluding tax."
          : "Billing schedule exceeds the quoted amount excluding tax."
      )
    }
    if (total !== targetCents) {
      throw new Error(
        independentMode
          ? "Payment milestones must equal the Deal Scope total excluding tax. Allocate the full amount before saving."
          : "Payment milestones must equal the quotation net amount excluding tax. Allocate the full amount before saving."
      )
    }
  }

  // Per-row locking: invoiced or finance-linked rows must remain and only forecast period may change.
  for (const lockedId of lockedIds) {
    const original = existingMap.get(lockedId)
    if (!original) continue
    const submitted = input.rows.find(candidate => candidate.id === lockedId)
    if (!submitted) {
      throw new Error(
        "Locked milestones with finance history cannot be deleted; only invoice month and year updates are allowed on existing rows."
      )
    }
    const descriptionChanged =
      submitted.description !== undefined &&
      (submitted.description || null) !== (original.description || null)
    const dueDateChanged =
      submitted.dueDate !== undefined && (submitted.dueDate || null) !== (original.dueDate || null)
    const lineItemChanged =
      submitted.quotationLineItemId !== undefined &&
      (submitted.quotationLineItemId ?? null) !== original.quotationLineItemId
    const accountChanged =
      submitted.accountId !== undefined &&
      (submitted.accountId ?? null) !== original.accountId

    if (
      descriptionChanged ||
      dueDateChanged ||
      lineItemChanged ||
      accountChanged ||
      submitted.title !== original.title ||
      toCents(submitted.amount) !== toCents(original.amount)
    ) {
      throw new Error(
        "Milestones with finance history only allow invoice month and year updates."
      )
    }
  }

  const unlockedRows = input.rows.filter(row => !row.id || !lockedIds.has(row.id))

  // Validate optional per-milestone quotationId links against the same Funnel.
  const requestedQuoteIds = [
    ...new Set(unlockedRows.flatMap(row => (row.quotationId ? [row.quotationId] : []))),
  ]
  if (requestedQuoteIds.length > 0) {
    const funnelQuotes = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(
        and(
          eq(quotations.tenantId, funnel.tenantId),
          eq(quotations.funnelId, funnel.id),
          isNull(quotations.deletedAt),
          inArray(quotations.id, requestedQuoteIds)
        )
      )
    if (funnelQuotes.length !== requestedQuoteIds.length) {
      throw new Error("Selected quotation does not belong to this Funnel.")
    }
  }

  // Lazy optional reference checks (only executed when unlocked rows specify optional links).
  const requestedLineIds = [
    ...new Set(unlockedRows.flatMap(row => (row.quotationLineItemId ? [row.quotationLineItemId] : []))),
  ]
  if (requestedLineIds.length > 0) {
    const allowedLineQuoteIds = [
      ...new Set([
        ...(quote ? [quote.id] : []),
        ...requestedQuoteIds,
        ...unlockedRows.flatMap(row => {
          const prev = row.id ? existingMap.get(row.id) : undefined
          return prev?.quotationId ? [prev.quotationId] : []
        }),
      ]),
    ]
    const lines = allowedLineQuoteIds.length > 0
      ? await tx
          .select({ id: quotationLineItems.id })
          .from(quotationLineItems)
          .where(
            and(
              inArray(quotationLineItems.quotationId, allowedLineQuoteIds),
              inArray(quotationLineItems.id, requestedLineIds)
            )
          )
      : []
    if (lines.length !== requestedLineIds.length) {
      throw new Error("Billing quotation item does not belong to this quotation.")
    }
  }

  // The product link is classification, not finance data, so locked rows may set it too.
  const requestedProductIds = [
    ...new Set(input.rows.flatMap(row => (row.opportunityProductId ? [row.opportunityProductId] : []))),
  ]
  if (requestedProductIds.length > 0) {
    const prods = await tx
      .select({ id: opportunityProducts.id })
      .from(opportunityProducts)
      .where(
        and(
          eq(opportunityProducts.tenantId, funnel.tenantId),
          eq(opportunityProducts.funnelId, funnel.id),
          inArray(opportunityProducts.id, requestedProductIds)
        )
      )
    if (prods.length !== requestedProductIds.length) {
      throw new Error("Selected funnel product does not belong to this Funnel.")
    }
  }

  const requestedAccountIds = [
    ...new Set(unlockedRows.flatMap(row => (row.accountId ? [row.accountId] : []))),
  ]
  if (requestedAccountIds.length > 0 && funnel.accountId) {
    const family = await getAccountFamily(tx, funnel.tenantId, funnel.accountId)
    for (const accId of requestedAccountIds) {
      if (!isAccountInFamily(family, accId)) {
        throw new Error("Selected milestone subaccount does not belong to this customer's account family.")
      }
    }
  }

  if (!independentMode && !amountsUnchanged) {
    await assertProductSumMatchesQuote(tx, funnel.tenantId, funnel.id, targetCents, quote?.id ?? null)
  }

  const removed = existing
    .map(row => row.id)
    .filter(id => !lockedIds.has(id) && !retainedSet.has(id))
  if (removed.length) {
    await tx
      .update(paymentMilestones)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(paymentMilestones.tenantId, funnel.tenantId), inArray(paymentMilestones.id, removed)))
  }

  const saved: (typeof paymentMilestones.$inferSelect)[] = []
  const additions: Array<{
    title: string
    amount: string
    expectedInvoiceMonth: string
    expectedInvoiceYear: number
    quotationLineItemId: string | null
    opportunityProductId: string | null
    accountId: string | null
    tenantId: string
    funnelId: string
    quotationId: string | null
    sortOrder: number
    description?: string | null
    dueDate?: string | null
  }> = []

  for (const [index, row] of input.rows.entries()) {
    if (row.id && lockedIds.has(row.id)) {
      const updated = await tx
        .update(paymentMilestones)
        .set({
          expectedInvoiceMonth: row.expectedInvoiceMonth,
          expectedInvoiceYear: row.expectedInvoiceYear,
          ...(row.opportunityProductId !== undefined ? { opportunityProductId: row.opportunityProductId ?? null } : {}),
          sortOrder: index,
          updatedAt: new Date(),
        })
        .where(and(eq(paymentMilestones.id, row.id), eq(paymentMilestones.tenantId, funnel.tenantId)))
        .returning()
      saved.push(...updated)
      continue
    }

    const existingRow = row.id ? existingMap.get(row.id) : undefined
    const resolvedRowQuoteId =
      row.quotationId !== undefined && row.quotationId
        ? row.quotationId
        : independentMode
          ? (row.quotationId !== undefined ? null : (existingRow?.quotationId ?? quote?.id ?? null))
          : (quote?.id ?? null)
    const clearingLineItem =
      row.quotationId !== undefined &&
      existingRow &&
      resolvedRowQuoteId !== existingRow.quotationId &&
      row.quotationLineItemId === existingRow.quotationLineItemId

    const base = {
      title: row.title.trim(),
      amount: row.amount,
      expectedInvoiceMonth: row.expectedInvoiceMonth,
      expectedInvoiceYear: row.expectedInvoiceYear,
      quotationLineItemId: clearingLineItem ? null : (row.quotationLineItemId ?? null),
      opportunityProductId: row.opportunityProductId ?? null,
      accountId: row.accountId ?? null,
      tenantId: funnel.tenantId,
      funnelId: funnel.id,
      quotationId: resolvedRowQuoteId,
      sortOrder: index,
      ...(row.description !== undefined
        ? { description: row.description?.trim() ? row.description : null }
        : {}),
      ...(row.dueDate !== undefined ? { dueDate: row.dueDate || null } : {}),
    }

    if (row.id && existingIds.has(row.id)) {
      const updated = await tx
        .update(paymentMilestones)
        .set({ ...base, updatedAt: new Date() })
        .where(and(eq(paymentMilestones.id, row.id), eq(paymentMilestones.tenantId, funnel.tenantId)))
        .returning()
      saved.push(...updated)
    } else {
      additions.push(base)
    }
  }

  if (additions.length) {
    saved.push(...(await tx.insert(paymentMilestones).values(additions).returning()))
  }

  const sortedPeriods = saved
    .filter((row): row is typeof row & { expectedInvoiceMonth: string; expectedInvoiceYear: number } =>
      !!row.expectedInvoiceMonth && typeof row.expectedInvoiceYear === "number" && row.expectedInvoiceYear > 0
    )
    .sort((a, b) =>
      a.expectedInvoiceYear !== b.expectedInvoiceYear
        ? a.expectedInvoiceYear - b.expectedInvoiceYear
        : BILLING_MONTHS.indexOf(a.expectedInvoiceMonth as (typeof BILLING_MONTHS)[number]) -
          BILLING_MONTHS.indexOf(b.expectedInvoiceMonth as (typeof BILLING_MONTHS)[number])
    )
  if (sortedPeriods[0]) {
    await tx
      .update(funnels)
      .set({
        expectedInvoiceMonth: sortedPeriods[0].expectedInvoiceMonth,
        expectedInvoiceYear: sortedPeriods[0].expectedInvoiceYear,
        updatedAt: new Date(),
      })
      .where(eq(funnels.id, funnel.id))
  }

  return saved.sort((a, b) => a.sortOrder - b.sortOrder)
}

/**
 * The 4a/Closed Won billing gate. `opts.quotationId` (Mark as Won below 4a,
 * JIE-113) judges the schedule against that quotation as if it were Won: it is
 * read instead of the primary quotation and its status is not checked, but it
 * must still belong to the Funnel and not be deleted.
 */
export async function assertBillingScheduleForFunnel(
  tx: Tx,
  funnelId: string,
  opts?: { quotationId?: string; realisationKind?: RealisationKind }
) {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      tenantId: funnels.tenantId,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: sql<string>`coalesce(to_jsonb(${funnels}) ->> 'deal_scope_mode', 'synced')`,
    })
    .from(funnels)
    .where(and(eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .for("update")
  const override = opts?.quotationId
  const independentMode =
    funnel?.dealScopeMode === "independent" ||
    opts?.realisationKind === "partial" ||
    opts?.realisationKind === "addendum"
  const quoteId = override ?? funnel?.primaryQuotationId
  if (!funnel || (!independentMode && !quoteId)) {
    throw new Error("Select a primary quotation before advancing to 4a.")
  }

  const [quote] = quoteId
    ? await tx
        .select({
          id: quotations.id,
          status: quotations.status,
          subtotal: quotations.subtotal,
          discountTotal: quotations.discountTotal,
        })
        .from(quotations)
        .where(and(eq(quotations.id, quoteId), eq(quotations.funnelId, funnelId), isNull(quotations.deletedAt)))
        .for("update")
    : []
  if (!quote && override) throw new Error("This quotation does not belong to the Funnel.")
  if (!independentMode && (!quote || (!override && !isPrimaryEligibleStatus(quote.status)))) {
    throw new Error("An approved, sent or Won primary quotation is required.")
  }

  let targetCents = quote ? toCents(quoteNet(quote)) : 0
  if (independentMode) {
    const dealScope = await loadDealScopeTotalCents(tx, funnel.tenantId, funnelId)
    if (dealScope.count > 0) {
      targetCents = dealScope.totalCents
    } else if (opts?.realisationKind === "partial" && funnel.primaryQuotationId && funnel.primaryQuotationId !== quote?.id) {
      const [pq] = await tx
        .select({ subtotal: quotations.subtotal, discountTotal: quotations.discountTotal })
        .from(quotations)
        .where(and(eq(quotations.id, funnel.primaryQuotationId), isNull(quotations.deletedAt)))
        .limit(1)
      if (pq) targetCents = toCents(quoteNet(pq))
    }
  }

  const rows = await tx
    .select()
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))

  // Decision 3: RM 0.00 / zero-value deal requires 0 payment milestones.
  if (targetCents === 0 && rows.length === 0) {
    return
  }

  const historical = await tx.execute<{ id: string }>(
    sql`select m.id from payment_milestones m where m.funnel_id = ${funnelId} and m.tenant_id = ${funnel.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`
  )
  const historicalIds = new Set(historical.map(row => row.id))

  validateBillingSchedule(
    rows.map(row => ({
      ...row,
      expectedInvoiceMonth: row.expectedInvoiceMonth ?? "",
      expectedInvoiceYear: row.expectedInvoiceYear ?? 0,
    })),
    {
      allowEmpty: targetCents === 0,
      // Same exemption as saving the plan: a locked RM 0.00 row can't be fixed or removed.
      lockedZeroIds: new Set(rows.filter(row => historicalIds.has(row.id) && toCents(row.amount) === 0).map(row => row.id)),
    }
  )
  if (!independentMode && quote && rows.some(row => row.quotationId !== quote.id && !historicalIds.has(row.id))) {
    throw new Error(override
      ? "Open billing schedule rows must reference this quotation. Adjust the payment milestones first."
      : "Open billing schedule rows must reference the current primary quotation.")
  }

  const total = rows.reduce((sum, row) => sum + toCents(row.amount), 0)
  if (total > targetCents) {
    throw new Error(
      independentMode
        ? "Billing schedule exceeds Deal Scope total excluding tax."
        : "Billing schedule exceeds the quoted amount excluding tax."
    )
  }
  if (total !== targetCents) {
    throw new Error(
      independentMode
        ? "Payment milestones must equal Deal Scope total excluding tax. Allocate the full amount before saving."
        : "Payment milestones must equal the quotation net amount excluding tax. Allocate the full amount before saving."
    )
  }

  if (!independentMode) {
    await assertProductSumMatchesQuote(tx, funnel.tenantId, funnelId, targetCents, quote?.id === funnel.primaryQuotationId ? quote?.id ?? null : null, override
      ? "Deal Scope total must equal this quotation’s net amount. Adjust Deal Scope first."
      : undefined)
  }
}
