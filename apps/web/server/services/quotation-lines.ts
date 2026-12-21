import 'server-only'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Tx } from '@/db'
import { quotationLineItems, paymentMilestones } from '@/db/schema'
import type { LineInput } from '@/app/(app)/quotations/actions'
import type { computeQuotation } from './quotation-math'

/** Keep line identities stable so billing sources survive ordinary draft saves. */
export async function updateQuotationLines(
  tx: Tx,
  tenantId: string,
  quotationId: string,
  lines: LineInput[],
  totals: ReturnType<typeof computeQuotation>,
  taxSettingId: string | null,
  opts?: { isPrimary?: boolean; dealScopeMode?: string | null; funnelId?: string; previousNetCents?: number }
) {
  const stored = await tx
    .select()
    .from(quotationLineItems)
    .where(and(eq(quotationLineItems.quotationId, quotationId), eq(quotationLineItems.tenantId, tenantId)))
  const ids = lines.flatMap((line) => (line.lineId ? [line.lineId] : []))
  if (new Set(ids).size !== ids.length || ids.some((id) => !stored.some((line) => line.id === id))) {
    throw new Error('Quotation item is invalid. Reload the quotation and try again.')
  }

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
        eq(paymentMilestones.quotationId, quotationId),
        eq(paymentMilestones.tenantId, tenantId),
        isNull(paymentMilestones.deletedAt)
      )
    )

  const removed = stored.filter((line) => !ids.includes(line.id)).map((line) => line.id)
  const lockedRows = schedule.filter((row) => row.status === 'invoiced' || Boolean(row.hasFinanceHistory))

  if (lockedRows.some((row) => row.quotationLineItemId && removed.includes(row.quotationLineItemId))) {
    throw new Error('A quotation item is used by an invoiced or finance-locked milestone and cannot be removed.')
  }

  const netCents = Math.round((totals.subtotal - totals.discountTotal) * 100)
  const lockedSumCents = lockedRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0)
  const decreased = opts?.previousNetCents === undefined || netCents < opts.previousNetCents
  if (lockedSumCents > netCents && decreased) {
    throw new Error('Quoted amount excluding tax cannot be less than already invoiced or finance-locked milestones.')
  }

  // Clear stale line-item FKs on unlocked milestones when removing an uninvoiced quotation item (Decision 2 Option A+).
  if (removed.length > 0 && schedule.length > 0) {
    const unlockedIdsToClear = schedule
      .filter((row) => row.status !== 'invoiced' && !row.hasFinanceHistory && row.quotationLineItemId && removed.includes(row.quotationLineItemId))
      .map((row) => row.id)
    if (unlockedIdsToClear.length > 0) {
      await tx
        .update(paymentMilestones)
        .set({ quotationLineItemId: null, updatedAt: new Date() })
        .where(and(eq(paymentMilestones.tenantId, tenantId), inArray(paymentMilestones.id, unlockedIdsToClear)))
    }
  }

  // Decision 2 Option A+: if Primary synced quotation has 1 unlocked milestone on the Funnel (0 locked), keep it synced on price edits.
  if (
    opts?.isPrimary &&
    opts?.dealScopeMode !== 'independent' &&
    schedule.length === 1 &&
    lockedRows.length === 0 &&
    netCents > 0
  ) {
    const totalFunnelMilestones = opts.funnelId
      ? await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from payment_milestones where funnel_id = ${opts.funnelId} and tenant_id = ${tenantId} and deleted_at is null`
        )
      : [{ n: 1 }]
    if ((totalFunnelMilestones[0]?.n ?? 1) === 1) {
      await tx
        .update(paymentMilestones)
        .set({ amount: (netCents / 100).toFixed(2), updatedAt: new Date() })
        .where(and(eq(paymentMilestones.id, schedule[0].id), eq(paymentMilestones.tenantId, tenantId)))
    }
  }

  if (removed.length) {
    await tx
      .delete(quotationLineItems)
      .where(and(eq(quotationLineItems.quotationId, quotationId), inArray(quotationLineItems.id, removed)))
  }

  const result: string[] = []
  for (const [i, line] of lines.entries()) {
    const values = {
      accountId: line.accountId?.trim() || null,
      productId: line.productId?.trim() || null,
      projectNatureCode: line.projectNatureCode?.trim() || null,
      uom: line.uom?.trim() || null,
      description: line.description,
      quantity: line.quantity || '0',
      unitPrice: line.unitPrice || '0',
      discountAmount: line.discountAmount || '0',
      taxSettingId,
      lineSubtotal: totals.lines[i].lineSubtotal.toFixed(2),
      lineTax: totals.lines[i].lineTax.toFixed(2),
      lineTotal: totals.lines[i].lineTotal.toFixed(2),
      sortOrder: i,
    }
    if (line.lineId) {
      await tx
        .update(quotationLineItems)
        .set(values)
        .where(
          and(
            eq(quotationLineItems.id, line.lineId),
            eq(quotationLineItems.quotationId, quotationId),
            eq(quotationLineItems.tenantId, tenantId)
          )
        )
      result.push(line.lineId)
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
