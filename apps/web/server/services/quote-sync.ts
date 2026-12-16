import "server-only"
import { projectQuoteProduct } from "./quote-sync-projection"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  funnels,
  opportunityProducts,
  quotations,
  quotationLineItems,
  products,
} from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { quotationItemAllocations } from "@/lib/billing-schedule"
import { recomputeOpportunityTotal } from "./opportunity-container"
import { getAccountFamily, isAccountInFamily } from "./account-family"
import { quoteNet, syncOpportunityAmount } from "./value"

/** Recompute `funnels.amount` (and container rollup) from Deal Scope rows. */
export async function recomputeFunnelAmountFromDealScope(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  ctx?: ServerContext
): Promise<string | null> {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      opportunityId: funnels.opportunityId,
      status: funnels.status,
      primaryQuotationId: funnels.primaryQuotationId,
    })
    .from(funnels)
    .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .limit(1)
  if (!funnel) return null
  const [sumRow] = await tx.execute<{ total: string; n: number }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${tenantId} and funnel_id = ${funnelId}`
  )
  let nextAmount: string | null = null
  if (sumRow && sumRow.n > 0) {
    nextAmount = sumRow.total
  } else if (funnel.primaryQuotationId) {
    const [pq] = await tx
      .select({ subtotal: quotations.subtotal, discountTotal: quotations.discountTotal })
      .from(quotations)
      .where(and(eq(quotations.id, funnel.primaryQuotationId), isNull(quotations.deletedAt)))
      .limit(1)
    if (pq) nextAmount = quoteNet(pq)
  }
  await tx
    .update(funnels)
    .set({
      amount: nextAmount,
      ...(funnel.status === "won" && nextAmount !== null ? { estimatedAmount: nextAmount } : {}),
      updatedAt: new Date(),
    })
    .where(eq(funnels.id, funnelId))
  await recomputeOpportunityTotal(tx, tenantId, funnel.opportunityId)
  if (ctx) {
    await syncOpportunityAmount(tx, ctx, funnelId)
  }
  return nextAmount
}

function effectiveSyncedDiscount(
  line: { quantity: string; unitPrice: string; discountAmount: string },
  netAmount: string,
  taxInclusive: boolean
): string {
  if (taxInclusive) return line.discountAmount
  const grossCents = Math.round(Number(line.quantity) * Number(line.unitPrice) * 100)
  const netCents = Math.round(Number(netAmount) * 100)
  return grossCents > netCents ? ((grossCents - netCents) / 100).toFixed(2) : line.discountAmount
}

/**
 * Mirrors Salesforce's synced-quote behaviour: the primary quotation's Quote Line
 * Items populate the funnel's Opportunity Products with ex-tax proportional net
 * amounts so SUM(opportunity_products.total_price) === quoteNet(primaryQuote).
 *
 * Updates matching rows (by `quotationLineItemId`) in place so any existing
 * `payment_milestones.opportunity_product_id` references survive re-syncing
 * (e.g., when sending a primary quotation).
 */
export async function syncFunnelProductsFromQuote(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  quotationId: string,
  opts?: { force?: boolean }
): Promise<void> {
  if (!opts?.force) {
    const [funnel] = await tx
      .select({ dealScopeMode: funnels.dealScopeMode })
      .from(funnels)
      .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
      .limit(1)
    if (funnel?.dealScopeMode === "independent") {
      return
    }
  }
  const [quote] = await tx
    .select({
      subtotal: quotations.subtotal,
      discountTotal: quotations.discountTotal,
      taxInclusive: quotations.taxInclusive,
      projectNatureCode: quotations.projectNatureCode,
    })
    .from(quotations)
    .where(
      and(
        eq(quotations.tenantId, tenantId),
        eq(quotations.id, quotationId),
        isNull(quotations.deletedAt)
      )
    )
    .limit(1)

  const lines = await tx
    .select({
      id: quotationLineItems.id,
      accountId: quotationLineItems.accountId,
      productId: quotationLineItems.productId,
      projectNatureCode: quotationLineItems.projectNatureCode,
      description: quotationLineItems.description,
      quantity: quotationLineItems.quantity,
      unitPrice: quotationLineItems.unitPrice,
      discountAmount: quotationLineItems.discountAmount,
      lineSubtotal: quotationLineItems.lineSubtotal,
      lineTotal: quotationLineItems.lineTotal,
      uom: quotationLineItems.uom,
      sortOrder: quotationLineItems.sortOrder,
      productCategory: products.productCode,
    })
    .from(quotationLineItems)
    .leftJoin(products, eq(quotationLineItems.productId, products.id))
    .where(
      and(
        eq(quotationLineItems.tenantId, tenantId),
        eq(quotationLineItems.quotationId, quotationId)
      )
    )
    .orderBy(asc(quotationLineItems.sortOrder), asc(quotationLineItems.id))

  const existingRows = await tx
    .select({
      id: opportunityProducts.id,
      quotationLineItemId: opportunityProducts.quotationLineItemId,
      productId: opportunityProducts.productId,
      description: opportunityProducts.description,
    })
    .from(opportunityProducts)
    .where(
      and(
        eq(opportunityProducts.tenantId, tenantId),
        eq(opportunityProducts.funnelId, funnelId)
      )
    )

  if (lines.length === 0) {
    if (existingRows.length > 0) {
      await tx
        .delete(opportunityProducts)
        .where(
          and(
            eq(opportunityProducts.tenantId, tenantId),
            eq(opportunityProducts.funnelId, funnelId)
          )
        )
    }
    return
  }

  const netAmounts = quote
    ? quotationItemAllocations(
        lines.map((l) => ({
          id: l.id,
          description: l.description,
          lineSubtotal: l.lineSubtotal,
        })),
        String(quoteNet(quote))
      )
    : lines.map((l) => ({ id: l.id, description: l.description, billingAmount: l.lineTotal }))

  const existingByLineId = new Map<string, string>()
  for (const row of existingRows) {
    if (row.quotationLineItemId && !existingByLineId.has(row.quotationLineItemId)) {
      existingByLineId.set(row.quotationLineItemId, row.id)
    }
  }

  const retainedIds = new Set<string>()
  // Pass 1 claims rows by exact quotation line; pass 2 reuses an unclaimed row for the
  // same product and description, so milestone links survive a revision.
  const rowForLine = new Map<string, string>()
  const claimed = new Set<string>()
  for (const line of lines) {
    const id = existingByLineId.get(line.id)
    if (id && !claimed.has(id)) { rowForLine.set(line.id, id); claimed.add(id) }
  }
  for (const line of lines) {
    if (rowForLine.has(line.id)) continue
    const key = `${line.productId ?? ""}|${line.description.trim()}`
    const row = existingRows.find(r => !claimed.has(r.id) && `${r.productId ?? ""}|${(r.description ?? "").trim()}` === key)
    if (row) { rowForLine.set(line.id, row.id); claimed.add(row.id) }
  }
  const inserts: ReturnType<typeof projectQuoteProduct>[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const netAmount = netAmounts[i]?.billingAmount ?? line.lineTotal
    const values = projectQuoteProduct(
      {
        productId: line.productId,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        netTotal: netAmount,
        discount: effectiveSyncedDiscount(line, netAmount, Boolean(quote?.taxInclusive)),
        accountId: line.accountId,
        quotationId,
        quotationLineItemId: line.id,
        projectNatureCode: line.projectNatureCode ?? quote?.projectNatureCode ?? null,
        uom: line.uom,
        productCategory: line.productCategory,
        sortOrder: line.sortOrder,
      },
      tenantId,
      funnelId
    )
    const existingId = rowForLine.get(line.id)
    if (existingId) {
      retainedIds.add(existingId)
      await tx
        .update(opportunityProducts)
        .set({ ...values, updatedAt: new Date() })
        .where(
          and(
            eq(opportunityProducts.tenantId, tenantId),
            eq(opportunityProducts.id, existingId)
          )
        )
    } else {
      inserts.push(values)
    }
  }

  const removedIds = existingRows
    .map((r) => r.id)
    .filter((id) => !retainedIds.has(id))
  if (removedIds.length > 0) {
    await tx
      .delete(opportunityProducts)
      .where(
        and(
          eq(opportunityProducts.tenantId, tenantId),
          inArray(opportunityProducts.id, removedIds)
        )
      )
  }

  if (inserts.length > 0) {
    await tx.insert(opportunityProducts).values(inserts)
  }
}

/**
 * Append a Realised addendum quotation's ex-tax proportional lines onto
 * Deal Scope without disturbing existing rows, and switch the Funnel to
 * `deal_scope_mode = 'independent'`.
 */
export async function appendQuotationToDealScope(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  quotationId: string,
  ctx?: ServerContext
): Promise<void> {
  const [quote] = await tx
    .select({
      subtotal: quotations.subtotal,
      discountTotal: quotations.discountTotal,
      taxInclusive: quotations.taxInclusive,
      projectNatureCode: quotations.projectNatureCode,
      billToAccountId: quotations.billToAccountId,
    })
    .from(quotations)
    .where(
      and(
        eq(quotations.tenantId, tenantId),
        eq(quotations.id, quotationId),
        isNull(quotations.deletedAt)
      )
    )
    .limit(1)

  const lines = await tx
    .select({
      id: quotationLineItems.id,
      accountId: quotationLineItems.accountId,
      productId: quotationLineItems.productId,
      projectNatureCode: quotationLineItems.projectNatureCode,
      description: quotationLineItems.description,
      quantity: quotationLineItems.quantity,
      unitPrice: quotationLineItems.unitPrice,
      discountAmount: quotationLineItems.discountAmount,
      lineSubtotal: quotationLineItems.lineSubtotal,
      lineTotal: quotationLineItems.lineTotal,
      uom: quotationLineItems.uom,
      sortOrder: quotationLineItems.sortOrder,
      productCategory: products.productCode,
    })
    .from(quotationLineItems)
    .leftJoin(products, eq(quotationLineItems.productId, products.id))
    .where(
      and(
        eq(quotationLineItems.tenantId, tenantId),
        eq(quotationLineItems.quotationId, quotationId)
      )
    )
    .orderBy(asc(quotationLineItems.sortOrder), asc(quotationLineItems.id))

  // Replace any prior Deal Scope rows owned by this specific quotation idempotently.
  await tx
    .delete(opportunityProducts)
    .where(
      and(
        eq(opportunityProducts.tenantId, tenantId),
        eq(opportunityProducts.funnelId, funnelId),
        eq(opportunityProducts.quotationId, quotationId)
      )
    )

  if (lines.length > 0) {
    const [funnel] = await tx
      .select({ accountId: funnels.accountId })
      .from(funnels)
      .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
      .limit(1)
    const family =
      funnel?.accountId && (quote?.billToAccountId || lines.some((l) => Boolean(l.accountId)))
        ? await getAccountFamily(tx, tenantId, funnel.accountId)
        : null
    const billToSubaccountId =
      quote?.billToAccountId && isAccountInFamily(family, quote.billToAccountId)
        ? quote.billToAccountId
        : null
    const [maxOrderRow] = await tx.execute<{ nextOrder: number }>(
      sql`select coalesce(max(sort_order), -1)::int + 1 as "nextOrder" from opportunity_products where tenant_id = ${tenantId} and funnel_id = ${funnelId}`
    )
    const startOrder = maxOrderRow?.nextOrder ?? 0
    const netAmounts = quote
      ? quotationItemAllocations(
          lines.map((l) => ({
            id: l.id,
            description: l.description,
            lineSubtotal: l.lineSubtotal,
          })),
          String(quoteNet(quote))
        )
      : lines.map((l) => ({ id: l.id, description: l.description, billingAmount: l.lineTotal }))

    const inserts = lines.map((line, i) => {
      const netAmount = netAmounts[i]?.billingAmount ?? line.lineTotal
      return projectQuoteProduct(
        {
          productId: line.productId,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
          netTotal: netAmount,
          discount: effectiveSyncedDiscount(line, netAmount, Boolean(quote?.taxInclusive)),
          accountId:
            (line.accountId && isAccountInFamily(family, line.accountId) ? line.accountId : null) ??
            billToSubaccountId,
          quotationId,
          quotationLineItemId: line.id,
          projectNatureCode: line.projectNatureCode ?? quote?.projectNatureCode ?? null,
          uom: line.uom,
          productCategory: line.productCategory,
          sortOrder: startOrder + i,
        },
        tenantId,
        funnelId
      )
    })
    await tx.insert(opportunityProducts).values(inserts)
  }

  await tx
    .update(funnels)
    .set({ dealScopeMode: "independent", updatedAt: new Date() })
    .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId)))
  await recomputeFunnelAmountFromDealScope(tx, tenantId, funnelId, ctx)
}

/** Remove Deal Scope rows contributed by an addendum quotation and recompute Funnel total. */
export async function removeQuotationFromDealScope(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  quotationId: string,
  ctx?: ServerContext
): Promise<void> {
  await tx
    .delete(opportunityProducts)
    .where(
      and(
        eq(opportunityProducts.tenantId, tenantId),
        eq(opportunityProducts.funnelId, funnelId),
        eq(opportunityProducts.quotationId, quotationId)
      )
    )
  await recomputeFunnelAmountFromDealScope(tx, tenantId, funnelId, ctx)
}
