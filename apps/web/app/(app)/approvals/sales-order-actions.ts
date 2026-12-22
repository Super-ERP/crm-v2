"use server"

import { sql } from "drizzle-orm"
import { runInTenant } from "@/db"
import { canManageAllRecords, visibleMemberIds } from "@/lib/access-scope"
import type { ApprovalQueueMeta, ApprovalQueueRead } from "@/lib/approval-queue"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { PERMISSIONS } from "@/lib/permissions"
import { requireContext } from "@/lib/server-context"
import { approvalQueueSql } from "@/server/services/approval-queue-query"

export type SalesOrderApprovalRow = ApprovalQueueMeta & {
  id: string
  projectId: string
  projectCode: string
  projectName: string
  soNumber: string | null
  status: string
  notes: string | null
  rejectReason: string | null
  requesterMemberId: string | null
  requesterName: string | null
  approverName: string | null
  requestedAt: string | null
  decidedAt: string | null
  canApprove: boolean
  canCancel: boolean
}

export async function listSalesOrderApprovals(
  tab: "incoming" | "mine",
  queue: ApprovalQueueRead
): Promise<{ rows: SalesOrderApprovalRow[]; total: number }> {
  const ctx = await requireContext()
  const empty = { rows: [], total: 0 }
  if (!(await getEntitledModuleMap()).salesOrders) return empty
  if (!ctx.can(PERMISSIONS.SALES_ORDER_VIEW)) return empty
  const canApprovePerm = ctx.isSuperadmin || ctx.can(PERMISSIONS.SALES_ORDER_APPROVE)
  const allowAdminCancel = Boolean(ctx.isSuperadmin || canManageAllRecords(ctx))
  if (tab === "incoming" && !canApprovePerm) return empty
  if (tab === "mine" && !ctx.memberId) return empty

  const memberId = ctx.memberId
  return runInTenant(ctx.tenantId, async (tx) => {
    const visible = await visibleMemberIds(tx, ctx)
    if (visible !== null && visible.length === 0) return empty
    const scope =
      canManageAllRecords(ctx) || visible === null
        ? sql`true`
        : sql`p.owner_member_id IN (${sql.join(visible.map((id) => sql`${id}`), sql`, `)})`
    const notSelf = memberId && !ctx.isSuperadmin && !canManageAllRecords(ctx)
      ? sql`so.submitted_by_member_id IS DISTINCT FROM ${memberId}`
      : sql`true`
    const filter =
      tab === "incoming"
        ? sql`so.status = 'submitted' AND ${scope} AND ${notSelf}`
        : sql`so.submitted_by_member_id = ${memberId!}`
    const canApproveExpr =
      tab === "incoming" ? sql`(so.status = 'submitted' AND ${notSelf})` : sql`false`
    const canCancelExpr = memberId
      ? sql`(so.status = 'submitted' AND (so.submitted_by_member_id = ${memberId} OR ${allowAdminCancel}))`
      : sql`(so.status = 'submitted' AND ${allowAdminCancel})`
    const source = sql`
      SELECT
        floor(extract(epoch from coalesce(so.submitted_at, so.created_at))*1000000)::bigint::text AS "queueSortKey",
        concat_ws(' ', coalesce(so.so_number, ''), p.project_code, p.name, coalesce(req.name, ''), coalesce(so.notes, '')) AS "queueSearch",
        so.id,
        so.project_id AS "projectId",
        p.project_code AS "projectCode",
        p.name AS "projectName",
        so.so_number AS "soNumber",
        so.status::text AS status,
        so.notes,
        so.reject_reason AS "rejectReason",
        so.submitted_by_member_id AS "requesterMemberId",
        req.name AS "requesterName",
        rev.name AS "approverName",
        so.submitted_at AS "requestedAt",
        so.reviewed_at AS "decidedAt",
        ${canApproveExpr} AS "canApprove",
        ${canCancelExpr} AS "canCancel"
      FROM sales_orders so
      INNER JOIN projects p ON p.id = so.project_id AND p.tenant_id = so.tenant_id
      LEFT JOIN member rm ON rm.id = so.submitted_by_member_id AND rm.organization_id = so.tenant_id
      LEFT JOIN "user" req ON req.id = rm.user_id
      LEFT JOIN member vm ON vm.id = so.reviewed_by_member_id AND vm.organization_id = so.tenant_id
      LEFT JOIN "user" rev ON rev.id = vm.user_id
      WHERE so.tenant_id = ${ctx.tenantId} AND p.deleted_at IS NULL AND ${filter}
    `
    const rows = await tx.execute<SalesOrderApprovalRow & { queueTotal?: number; queueSearch?: string }>(
      approvalQueueSql(source, "sales_order", queue)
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
