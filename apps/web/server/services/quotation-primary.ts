import "server-only"
import { and, eq, ne, isNull, inArray, desc, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { funnels, quotations, opportunityProducts } from "@/db/schema"
import { PRIMARY_ELIGIBLE_STATUSES } from "@/lib/quotation-primary"
import { syncOpportunityAmount } from "./value"
import { syncFunnelProductsFromQuote } from "./quote-sync"

/** Move open (uninvoiced, no finance history) milestones onto the new primary quotation. Synced Deal Scope only. */
export async function relinkOpenMilestones(tx: Tx, tenantId: string, funnelId: string, quotationId: string): Promise<void> {
  await tx.execute(sql`
    update payment_milestones m
    set quotation_id = ${quotationId},
        quotation_line_item_id = null,
        updated_at = now()
    where m.tenant_id = ${tenantId}
      and m.funnel_id = ${funnelId}
      and m.deleted_at is null
      and m.status <> 'invoiced'
      and not exists (
        select 1 from finance_docs d
        where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'
      )
      and (
        m.quotation_id is distinct from ${quotationId}
        or (
          m.quotation_line_item_id is not null
          and not exists (
            select 1 from quotation_line_items li
            where li.id = m.quotation_line_item_id and li.quotation_id = ${quotationId}
          )
        )
      )
  `)
}

export async function reassignPrimaryAfterRemoval(
  tx: Tx,
  ctx: Parameters<typeof syncOpportunityAmount>[1],
  funnelId: string,
  removedQuotationId: string
): Promise<void> {
  const [opp] = await tx
    .select({
      primaryQuotationId: funnels.primaryQuotationId,
      currency: funnels.currency,
      dealScopeMode: funnels.dealScopeMode,
    })
    .from(funnels)
    .where(eq(funnels.id, funnelId))
    .limit(1)
  if (opp?.primaryQuotationId !== removedQuotationId) return

  const [candidate] = await tx
    .select({ id: quotations.id })
    .from(quotations)
    .where(
      and(
        eq(quotations.funnelId, funnelId),
        ne(quotations.id, removedQuotationId),
        isNull(quotations.deletedAt),
        inArray(quotations.status, [...PRIMARY_ELIGIBLE_STATUSES]),
        ...(opp.currency ? [eq(quotations.currency, opp.currency)] : [])
      )
    )
    .orderBy(sql`case when ${quotations.status} = 'won' then 0 else 1 end`, desc(quotations.createdAt), desc(quotations.id))
    .limit(1)

  if (candidate) {
    await tx
      .update(quotations)
      .set({ isPrimary: false })
      .where(
        and(
          eq(quotations.funnelId, funnelId),
          ne(quotations.id, candidate.id)
        )
      )
    await tx
      .update(quotations)
      .set({ isPrimary: true })
      .where(eq(quotations.id, candidate.id))
    await tx
      .update(funnels)
      .set({ primaryQuotationId: candidate.id, updatedAt: new Date() })
      .where(eq(funnels.id, funnelId))
    // Synced quote -> opportunity products (Salesforce Quote Line Item ->
    // Opportunity Product behaviour).
    await syncFunnelProductsFromQuote(tx, ctx.tenantId, funnelId, candidate.id)
    if (opp.dealScopeMode !== "independent") await relinkOpenMilestones(tx, ctx.tenantId, funnelId, candidate.id)
  } else {
    // No eligible primary remains: clear the pointer. In `synced` mode reset amount
    // cleanly; in `independent` mode let syncOpportunityAmount recompute from Deal Scope.
    await tx
      .update(funnels)
      .set({
        primaryQuotationId: null,
        ...(opp.dealScopeMode === "synced" ? { amount: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(funnels.id, funnelId))
    await tx
      .update(opportunityProducts)
      .set({
        quotationId: null,
        quotationLineItemId: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(opportunityProducts.tenantId, ctx.tenantId),
          eq(opportunityProducts.funnelId, funnelId),
          eq(opportunityProducts.quotationId, removedQuotationId)
        )
      )
  }
  await syncOpportunityAmount(tx, ctx, funnelId)
}
