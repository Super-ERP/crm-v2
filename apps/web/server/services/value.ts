import "server-only"
import { and, eq, isNull, notInArray, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { quotations, funnels } from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { recomputeOpportunityTotal } from "./opportunity-container"

/**
 * Quote statuses that must never drive an opportunity's value/forecast: a
 * deleted, rejected, expired or voided proposal is not a live commitment.
 */
const NON_VALUE_QUOTE_STATUS: ("rejected" | "expired" | "void")[] = [
  "rejected",
  "expired",
  "void",
]

/**
 * Net (ex-tax) value of a quotation = subtotal − discount. This is the single
 * source of truth for a deal's value (tax is a pass-through, not revenue).
 */
export function quoteNet(q: {
  subtotal: string | null
  discountTotal: string | null
}): string {
  const net = Number(q.subtotal ?? 0) - Number(q.discountTotal ?? 0)
  return (Number.isFinite(net) ? net : 0).toFixed(2)
}

/**
 * Sync funnels.amount to its primary quotation's net value. Call after
 * any change to which quote is primary, or to the primary quote's totals.
 * No-op when the opportunity has no primary quotation (the manual estimate
 * stays until a quote exists).
 */
export async function syncOpportunityAmount(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string
): Promise<void> {
  const [opp] = await tx
    .select({
      tenantId: funnels.tenantId,
      opportunityId: funnels.opportunityId,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: funnels.dealScopeMode,
      status: funnels.status,
    })
    .from(funnels)
    .where(eq(funnels.id, funnelId))
    .limit(1)
  if (opp?.dealScopeMode === "independent") {
    const [sumRow] = await tx.execute<{ total: string; n: number }>(
      sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${opp.tenantId} and funnel_id = ${funnelId}`
    )
    if (sumRow && sumRow.n > 0) {
      await tx
        .update(funnels)
        .set({
          amount: sumRow.total,
          ...(opp.status === "won" ? { estimatedAmount: sumRow.total } : {}),
          updatedAt: new Date(),
        })
        .where(eq(funnels.id, funnelId))
      await recomputeOpportunityTotal(tx, ctx.tenantId, opp.opportunityId)
    }
  } else if (opp?.primaryQuotationId) {
    const [q] = await tx
      .select({
        subtotal: quotations.subtotal,
        discountTotal: quotations.discountTotal,
      })
      .from(quotations)
      .where(
        and(
          eq(quotations.id, opp.primaryQuotationId),
          isNull(quotations.deletedAt),
          notInArray(quotations.status, NON_VALUE_QUOTE_STATUS)
        )
      )
      .limit(1)
    if (q) {
      const nextNet = quoteNet(q)
      await tx
        .update(funnels)
        .set({
          amount: nextNet,
          ...(opp.status === "won" ? { estimatedAmount: nextNet } : {}),
        })
        .where(eq(funnels.id, funnelId))
      await recomputeOpportunityTotal(tx, ctx.tenantId, opp.opportunityId)
    }
  } else if (opp?.opportunityId) {
    await recomputeOpportunityTotal(tx, ctx.tenantId, opp.opportunityId)
  }
  // Every quote-driven value change pipelines through here, so this is the one
  // choke point that keeps the partner-facing intercompany mirror's quoted
  // amount aligned. No-op for non-intercompany deals. Loaded lazily so this
  // next-free service carries no static dependency on the finance plugin.
  if ((await getEntitledModuleMap()).finance) {
    const { syncIntercompanyMirror } = await import("./intercompany")
    await syncIntercompanyMirror(tx, funnelId)
  }
}

/** The current net value to use for an opportunity (primary quote net, else manual amount). */
export async function opportunityNetValue(
  tx: Tx,
  funnelId: string
): Promise<{ value: string; fromQuoteId: string | null; quoteNumber: string | null }> {
  const [opp] = await tx
    .select({
      tenantId: funnels.tenantId,
      amount: funnels.amount,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: funnels.dealScopeMode,
    })
    .from(funnels)
    .where(eq(funnels.id, funnelId))
    .limit(1)
  if (opp?.dealScopeMode === "independent") {
    const [sumRow] = await tx.execute<{ total: string; n: number }>(
      sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${opp.tenantId} and funnel_id = ${funnelId}`
    )
    if (sumRow && sumRow.n > 0) {
      return { value: sumRow.total, fromQuoteId: null, quoteNumber: null }
    }
  }
  if (opp?.primaryQuotationId) {
    const [q] = await tx
      .select({
        subtotal: quotations.subtotal,
        discountTotal: quotations.discountTotal,
        quoteNumber: quotations.quoteNumber,
      })
      .from(quotations)
      .where(
        and(
          eq(quotations.id, opp.primaryQuotationId),
          isNull(quotations.deletedAt),
          notInArray(quotations.status, NON_VALUE_QUOTE_STATUS)
        )
      )
      .limit(1)
    if (q)
      return {
        value: quoteNet(q),
        fromQuoteId: opp.primaryQuotationId,
        quoteNumber: q.quoteNumber,
      }
  }
  return { value: opp?.amount ?? "0", fromQuoteId: null, quoteNumber: null }
}
