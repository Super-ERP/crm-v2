"use server"

import { lockRecordVoidGraph } from "@/server/services/record-void-lock"

import { and, asc, eq, isNull } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { withTenant } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { runAction, type ActionResult } from "@/lib/action-result"
import { tenantDefaultCurrency } from "@/server/services/tenant-currency"
import { writeAudit } from "@/server/audit"
import {
  visibleMemberIds,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { dealCosts, funnels } from "@/db/schema"

export type DealCostRow = typeof dealCosts.$inferSelect

export type DealCostInput = {
  category?: string | null
  contractYear?: number | null
  partyKind?: "supplier" | "partner" | "partner_supplier"
  supplierName?: string | null
  poNumber?: string | null
  currency?: string | null
  amount?: string | null
  exchangeRate?: string | null
  notes?: string | null
}

function clean(v?: string | null): string | null {
  const t = (v ?? "").trim()
  return t.length ? t : null
}

/** amountBase = amount × exchangeRate, rounded to 2dp. */
function baseAmount(amount?: string | null, rate?: string | null): string {
  const a = Number(amount ?? 0)
  const r = Number(rate ?? 1)
  const base = (Number.isFinite(a) ? a : 0) * (Number.isFinite(r) && r > 0 ? r : 1)
  return base.toFixed(2)
}

/** Record-level gate: the caller must own/manage the parent opportunity. */
async function assertOppAccess(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  ctx: Parameters<Parameters<typeof withTenant>[1]>[1],
  funnelId: string,
  lock = false
): Promise<void> {
  const query = tx
    .select({ ownerMemberId: funnels.ownerMemberId })
    .from(funnels)
    .where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
    .limit(1)
  const [opp] = await (lock ? query.for("update") : query)
  if (!opp) throw new Error("Funnel not found")
  const scope = lock ? await manageableMemberIds(tx, ctx) : await visibleMemberIds(tx, ctx)
  if (!canManageAllRecords(ctx) && !ownsOrManages(scope, opp.ownerMemberId))
    throw new Error("FORBIDDEN: not permitted on this funnel")
}

export async function listDealCosts(
  funnelId: string
): Promise<DealCostRow[]> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    await assertOppAccess(tx, ctx, funnelId)
    return tx
      .select()
      .from(dealCosts)
      .where(and(isNull(dealCosts.deletedAt), eq(dealCosts.funnelId, funnelId)))
      .orderBy(asc(dealCosts.createdAt))
  })
}

export async function createDealCost(
  funnelId: string,
  input: DealCostInput
): Promise<ActionResult<DealCostRow>> {
  return runAction(async () => {
    const row = await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
      await assertOppAccess(tx, ctx, funnelId, true)
      const amountBase = baseAmount(input.amount, input.exchangeRate)
      const [created] = await tx
        .insert(dealCosts)
        .values({
          tenantId: ctx.tenantId,
          funnelId,
          category: clean(input.category),
          contractYear: input.contractYear ?? null,
          partyKind: input.partyKind ?? "supplier",
          supplierName: clean(input.supplierName),
          poNumber: clean(input.poNumber),
          currency: (
            clean(input.currency) ?? (await tenantDefaultCurrency(tx, ctx.tenantId))
          )
            .toUpperCase()
            .slice(0, 3),
          amount: input.amount ? Number(input.amount).toFixed(2) : "0",
          exchangeRate: input.exchangeRate
            ? Number(input.exchangeRate).toString()
            : "1",
          amountBase,
          notes: clean(input.notes),
        })
        .returning()
      await writeAudit(tx, ctx, {
        action: "deal_cost.created",
        entityType: "opportunity",
        entityId: funnelId,
        after: { id: created.id, amountBase },
      })
      return created
    })
    revalidatePath(`/funnel/${funnelId}`)
    return row
  })
}

export async function updateDealCost(
  id: string,
  input: DealCostInput
): Promise<ActionResult<DealCostRow>> {
  return runAction(async () => {
    const row = await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
      const [before] = await tx
        .select()
        .from(dealCosts)
        .where(and(isNull(dealCosts.deletedAt), eq(dealCosts.id, id)))
        .limit(1)
      if (!before) throw new Error("Cost not found")
      if (before.poNumber) {
        throw new Error("Purchase-order costs cannot be edited directly. Use Void with financial reversal approval.")
      }
      await assertOppAccess(tx, ctx, before.funnelId, true)
      const amount = input.amount !== undefined ? Number(input.amount || 0).toFixed(2) : before.amount
      const exchangeRate = input.exchangeRate !== undefined ? Number(input.exchangeRate || 1).toString() : before.exchangeRate
      const amountBase = (Number(amount) * Number(exchangeRate)).toFixed(2)
      const [updated] = await tx
        .update(dealCosts)
        .set({
          partyKind: input.partyKind ?? before.partyKind,
          supplierName: input.supplierName === undefined ? before.supplierName : clean(input.supplierName),
          poNumber: input.poNumber === undefined ? before.poNumber : clean(input.poNumber),
          currency: input.currency ? (clean(input.currency) ?? before.currency).toUpperCase().slice(0, 3) : before.currency,
          amount,
          exchangeRate,
          amountBase,
          notes: input.notes === undefined ? before.notes : clean(input.notes),
          updatedAt: new Date(),
        })
        .where(and(isNull(dealCosts.deletedAt), eq(dealCosts.id, id)))
        .returning()
      await writeAudit(tx, ctx, {
        action: "deal_cost.updated",
        entityType: "opportunity",
        entityId: before.funnelId,
        before: { id, amount: before.amount, supplierName: before.supplierName },
        after: { id, amount: updated.amount, amountBase: updated.amountBase },
      })
      return updated
    })
    revalidatePath(`/funnel/${row.funnelId}`)
    return row
  })
}

export async function deleteDealCost(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, async () => {
      void id
      throw new Error("Use Void to request reviewed cancellation")
    })
  })
}
