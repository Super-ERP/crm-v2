"use server"

import { sql } from "drizzle-orm"
import { runInTenant } from "@/db"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { canManageAllRecords } from "@/lib/access-scope"
import { managerApproverQuery } from "@/server/services/approval-routing"
import { approvalQueueSql } from "@/server/services/approval-queue-query"
import type { ApprovalQueueMeta, ApprovalQueueRead } from "@/lib/approval-queue"

export type FunnelCreationApprovalRow = ApprovalQueueMeta & {
  id: string; funnelName: string; accountId: string | null; accountName: string | null
  opportunityId?: string | null; opportunityName: string | null; stageName: string | null; projectNatureCode: string | null
  estimatedAmount: string | null; currency: string | null; expectedCloseDate: string | null
  description: string | null; status: string; funnelId: string | null
  requesterName: string | null; approverName: string | null
  requestedAt: string | null; decidedAt: string | null; rejectionReason: string | null; canApprove: boolean; canCancel: boolean
}

/** Funnel creation requests for the shared Approvals queue.
 * Incoming: pending requests routed to the caller as the requester's reporting manager.
 * Mine: every request the caller submitted. */
export async function listFunnelCreationApprovals(tab: "incoming" | "mine", queue: ApprovalQueueRead): Promise<{ rows: FunnelCreationApprovalRow[]; total: number }> {
  const ctx = await requireContext()
  const empty = { rows: [], total: 0 }
  const adminCancelOverride = Boolean(ctx.isSuperadmin || canManageAllRecords(ctx))
  if (tab === "incoming") {
    if (!adminCancelOverride && (!ctx.memberId || !ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE))) return empty
  } else {
    if (!ctx.memberId || !ctx.can(PERMISSIONS.OPPORTUNITY_CREATE)) return empty
  }
  return runInTenant(ctx.tenantId, async tx => {
    const memberId = ctx.memberId
    const filter = tab === "incoming"
      ? adminCancelOverride
        ? sql`r.status = 'pending'`
        : sql`r.status = 'pending' AND r.requester <> ${memberId} AND (${managerApproverQuery(sql`coalesce(r.route_member, r.requester)`, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) = ${memberId}`
      : sql`r.requester = ${memberId}`
    const cancelExpr = memberId
      ? sql`(r.status = 'pending' AND (r.requester = ${memberId} OR ${adminCancelOverride}))`
      : sql`(r.status = 'pending' AND ${adminCancelOverride})`
    const canApproveExpr = tab === "incoming"
      ? ctx.isSuperadmin
        ? sql`(r.status = 'pending')`
        : memberId
          ? sql`(r.status = 'pending' AND ${ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE)} AND r.requester <> ${memberId} AND (${managerApproverQuery(sql`coalesce(r.route_member, r.requester)`, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) = ${memberId})`
          : sql`false`
      : sql`false`
    const source = sql`
      SELECT floor(extract(epoch from r.requested_at)*1000000)::bigint::text AS "queueSortKey",
        concat_ws(' ', r.input->>'name', a.name, o.name, requester.name) AS "queueSearch",
        r.id, r.input->>'name' AS "funnelName", a.id::text AS "accountId", a.name AS "accountName",
        o.id::text AS "opportunityId", o.name AS "opportunityName", st.name AS "stageName", r.input->>'projectNatureCode' AS "projectNatureCode",
        nullif(r.input->>'estimatedAmount', '') AS "estimatedAmount", r.input->>'currency' AS currency,
        nullif(r.input->>'expectedCloseDate', '') AS "expectedCloseDate", nullif(r.input->>'description', '') AS description,
        r.status::text AS status, r.funnel_id::text AS "funnelId",
        requester.name AS "requesterName", approver.name AS "approverName",
        r.requested_at AS "requestedAt", r.decided_at AS "decidedAt", r.decision_note AS "rejectionReason",
        ${canApproveExpr} AS "canApprove",
        ${cancelExpr} AS "canCancel"
      FROM funnel_creation_requests r
      LEFT JOIN accounts a ON a.id::text = r.input->>'accountId' AND a.tenant_id = r.tenant_id
      LEFT JOIN opportunities o ON o.id::text = r.input->>'opportunityId' AND o.tenant_id = r.tenant_id
      LEFT JOIN pipeline_stages st ON st.id::text = r.input->>'currentStageId'
      LEFT JOIN member requester_member ON requester_member.id = r.requester AND requester_member.organization_id = r.tenant_id
      LEFT JOIN "user" requester ON requester.id = requester_member.user_id
      LEFT JOIN member approver_member ON approver_member.organization_id = r.tenant_id AND approver_member.id = coalesce(r.decided_by,
        CASE WHEN r.status = 'pending' THEN (${managerApproverQuery(sql`coalesce(r.route_member, r.requester)`, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) END)
      LEFT JOIN "user" approver ON approver.id = approver_member.user_id
      WHERE r.tenant_id = ${ctx.tenantId} AND ${filter}
    `
    const rows = await tx.execute<FunnelCreationApprovalRow & { queueTotal?: number; queueSearch?: string }>(approvalQueueSql(source, "funnel_create", queue))
    return {
      rows: rows.filter(row => row.id).map(row => {
        const clean = { ...row }
        delete clean.queueSearch
        delete clean.queueTotal
        return {
          ...clean,
          requestedAt: row.requestedAt ? new Date(row.requestedAt).toISOString() : null,
          decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
        }
      }),
      total: Number(rows[0]?.queueTotal ?? 0),
    }
  })
}
