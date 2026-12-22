"use server"

import { sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { runInTenant } from "@/db"
import type { ReversalKind } from "@/db/schema"
import { canManageAllRecords } from "@/lib/access-scope"
import { runAction } from "@/lib/action-result"
import type { ApprovalQueueMeta, ApprovalQueueRead } from "@/lib/approval-queue"
import { PERMISSIONS } from "@/lib/permissions"
import { revalidateMilestoneViews } from "@/lib/revalidate-milestone-views"
import { requireContext } from "@/lib/server-context"
import { approvalQueueSql } from "@/server/services/approval-queue-query"
import { scheduleOutboxDrain } from "@/server/services/mailer"
import { decideReversal, requestReversal } from "@/server/services/reversal-requests"

export type ReversalApprovalRow = ApprovalQueueMeta & {
  id: string
  kind: ReversalKind
  entityId: string
  entityLabel: string
  entityHref: string
  funnelId: string | null
  funnelName: string | null
  status: "pending" | "approved" | "rejected" | "cancelled"
  reason: string
  decisionNote: string | null
  requesterMemberId: string
  requesterName: string | null
  deciderName: string | null
  requestedAt: string | null
  decidedAt: string | null
  canApprove: boolean
  canCancel: boolean
}

export async function requestReversalAction(input: {
  kind: ReversalKind
  entityId: string
  reason: string
}) {
  return runAction(async () => {
    const parsed = z
      .object({
        kind: z.enum(["undo_won", "revert_invoiced"]),
        entityId: z.string().uuid(),
        reason: z.string().trim().min(3, "Enter a clear reason").max(2000),
      })
      .strict()
      .parse(input)
    const ctx = await requireContext()
    const outboxIds: string[] = []
    const outcome = await runInTenant(
      ctx.tenantId,
      (tx) => requestReversal(tx, ctx, parsed, outboxIds),
      { deadlockRetries: 2 }
    )
    scheduleOutboxDrain(ctx.tenantId, outboxIds)
    revalidatePath("/approvals")
    if (parsed.kind === "undo_won") {
      revalidatePath(`/quotations/${parsed.entityId}`)
      revalidatePath("/quotations")
    } else {
      revalidatePath(`/payment-milestones/${parsed.entityId}`)
      revalidateMilestoneViews()
    }
    if (outcome.funnelId) revalidatePath(`/funnel/${outcome.funnelId}`)
    return outcome
  })
}

export async function decideReversalAction(input: {
  requestId: string
  decision: "approved" | "rejected" | "cancelled"
  note?: string
}) {
  return runAction(async () => {
    const parsed = z
      .object({
        requestId: z.string().uuid(),
        decision: z.enum(["approved", "rejected", "cancelled"]),
        note: z.string().max(1000).optional(),
      })
      .strict()
      .parse(input)
    const ctx = await requireContext()
    const outboxIds: string[] = []
    const outcome = await runInTenant(
      ctx.tenantId,
      (tx) => decideReversal(tx, ctx, parsed, outboxIds),
      { deadlockRetries: 2 }
    )
    scheduleOutboxDrain(ctx.tenantId, outboxIds)
    revalidatePath("/approvals")
    revalidatePath("/dashboard")
    if (outcome.funnelId) revalidatePath(`/funnel/${outcome.funnelId}`)
    if (outcome.projectId) revalidatePath(`/projects/${outcome.projectId}`)
    if (outcome.quotationId) revalidatePath(`/quotations/${outcome.quotationId}`)
    if (outcome.kind === "undo_won") revalidatePath(`/quotations/${outcome.entityId}`)
    else revalidatePath(`/payment-milestones/${outcome.entityId}`)
    revalidateMilestoneViews()
    return outcome
  })
}

export async function listReversalApprovals(
  tab: "incoming" | "mine",
  queue: ApprovalQueueRead
): Promise<{ rows: ReversalApprovalRow[]; total: number }> {
  const ctx = await requireContext()
  const empty = { rows: [], total: 0 }
  const canUndoWon = ctx.isSuperadmin || ctx.can(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO)
  const canRevertMs = ctx.isSuperadmin || ctx.can(PERMISSIONS.FINANCE_REVERSE)
  const allowAdminCancel = Boolean(ctx.isSuperadmin || canManageAllRecords(ctx))
  if (tab === "incoming") {
    if (!canUndoWon && !canRevertMs && !allowAdminCancel) return empty
  } else if (!ctx.memberId) {
    return empty
  }
  const memberId = ctx.memberId
  return runInTenant(ctx.tenantId, async (tx) => {
    const notSelf = memberId ? sql`r.requester_member_id <> ${memberId}` : sql`true`
    const kindPermFilter = ctx.isSuperadmin
      ? sql`true`
      : canUndoWon && canRevertMs
        ? sql`true`
        : canUndoWon
          ? sql`r.kind = 'undo_won'`
          : canRevertMs
            ? sql`r.kind = 'revert_invoiced'`
            : sql`false`
    const filter =
      tab === "incoming"
        ? sql`r.status = 'pending' AND ${notSelf} AND ${allowAdminCancel ? sql`true` : kindPermFilter}`
        : sql`r.requester_member_id = ${memberId!}`
    const canApproveExpr =
      tab === "incoming"
        ? sql`(r.status = 'pending' AND ${notSelf} AND ${kindPermFilter})`
        : sql`false`
    const canCancelExpr = memberId
      ? sql`(r.status = 'pending' AND (r.requester_member_id = ${memberId} OR ${allowAdminCancel}))`
      : sql`(r.status = 'pending' AND ${allowAdminCancel})`
    const source = sql`
      SELECT
        floor(extract(epoch from r.created_at)*1000000)::bigint::text AS "queueSortKey",
        concat_ws(' ', r.kind, coalesce(q.quote_number, m.title, r.entity_id::text), f.name, u.name, r.reason) AS "queueSearch",
        r.id,
        r.kind,
        r.entity_id AS "entityId",
        coalesce(q.quote_number, m.title, r.entity_id::text) AS "entityLabel",
        CASE WHEN r.kind = 'undo_won' THEN '/quotations/' || r.entity_id::text ELSE '/payment-milestones/' || r.entity_id::text END AS "entityHref",
        r.funnel_id AS "funnelId",
        f.name AS "funnelName",
        r.status,
        r.reason,
        r.decision_note AS "decisionNote",
        r.requester_member_id AS "requesterMemberId",
        u.name AS "requesterName",
        du.name AS "deciderName",
        r.created_at AS "requestedAt",
        r.decided_at AS "decidedAt",
        ${canApproveExpr} AS "canApprove",
        ${canCancelExpr} AS "canCancel"
      FROM reversal_requests r
      LEFT JOIN quotations q ON r.kind = 'undo_won' AND q.id = r.entity_id AND q.tenant_id = r.tenant_id
      LEFT JOIN payment_milestones m ON r.kind = 'revert_invoiced' AND m.id = r.entity_id AND m.tenant_id = r.tenant_id
      LEFT JOIN funnels f ON f.id = r.funnel_id AND f.tenant_id = r.tenant_id
      LEFT JOIN member rm ON rm.id = r.requester_member_id AND rm.organization_id = r.tenant_id
      LEFT JOIN "user" u ON u.id = rm.user_id
      LEFT JOIN member dm ON dm.id = r.decided_by_member_id AND dm.organization_id = r.tenant_id
      LEFT JOIN "user" du ON du.id = dm.user_id
      WHERE r.tenant_id = ${ctx.tenantId} AND ${filter}
    `
    const rows = await tx.execute<ReversalApprovalRow & { queueTotal?: number; queueSearch?: string }>(
      approvalQueueSql(source, "reversal", queue)
    )
    return {
      rows: rows
        .filter((r) => r.id)
        .map((r) => ({
          ...r,
          requestedAt: r.requestedAt ? new Date(r.requestedAt).toISOString() : null,
          decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
        })),
      total: Number(rows[0]?.queueTotal ?? 0),
    }
  })
}
