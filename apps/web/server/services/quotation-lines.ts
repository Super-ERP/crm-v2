import "server-only"
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { quotationLineItems, paymentMilestones } from "@/db/schema"
import type { computeQuotation } from "./quotation-math"

export type AuthoritativeBomLine = {
  opportunityProductId: string | null
  accountId: string | null
  productId: string | null
  projectNatureCode: string | null
  uom: string | null
  description: string
  quantity: string
  unitPrice: string
  discountAmount: string
}

/**
 * Replace/sync quotation line items from authoritative Funnel BOM rows while
 * preserving existing row identities (by `opportunityProductId`) so billing
 * links survive saves cleanly.
 */
export async function updateQuotationLines(
  tx: Tx,
  tenantId: string,
  quotationId: string,
  lines: AuthoritativeBomLine[],
  totals: ReturnType<typeof computeQuotation>,
  taxSettingId: string | null,
  opts?: { previousNetCents?: number }
) {
  const stored = await tx
    .select()
    .from(quotationLineItems)
    .where(and(eq(quotationLineItems.quotationId, quotationId), eq(quotationLineItems.tenantId, tenantId)))

  const storedByBomId = new Map<string, (typeof stored)[number]>()
  for (const row of stored) {
    if (row.opportunityProductId && !storedByBomId.has(row.opportunityProductId)) {
      storedByBomId.set(row.opportunityProductId, row)
    }
  }
  const matchedIds = new Set<string>()
  const planned = lines.map((line) => {
    const match = line.opportunityProductId ? storedByBomId.get(line.opportunityProductId) : undefined
    if (match) matchedIds.add(match.id)
    return { line, existingId: match?.id }
  })

  const storedIds = stored.map((line) => line.id)
  const schedule = await tx
    .select({
      id: paymentMilestones.id,
      status: paymentMilestones.status,
      amount: paymentMilestones.amount,
      quotationLineItemId: paymentMilestones.quotationLineItemId,
      hasFinanceHistory: sql<boolean>`exists(select 1 from finance_docs d where d.milestone_id = "payment_milestones"."id" and d.tenant_id = "payment_milestones"."tenant_id" and d.status <> 'cancelled')`,
    })
    .from(paymentMilestones)
    .where(
      and(
        eq(paymentMilestones.tenantId, tenantId),
        isNull(paymentMilestones.deletedAt),
        storedIds.length > 0
          ? or(
              eq(paymentMilestones.quotationId, quotationId),
              inArray(paymentMilestones.quotationLineItemId, storedIds)
            )
          : eq(paymentMilestones.quotationId, quotationId)
      )
    )

  const removed = stored.filter((line) => !matchedIds.has(line.id)).map((line) => line.id)
  const lockedRows = schedule.filter((row) => row.status === "invoiced" || Boolean(row.hasFinanceHistory))

  if (lockedRows.some((row) => row.quotationLineItemId && removed.includes(row.quotationLineItemId))) {
    throw new Error("A quotation item is used by an invoiced or finance-locked milestone and cannot be removed.")
  }

  const netCents = Math.round((totals.subtotal - totals.discountTotal) * 100)
  const lockedSumCents = lockedRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0)
  const decreased = opts?.previousNetCents === undefined || netCents < opts.previousNetCents
  if (lockedSumCents > netCents && decreased) {
    throw new Error("Quoted amount excluding tax cannot be less than already invoiced or finance-locked milestones.")
  }

  if (removed.length > 0 && schedule.length > 0) {
    const unlockedIdsToClear = schedule
      .filter((row) => row.status !== "invoiced" && !row.hasFinanceHistory && row.quotationLineItemId && removed.includes(row.quotationLineItemId))
      .map((row) => row.id)
    if (unlockedIdsToClear.length > 0) {
      await tx
        .update(paymentMilestones)
        .set({ quotationLineItemId: null, updatedAt: new Date() })
        .where(and(eq(paymentMilestones.tenantId, tenantId), inArray(paymentMilestones.id, unlockedIdsToClear)))
    }
  }

  if (removed.length) {
    await tx
      .delete(quotationLineItems)
      .where(and(eq(quotationLineItems.quotationId, quotationId), inArray(quotationLineItems.id, removed)))
  }

  const result: string[] = []
  for (const [i, entry] of planned.entries()) {
    const { line, existingId } = entry
    const values = {
      opportunityProductId: line.opportunityProductId,
      accountId: line.accountId?.trim() || null,
      productId: line.productId?.trim() || null,
      projectNatureCode: line.projectNatureCode?.trim() || null,
      uom: line.uom?.trim() || null,
      description: line.description,
      quantity: line.quantity || "0",
      unitPrice: line.unitPrice || "0",
      discountAmount: line.discountAmount || "0",
      taxSettingId,
      lineSubtotal: totals.lines[i].lineSubtotal.toFixed(2),
      lineTax: totals.lines[i].lineTax.toFixed(2),
      lineTotal: totals.lines[i].lineTotal.toFixed(2),
      sortOrder: i,
    }
    if (existingId) {
      await tx
        .update(quotationLineItems)
        .set(values)
        .where(
          and(
            eq(quotationLineItems.id, existingId),
            eq(quotationLineItems.quotationId, quotationId),
            eq(quotationLineItems.tenantId, tenantId)
          )
        )
      result.push(existingId)
    } else {
      const [created] = await tx
        .insert(quotationLineItems)
        .values({ ...values, tenantId, quotationId })
        .returning({ id: quotationLineItems.id })
      result.push(created.id)
    }
  }
  return result
}
