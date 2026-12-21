import "server-only"
import { and, eq, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { funnels } from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { recomputeOpportunityTotal } from "./opportunity-container"
import { syncOpportunityAmount } from "./value"

/** Recompute `funnels.amount` (and container rollup) strictly from BOM rows. */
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
    })
    .from(funnels)
    .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .limit(1)
  if (!funnel) return null
  const [sumRow] = await tx.execute<{ total: string; n: number }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::numeric(14,2)::text as total from opportunity_products where tenant_id = ${tenantId} and funnel_id = ${funnelId}`
  )
  const nextAmount = sumRow && sumRow.n > 0 ? sumRow.total : null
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
