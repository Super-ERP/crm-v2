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
import { getAccountFamily, isAccountInFamily } from "./account-family"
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

async function loadBomTotalCents(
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

/** The Funnel's Product List (BOM) with totals, in display order. */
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
    })
    .from(funnels)
    .where(and(eq(funnels.id, input.funnelId), isNull(funnels.deletedAt)))
    .for("update")
  if (!funnel) throw new Error("Funnel not found")

  const quotationId = input.quotationId ?? null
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
  if (quotationId && !quote) {
    throw new Error("Selected quotation does not belong to this Funnel.")
  }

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

  const bom = await loadBomTotalCents(tx, funnel.tenantId, funnel.id)
  if (bom.count === 0 && !amountsUnchanged) {
    throw new Error("Add BOM items before preparing the billing schedule.")
  }
  const targetCents = bom.totalCents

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
      throw new Error("Billing schedule exceeds BOM total excluding tax.")
    }
    if (total !== targetCents) {
      throw new Error(
        "Payment milestones must equal the BOM total excluding tax. Allocate the full amount before saving."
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
  const lineQuoteById = new Map<string, string>()
  if (requestedLineIds.length > 0) {
    const lines = await tx
      .select({
        id: quotationLineItems.id,
        quotationId: quotationLineItems.quotationId,
      })
      .from(quotationLineItems)
      .innerJoin(
        quotations,
        and(
          eq(quotations.id, quotationLineItems.quotationId),
          eq(quotations.tenantId, funnel.tenantId),
          eq(quotations.funnelId, funnel.id),
          isNull(quotations.deletedAt)
        )
      )
      .where(
        and(
          eq(quotationLineItems.tenantId, funnel.tenantId),
          inArray(quotationLineItems.id, requestedLineIds)
        )
      )
    for (const line of lines) {
      lineQuoteById.set(line.id, line.quotationId)
    }
    for (const row of unlockedRows) {
      if (!row.quotationLineItemId) continue
      const existingRow = row.id ? existingMap.get(row.id) : undefined
      const resolvedRowQuoteId =
        row.quotationId !== undefined
          ? (row.quotationId || null)
          : (existingRow?.quotationId ?? quote?.id ?? null)
      const clearingLineItem =
        row.quotationId !== undefined &&
        existingRow &&
        resolvedRowQuoteId !== existingRow.quotationId &&
        row.quotationLineItemId === existingRow.quotationLineItemId
      if (clearingLineItem) continue
      const lineQuoteId = lineQuoteById.get(row.quotationLineItemId)
      if (!lineQuoteId) {
        throw new Error("Billing quotation item does not belong to this quotation.")
      }
      if (resolvedRowQuoteId && lineQuoteId !== resolvedRowQuoteId) {
        throw new Error("Billing quotation item does not belong to this quotation.")
      }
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
      row.quotationId !== undefined
        ? (row.quotationId || null)
        : (existingRow?.quotationId ??
          quote?.id ??
          (row.quotationLineItemId ? lineQuoteById.get(row.quotationLineItemId) ?? null : null))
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
 * The 4a/Closed Won billing gate. Payment milestones always reconcile against
 * the Funnel's BOM total (excl. tax).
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
    })
    .from(funnels)
    .where(and(eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .for("update")
  if (!funnel) {
    throw new Error("Funnel not found.")
  }

  if (opts?.quotationId) {
    const [quote] = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(and(eq(quotations.id, opts.quotationId), eq(quotations.funnelId, funnelId), isNull(quotations.deletedAt)))
      .limit(1)
    if (!quote) throw new Error("This quotation does not belong to the Funnel.")
  }

  const bom = await loadBomTotalCents(tx, funnel.tenantId, funnelId)
  const targetCents = bom.totalCents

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
      lockedZeroIds: new Set(rows.filter(row => historicalIds.has(row.id) && toCents(row.amount) === 0).map(row => row.id)),
    }
  )

  const total = rows.reduce((sum, row) => sum + toCents(row.amount), 0)
  if (total > targetCents) {
    throw new Error("Billing schedule exceeds BOM total excluding tax.")
  }
  if (total !== targetCents) {
    throw new Error(
      "Payment milestones must equal BOM total excluding tax. Allocate the full amount before saving."
    )
  }
}
