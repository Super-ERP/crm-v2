"use server"

import { approvalQueueSql } from "@/server/services/approval-queue-query"
import type { ApprovalQueueRead, ApprovalQueueMeta } from "@/lib/approval-queue"
import { and, asc, isNull, sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { runInTenant } from "@/db"
import { accounts } from "@/db/schema"
import { requireContext } from "@/lib/server-context"
import { withTenant } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { accountReadScope, canManageAllRecords, visibleMemberIds } from "@/lib/access-scope"
import { managerApproverQuery } from "@/server/services/approval-routing"
import { leadConversionReviewPoolQuery } from "@/server/services/lead-conversion-review-pool"
import { checkLeadConversionReadiness, decideLeadConversion } from "@/server/services/conversion"
import { runAction } from "@/lib/action-result"
import { APPROVAL_PAGE_SIZE, normalizeApprovalPage } from "@/lib/approval-pagination"

import type { LeadConversionInput, LeadConversionReview } from "@/lib/lead-conversion-approval"

export type LeadConversionApprovalRow = ApprovalQueueMeta & {
  accountConfirmedBy?: string | null; reviewedAccountCode?: string | null; accountReviewerName?: string | null; accountConfirmedAt?: string | null; managerStepSkipped?: boolean
  parentAccountName?: string | null; existingOpportunityName?: string | null
  inputSnapshot: LeadConversionInput; email: string | null; phone: string | null
  id: string; leadId: string; leadName: string; companyName: string | null
  registrationNumber: string | null; status: string; requesterName: string | null; approverName: string | null
  requestedAt: string | null; decidedAt: string | null; rejectionReason: string | null
  canDecide?: boolean; canCancel: boolean; accountName: string | null; opportunityName: string | null
}
export type LeadConversionApprovalPage = { rows: LeadConversionApprovalRow[]; pageIndex: number; hasNextPage: boolean; total?: number }

export async function listLeadConversionApprovals(tab: "incoming" | "mine", page: unknown = 0, leadId?: string, queue?: ApprovalQueueRead): Promise<LeadConversionApprovalPage> {
  const ctx = await requireContext()
  const pageIndex = normalizeApprovalPage(page)
  const empty = { rows: [], pageIndex, hasNextPage: false }
  const adminCancelOverride = ctx.isSuperadmin || (canManageAllRecords(ctx) && ctx.can(PERMISSIONS.TENANT_MANAGE_USERS))
  if (!ctx.can(PERMISSIONS.LEAD_VIEW) || (!ctx.memberId && !ctx.isSuperadmin) || (tab === "incoming" && !adminCancelOverride && (!ctx.can(PERMISSIONS.LEAD_CONVERT_APPROVE) || !ctx.can(PERMISSIONS.ACCOUNT_CODE_MANAGE)) && !ctx.can(PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE))) return empty
  return runInTenant(ctx.tenantId, async tx => {
    const visible = await visibleMemberIds(tx, ctx)
    if (visible?.length === 0) return empty
    const scope = visible === null ? sql`true` : sql`l.owner_member_id IN (${sql.join(visible.map(id => sql`${id}`), sql`, `)})`
    const canDecideSql = sql`(r.status = 'pending' AND r.requester_member_id IS DISTINCT FROM ${ctx.memberId} AND (
      (r.account_confirmed_by IS NULL AND EXISTS (SELECT 1 FROM (${leadConversionReviewPoolQuery(ctx.tenantId)}) pool WHERE pool."memberId" = ${ctx.memberId})
        AND (
          (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}) IS DISTINCT FROM ${ctx.memberId}
          OR NOT EXISTS (SELECT 1 FROM (${leadConversionReviewPoolQuery(ctx.tenantId)}) p2 WHERE p2."memberId" <> r.requester_member_id AND p2."memberId" IS DISTINCT FROM (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}))
        ))
      OR (r.account_confirmed_by IS NOT NULL AND r.account_confirmed_by <> ${ctx.memberId}
        AND (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}) = ${ctx.memberId})
    ))`
    const filter = tab === "incoming"
      ? (adminCancelOverride ? sql`r.status = 'pending'` : canDecideSql)
      : sql`r.requester_member_id = ${ctx.memberId}`
    const source = sql`
      SELECT floor(extract(epoch from r.requested_at)*1000000)::bigint::text AS "queueSortKey",
        concat_ws(' ',r.lead_snapshot->>'name',r.lead_snapshot->>'companyName',a.name,requester.name) AS "queueSearch", r.input_snapshot AS "inputSnapshot", r.lead_snapshot->>'email' AS email, r.lead_snapshot->>'phone' AS phone, r.id, l.id AS "leadId", r.lead_snapshot->>'name' AS "leadName", r.lead_snapshot->>'companyName' AS "companyName",
        r.account_confirmed_by AS "accountConfirmedBy", r.reviewed_account_code AS "reviewedAccountCode", reviewer.name AS "accountReviewerName", r.account_confirmed_at AS "accountConfirmedAt", (r.status = 'approved' AND r.decided_by_member_id = r.account_confirmed_by) AS "managerStepSkipped", a.registration_number AS "registrationNumber", r.status, requester.name AS "requesterName", approver.name AS "approverName",
        r.requested_at AS "requestedAt", r.decided_at AS "decidedAt", r.decision_note AS "rejectionReason",
        ${tab === "incoming" ? canDecideSql : sql`false`} AS "canDecide",
        (r.status = 'pending' AND (r.requester_member_id = ${ctx.memberId} OR ${Boolean(canManageAllRecords(ctx) || ctx.isSuperadmin)})) AS "canCancel",
        coalesce(a.name, r.lead_snapshot->>'companyName', r.lead_snapshot->>'name') AS "accountName",
        pa.name AS "parentAccountName",
        eo.name AS "existingOpportunityName",
        coalesce(eo.name, r.input_snapshot->>'opportunityName') AS "opportunityName"
      FROM lead_conversion_approval_requests r JOIN leads l ON l.id = r.lead_id AND l.tenant_id = r.tenant_id
      LEFT JOIN accounts a ON a.id::text = r.input_snapshot->>'existingAccountId' AND a.tenant_id = r.tenant_id
      LEFT JOIN accounts pa ON pa.id::text = r.input_snapshot->>'parentAccountId' AND pa.tenant_id = r.tenant_id
      LEFT JOIN opportunities eo ON eo.id::text = r.input_snapshot->>'existingOpportunityId' AND eo.tenant_id = r.tenant_id
      LEFT JOIN member requester_member ON requester_member.id = r.requester_member_id AND requester_member.organization_id = r.tenant_id
      LEFT JOIN "user" requester ON requester.id = requester_member.user_id
      LEFT JOIN member approver_member ON approver_member.id = coalesce(r.decided_by_member_id, r.approver_member_id) AND approver_member.organization_id = r.tenant_id
      LEFT JOIN "user" approver ON approver.id = approver_member.user_id
      LEFT JOIN member reviewer_member ON reviewer_member.id = r.account_confirmed_by AND reviewer_member.organization_id = r.tenant_id
      LEFT JOIN "user" reviewer ON reviewer.id = reviewer_member.user_id
      WHERE r.tenant_id = ${ctx.tenantId} AND l.deleted_at IS NULL AND ${scope} AND ${filter} AND ${leadId ? sql`l.id = ${leadId}` : sql`true`}
    `
    const rows = await tx.execute<LeadConversionApprovalRow & {queueTotal?:number;queueSearch?:string}>(queue
      ? approvalQueueSql(source,'lead',queue)
      : sql`${source} ORDER BY r.requested_at DESC,r.id DESC LIMIT ${APPROVAL_PAGE_SIZE+1} OFFSET ${pageIndex*APPROVAL_PAGE_SIZE}`)
    const records=rows.filter(row=>row.id)
    return { rows: (queue ? records : records.slice(0, APPROVAL_PAGE_SIZE)).map(row => { const clean={...row};delete clean.queueSearch;delete clean.queueTotal;return ({ ...clean,
      requestedAt: row.requestedAt ? new Date(row.requestedAt).toISOString() : null,
      decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
      accountConfirmedAt: row.accountConfirmedAt ? new Date(row.accountConfirmedAt).toISOString() : null,
    })}), pageIndex, hasNextPage: records.length > APPROVAL_PAGE_SIZE, total:queue ? Number(rows[0]?.queueTotal ?? 0) : undefined }
  })
}

export async function decideLeadConversionAction(id: string, decision: "confirmed" | "approved" | "rejected" | "cancelled", reason?: string, review?: LeadConversionReview) {
  return runAction(async () => {
    // runAction enforces commercial writes; withTenant authorizes the actor.
    const ctx = await withTenant(PERMISSIONS.LEAD_VIEW, async (_tx, context) => context)
    const result = await decideLeadConversion(ctx, id, decision, reason, review)
    revalidatePath("/approvals")
    revalidatePath("/leads")
    revalidatePath(`/leads/${result.leadId}`)
    return result
  })
}

/** Pre-decision check for the reviewer at the request's current step. Read-only: the dry run rolls back. */
export async function leadConversionReadinessAction(id: string) {
  const ctx = await requireContext()
  if (!ctx.can(PERMISSIONS.LEAD_VIEW)) return { ready: false as const, problem: "You no longer have access to this Lead." }
  return checkLeadConversionReadiness(ctx, id)
}

export async function getLatestLeadConversionForLead(leadId: string): Promise<LeadConversionApprovalRow | null> {
  const ctx = await requireContext()
  if (!ctx.can(PERMISSIONS.LEAD_VIEW)) return null
  return runInTenant(ctx.tenantId, async tx => {
    const visible = await visibleMemberIds(tx, ctx)
    if (visible?.length === 0) return null
    const scope = visible === null ? sql`true` : sql`l.owner_member_id IN (${sql.join(visible.map(id => sql`${id}`), sql`, `)})`
    const memberId = ctx.memberId
    const adminCancel = Boolean(canManageAllRecords(ctx) || ctx.isSuperadmin)
    const cancelExpr = memberId
      ? sql`(r.status = 'pending' AND (r.requester_member_id = ${memberId} OR ${adminCancel}))`
      : sql`(r.status = 'pending' AND ${adminCancel})`
    const canDecideSql = memberId
      ? sql`(r.status = 'pending' AND r.requester_member_id IS DISTINCT FROM ${memberId} AND (
          (r.account_confirmed_by IS NULL AND EXISTS (SELECT 1 FROM (${leadConversionReviewPoolQuery(ctx.tenantId)}) pool WHERE pool."memberId" = ${memberId})
            AND (
              (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}) IS DISTINCT FROM ${memberId}
              OR NOT EXISTS (SELECT 1 FROM (${leadConversionReviewPoolQuery(ctx.tenantId)}) p2 WHERE p2."memberId" <> r.requester_member_id AND p2."memberId" IS DISTINCT FROM (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}))
            ))
          OR (r.account_confirmed_by IS NOT NULL AND r.account_confirmed_by <> ${memberId}
            AND (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)}) = ${memberId})
        ))`
      : sql`false`
    const [row] = await tx.execute<LeadConversionApprovalRow>(sql`
      SELECT r.input_snapshot AS "inputSnapshot", r.lead_snapshot->>'email' AS email, r.lead_snapshot->>'phone' AS phone, r.id, l.id AS "leadId", r.lead_snapshot->>'name' AS "leadName", r.lead_snapshot->>'companyName' AS "companyName",
        r.account_confirmed_by AS "accountConfirmedBy", r.reviewed_account_code AS "reviewedAccountCode", reviewer.name AS "accountReviewerName", r.account_confirmed_at AS "accountConfirmedAt", (r.status = 'approved' AND r.decided_by_member_id = r.account_confirmed_by) AS "managerStepSkipped", a.registration_number AS "registrationNumber", r.status, requester.name AS "requesterName", approver.name AS "approverName",
        r.requested_at AS "requestedAt", r.decided_at AS "decidedAt", r.decision_note AS "rejectionReason",
        ${canDecideSql} AS "canDecide",
        ${cancelExpr} AS "canCancel",
        coalesce(a.name, r.lead_snapshot->>'companyName', r.lead_snapshot->>'name') AS "accountName",
        pa.name AS "parentAccountName",
        eo.name AS "existingOpportunityName",
        coalesce(eo.name, r.input_snapshot->>'opportunityName') AS "opportunityName"
      FROM lead_conversion_approval_requests r JOIN leads l ON l.id = r.lead_id AND l.tenant_id = r.tenant_id
      LEFT JOIN accounts a ON a.id::text = r.input_snapshot->>'existingAccountId' AND a.tenant_id = r.tenant_id
      LEFT JOIN accounts pa ON pa.id::text = r.input_snapshot->>'parentAccountId' AND pa.tenant_id = r.tenant_id
      LEFT JOIN opportunities eo ON eo.id::text = r.input_snapshot->>'existingOpportunityId' AND eo.tenant_id = r.tenant_id
      LEFT JOIN member requester_member ON requester_member.id = r.requester_member_id AND requester_member.organization_id = r.tenant_id
      LEFT JOIN "user" requester ON requester.id = requester_member.user_id
      LEFT JOIN member approver_member ON approver_member.id = coalesce(r.decided_by_member_id, r.approver_member_id) AND approver_member.organization_id = r.tenant_id
      LEFT JOIN "user" approver ON approver.id = approver_member.user_id
      LEFT JOIN member reviewer_member ON reviewer_member.id = r.account_confirmed_by AND reviewer_member.organization_id = r.tenant_id
      LEFT JOIN "user" reviewer ON reviewer.id = reviewer_member.user_id
      WHERE r.tenant_id = ${ctx.tenantId} AND l.id = ${leadId} AND l.deleted_at IS NULL AND ${scope}
      ORDER BY (r.status = 'pending') DESC, r.requested_at DESC, r.id DESC
      LIMIT 1
    `)
    if (!row?.id) return null
    return {
      ...row,
      requestedAt: row.requestedAt ? new Date(row.requestedAt).toISOString() : null,
      decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
      accountConfirmedAt: row.accountConfirmedAt ? new Date(row.accountConfirmedAt).toISOString() : null,
    }
  })
}

/** Parent account options for Sales Admin account review (confirm/override subaccount linkage). */
export async function listConversionParentOptionsAction(): Promise<{ id: string; name: string }[]> {
  return withTenant(PERMISSIONS.ACCOUNT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    return tx
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(and(isNull(accounts.deletedAt), accountReadScope(visible)))
      .orderBy(asc(accounts.name))
      .limit(500)
  })
}
