import "server-only"
import { eq, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { funnels } from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { recomputeOpportunityTotal } from "./opportunity-container"

/**
 * Net (ex-tax) value of a quotation = subtotal − discount.
 */
export function quoteNet(q: {
  subtotal: string | null
  discountTotal: string | null
}): string {
  const net = Number(q.subtotal ?? 0) - Number(q.discountTotal ?? 0)
  return (Number.isFinite(net) ? net : 0).toFixed(2)
}

/**
 * Sync funnels.amount strictly from its BOM (`opportunity_products`) total
 * (excl. tax). Sets amount to null when BOM is empty so the manual estimate
 * remains the fallback.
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
      status: funnels.status,
    })
    .from(funnels)
    .where(eq(funnels.id, funnelId))
    .limit(1)
  if (!opp) return

  const [sumRow] = await tx.execute<{ total: string; n: number }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${opp.tenantId} and funnel_id = ${funnelId}`
  )
  const nextAmount = sumRow && sumRow.n > 0 ? sumRow.total : null
  await tx
    .update(funnels)
    .set({
      amount: nextAmount,
      ...(opp.status === "won" && nextAmount !== null ? { estimatedAmount: nextAmount } : {}),
      updatedAt: new Date(),
    })
    .where(eq(funnels.id, funnelId))
  await recomputeOpportunityTotal(tx, ctx.tenantId, opp.opportunityId)

  if ((await getEntitledModuleMap()).finance) {
    const { syncIntercompanyMirror } = await import("./intercompany")
    await syncIntercompanyMirror(tx, funnelId)
  }
}

/** The current net value to use for a funnel (BOM total, else stored amount). */
export async function opportunityNetValue(
  tx: Tx,
  funnelId: string
): Promise<{ value: string; fromQuoteId: string | null; quoteNumber: string | null }> {
  const [opp] = await tx
    .select({
      tenantId: funnels.tenantId,
      amount: funnels.amount,
    })
    .from(funnels)
    .where(eq(funnels.id, funnelId))
    .limit(1)
  if (!opp) return { value: "0", fromQuoteId: null, quoteNumber: null }
  const [sumRow] = await tx.execute<{ total: string; n: number }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${opp.tenantId} and funnel_id = ${funnelId}`
  )
  if (sumRow && sumRow.n > 0) {
    return { value: sumRow.total, fromQuoteId: null, quoteNumber: null }
  }
  return { value: opp.amount ?? "0", fromQuoteId: null, quoteNumber: null }
}
