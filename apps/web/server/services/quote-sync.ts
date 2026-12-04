import "server-only"
import { projectQuoteProduct } from "./quote-sync-projection"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  opportunityProducts,
  quotations,
  quotationLineItems,
  products,
} from "@/db/schema"
import { quotationItemAllocations } from "@/lib/billing-schedule"
import { quoteNet } from "./value"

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
  quotationId: string
): Promise<void> {
  const [quote] = await tx
    .select({
      subtotal: quotations.subtotal,
      discountTotal: quotations.discountTotal,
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
    const values = projectQuoteProduct(
      {
        productId: line.productId,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        netTotal: netAmounts[i]?.billingAmount ?? line.lineTotal,
        discount: line.discountAmount,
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
