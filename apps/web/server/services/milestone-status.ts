import "server-only"
import { and, eq, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { funnels, paymentMilestones, pipelineStages, quotations } from "@/db/schema"
import { quoteNet } from "@/server/services/value"
import { isPaymentMilestoneEligible } from "@/lib/payment-milestone-lifecycle"

/** Lock the funnel to serialize schedule creation/invoicing with stage changes. */
export async function milestoneContextForFunnel(
  tx: Tx,
  funnelId: string | null | undefined
) {
  if (!funnelId) throw new Error("Payment milestones require a Won quotation and a funnel at 4a or Closed Won.")
  const [funnel] = await tx
    .select({
      tenantId: funnels.tenantId,
      stageCode: pipelineStages.code,
      stageKind: pipelineStages.kind,
      funnelStatus: funnels.status,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: sql<string>`coalesce(to_jsonb(${funnels}) ->> 'deal_scope_mode', 'synced')`,
    })
    .from(funnels)
    .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
    .where(and(eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .limit(1)
    .for("update", { of: funnels })
  if (!funnel) {
    throw new Error("Payment milestones require a Won quotation and a funnel at 4a or Closed Won.")
  }

  const wonQuotes = await tx
    .select({
      id: quotations.id,
      status: quotations.status,
      subtotal: quotations.subtotal,
      discountTotal: quotations.discountTotal,
    })
    .from(quotations)
    .where(
      and(
        eq(quotations.funnelId, funnelId),
        eq(quotations.tenantId, funnel.tenantId),
        eq(quotations.status, "won"),
        isNull(quotations.deletedAt)
      )
    )

  if (
    !isPaymentMilestoneEligible({
      stageCode: funnel.stageCode,
      stageKind: funnel.stageKind,
      funnelStatus: funnel.funnelStatus,
      quotationStatus: wonQuotes[0]?.status ?? null,
    })
  ) {
    throw new Error("Payment milestones require a Won quotation and a funnel at 4a or Closed Won.")
  }

  let value: string
  if (wonQuotes.length === 1 && funnel.dealScopeMode !== "independent") {
    value = quoteNet(wonQuotes[0])
  } else {
    let scopeTotalCents = 0
    const [hasScopeTable] = await tx.execute<{ exists: boolean }>(
      sql`select exists(select 1 from information_schema.tables where table_schema = current_schema() and table_name = 'opportunity_products') as "exists"`
    )
    if (hasScopeTable?.exists) {
      const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
        sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${funnel.tenantId} and funnel_id = ${funnelId}`
      )
      if (scopeAgg && scopeAgg.n > 0) {
        scopeTotalCents = Math.round(Number(scopeAgg.total || 0) * 100)
      }
    }
    if (scopeTotalCents > 0) {
      value = (scopeTotalCents / 100).toFixed(2)
    } else if (wonQuotes.length > 0) {
      const wonCents = wonQuotes.reduce(
        (sum, q) => sum + Math.round(Number(quoteNet({ subtotal: q.subtotal ?? "0", discountTotal: q.discountTotal ?? "0" })) * 100),
        0
      )
      value = (wonCents / 100).toFixed(2)
    } else {
      const [msAgg] = await tx
        .select({ total: sql<string>`coalesce(sum(${paymentMilestones.amount}), 0)::text` })
        .from(paymentMilestones)
        .where(and(eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
      value = (Math.round(Number(msAgg?.total ?? 0) * 100) / 100).toFixed(2)
    }
  }

  return {
    status: "pending_invoicing" as const,
    quotationId:
      wonQuotes.length === 1
        ? wonQuotes[0].id
        : (funnel.primaryQuotationId ?? wonQuotes[0]?.id ?? null),
    value,
  }
}

export async function milestoneStatusForFunnel(tx: Tx, funnelId: string | null | undefined): Promise<"pending_invoicing"> {
  return (await milestoneContextForFunnel(tx, funnelId)).status
}
