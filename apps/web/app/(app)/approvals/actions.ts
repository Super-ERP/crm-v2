"use server"

import { approvalQueueSql } from "@/server/services/approval-queue-query"
import type { ApprovalQueueRead, ApprovalQueueMeta } from "@/lib/approval-queue"
import { managerApproverQuery } from "@/server/services/approval-routing"
import { sql, and, desc, eq, inArray, type SQL } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { revalidatePath } from "next/cache"
import { runInTenant } from "@/db"
import {
  stageApprovalRequests,
  funnels,
  pipelineStages,
  quotations,
  member,
  user,
} from "@/db/schema"
import { requireContext, assertCan, type ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { canAccessAttachable, canManageAllRecords } from "@/lib/access-scope"
import { runAction, type ActionResult } from "@/lib/action-result"
import { APPROVAL_PAGE_SIZE, normalizeApprovalPage } from "@/lib/approval-pagination"
import { decideApproval, type DecisionOutcome } from "@/server/services/stage"
import type { WonRequestPayload } from "@/lib/quotation-won"

export type ApprovalRow = ApprovalQueueMeta & {
  id: string
  funnelId: string
  opportunityName: string
  requesterName: string | null
  approverName: string | null
  fromStageName: string | null
  targetStageName: string
  reason: string
  status: "pending" | "approved" | "rejected" | "cancelled"
  decisionNote: string | null
  requestedAt: string
  decidedAt: string | null
  canApprove?: boolean
  canCancel?: boolean
  /** A Won request (JIE-113): the quotation marked Won and its proof. */
  won: { quotationId: string; quoteNumber: string | null; acceptedOn: string; attachmentId: string | null } | null
}

export type ApprovalPage = { rows: ApprovalRow[]; pageIndex: number; hasNextPage: boolean; total?: number }

const fromStage = alias(pipelineStages, "from_stage")
const targetStage = alias(pipelineStages, "target_stage")
const wonQuote = alias(quotations, "won_quote")

/** Shared row shape builder — joins opportunity, stages, requester, approver. */
function buildApprovalQuery(tx: Parameters<Parameters<typeof runInTenant>[1]>[0], where: SQL | undefined) {
  return tx
    .select({
      id: stageApprovalRequests.id,
      funnelId: stageApprovalRequests.funnelId,
      opportunityName: funnels.name,
      requesterUserId: stageApprovalRequests.requesterMemberId,
      approverMemberId: stageApprovalRequests.approverMemberId,
      fromStageName: fromStage.name,
      targetStageName: targetStage.name,
      reason: stageApprovalRequests.reason,
      status: stageApprovalRequests.status,
      decisionNote: stageApprovalRequests.decisionNote,
      requestedAt: stageApprovalRequests.requestedAt,
      decidedAt: stageApprovalRequests.decidedAt,
      wonQuotationId: stageApprovalRequests.wonQuotationId,
      wonQuoteNumber: wonQuote.quoteNumber,
      wonPayload: stageApprovalRequests.wonPayload,
    })
    .from(stageApprovalRequests)
    .innerJoin(
      funnels,
      eq(stageApprovalRequests.funnelId, funnels.id)
    )
    .leftJoin(fromStage, eq(stageApprovalRequests.fromStageId, fromStage.id))
    .innerJoin(
      targetStage,
      eq(stageApprovalRequests.targetStageId, targetStage.id)
    )
    .leftJoin(wonQuote, eq(stageApprovalRequests.wonQuotationId, wonQuote.id))
    .where(where)
    .orderBy(desc(stageApprovalRequests.requestedAt), desc(stageApprovalRequests.id))
}

/** Resolve member ids -> display names in one round trip. */
async function nameMap(
  tx: Parameters<Parameters<typeof runInTenant>[1]>[0],
  memberIds: (string | null)[]
): Promise<Map<string, string>> {
  const ids = [...new Set(memberIds.filter((m): m is string => !!m))]
  if (ids.length === 0) return new Map()
  const rows = await tx
    .select({ memberId: member.id, name: user.name })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(inArray(member.id, ids))
  const map = new Map<string, string>()
  for (const r of rows) map.set(r.memberId, r.name)
  return map
}

/** Pending stage requests assigned to this manager; platform superadmins retain an operational override. */
export async function listIncomingApprovals(page: unknown = 0, queue?: ApprovalQueueRead): Promise<ApprovalPage> {
  const pageIndex = normalizeApprovalPage(page)
  const ctx = await requireContext()
  const adminCancelOverride = ctx.isSuperadmin || (canManageAllRecords(ctx) && ctx.can(PERMISSIONS.TENANT_MANAGE_USERS))
  return runInTenant(ctx.tenantId, async (tx) => {
    const conditions: SQL[] = [eq(stageApprovalRequests.status, "pending")]
    let forceIncomingCanApprove = false
    if (!adminCancelOverride) {
      if (!ctx.memberId || !ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE)) return { rows: [], pageIndex, hasNextPage: false }
      let useLiveRouting = false
      if (queue) {
        const [hasProfiles] = await tx.execute<{ exists: boolean }>(
          sql`SELECT exists(select 1 from information_schema.tables where table_schema = current_schema() and table_name = 'membership_profiles') AS "exists"`
        )
        useLiveRouting = Boolean(hasProfiles?.exists)
      }
      if (useLiveRouting) {
        forceIncomingCanApprove = true
        const requesterExpr = sql`${stageApprovalRequests.requesterMemberId}`
        const ownerExpr = sql`${funnels.ownerMemberId}`
        conditions.push(
          sql`${stageApprovalRequests.requesterMemberId} <> ${ctx.memberId} AND (
            (${managerApproverQuery(requesterExpr, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) = ${ctx.memberId}
            OR (
              (${managerApproverQuery(requesterExpr, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) IS NULL
              AND (
                ${stageApprovalRequests.approverMemberId} = ${ctx.memberId}
                OR (
                  ${stageApprovalRequests.wonQuotationId} IS NOT NULL
                  AND (${managerApproverQuery(ownerExpr, PERMISSIONS.STAGE_ADVANCE_APPROVE)}) = ${ctx.memberId}
                )
              )
            )
          )`
        )
      } else {
        conditions.push(eq(stageApprovalRequests.approverMemberId, ctx.memberId))
      }
    }
    if(queue)return stageQueuePage(tx,and(...conditions),queue,ctx,forceIncomingCanApprove)
    const rows = await buildApprovalQuery(tx, and(...conditions)).limit(APPROVAL_PAGE_SIZE + 1).offset(pageIndex * APPROVAL_PAGE_SIZE)
    const names = await nameMap(tx, [...rows.map(r => r.requesterUserId), ...rows.map(r => r.approverMemberId)])
    return { rows: rows.slice(0, APPROVAL_PAGE_SIZE).map(r => shape(r, names, ctx)), pageIndex, hasNextPage: rows.length > APPROVAL_PAGE_SIZE }
  })
}

/** Requests I raised. */
export async function listMyApprovals(page: unknown = 0, queue?: ApprovalQueueRead): Promise<ApprovalPage> {
  const pageIndex = normalizeApprovalPage(page)
  const ctx = await requireContext()
  return runInTenant(ctx.tenantId, async (tx) => {
    if (!ctx.memberId) return { rows: [], pageIndex, hasNextPage: false }
    if(queue)return stageQueuePage(tx,eq(stageApprovalRequests.requesterMemberId,ctx.memberId),queue,ctx)
    const rows = await buildApprovalQuery(
      tx,
      eq(stageApprovalRequests.requesterMemberId, ctx.memberId)
    ).limit(APPROVAL_PAGE_SIZE + 1).offset(pageIndex * APPROVAL_PAGE_SIZE)
    const names = await nameMap(tx, [
      ...rows.map((r) => r.requesterUserId),
      ...rows.map((r) => r.approverMemberId),
    ])
    return { rows: rows.slice(0, APPROVAL_PAGE_SIZE).map(r => shape(r, names, ctx)), pageIndex, hasNextPage: rows.length > APPROVAL_PAGE_SIZE }
  })
}


/** Queue projection shares the exact routing conditions used by the existing inbox. */
async function stageQueuePage(tx: Parameters<Parameters<typeof runInTenant>[1]>[0], where: SQL|undefined, queue:ApprovalQueueRead, ctx: ServerContext, forceIncomingCanApprove = false):Promise<ApprovalPage> {
 const source=sql`SELECT ${stageApprovalRequests.id} AS id, ${stageApprovalRequests.funnelId} AS "funnelId",
   ${funnels.name} AS "opportunityName", ${stageApprovalRequests.requesterMemberId} AS "requesterUserId",
   ${stageApprovalRequests.approverMemberId} AS "approverMemberId", ${fromStage.name} AS "fromStageName", ${targetStage.name} AS "targetStageName",
   ${stageApprovalRequests.reason} AS reason, ${stageApprovalRequests.status} AS status, ${stageApprovalRequests.decisionNote} AS "decisionNote",
   ${stageApprovalRequests.requestedAt} AS "requestedAt", ${stageApprovalRequests.decidedAt} AS "decidedAt",
   ${stageApprovalRequests.wonQuotationId} AS "wonQuotationId", ${wonQuote.quoteNumber} AS "wonQuoteNumber", ${stageApprovalRequests.wonPayload} AS "wonPayload",
   floor(extract(epoch from ${stageApprovalRequests.requestedAt})*1000000)::bigint::text AS "queueSortKey",
   concat_ws(' ',${funnels.name},${stageApprovalRequests.reason},${wonQuote.quoteNumber},(SELECT u.name FROM member m JOIN "user" u ON u.id=m.user_id WHERE m.id=${stageApprovalRequests.requesterMemberId} AND m.organization_id=current_setting('app.current_tenant',true))) AS "queueSearch"
 FROM ${stageApprovalRequests} JOIN ${funnels} ON ${funnels.id}=${stageApprovalRequests.funnelId}
 LEFT JOIN ${pipelineStages} AS from_stage ON ${fromStage.id}=${stageApprovalRequests.fromStageId}
 JOIN ${pipelineStages} AS target_stage ON ${targetStage.id}=${stageApprovalRequests.targetStageId}
 LEFT JOIN ${quotations} AS won_quote ON ${wonQuote.id}=${stageApprovalRequests.wonQuotationId}
 WHERE ${where??sql`true`}`
 const raw=await tx.execute<RawRow & {queueTotal?:number}>(approvalQueueSql(source,'stage',queue))
 const rows=raw.filter(row=>row.id)
 const names=await nameMap(tx,rows.flatMap(row=>[row.requesterUserId,row.approverMemberId]))
 return {rows:rows.map(row=>shape(row,names,ctx,forceIncomingCanApprove)),pageIndex:0,hasNextPage:rows.length>APPROVAL_PAGE_SIZE,total:Number(raw[0]?.queueTotal??0)}
}

/**
 * Full stage-approval history for one funnel, every status, newest first — for
 * the funnel detail's "Approval history" tab. Gated the same way as the
 * funnel detail's other record-scoped reads (attachments/activity): the
 * opportunity view permission, plus record-level ownership/management scope
 * via {@link canAccessAttachable}.
 */
export async function listFunnelApprovalHistory(
  funnelId: string
): Promise<ApprovalRow[]> {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.OPPORTUNITY_VIEW)
  return runInTenant(ctx.tenantId, async (tx) => {
    if (!(await canAccessAttachable(tx, ctx, "opportunity", funnelId, "view")))
      return []
    const rows = await buildApprovalQuery(
      tx,
      eq(stageApprovalRequests.funnelId, funnelId)
    )
    const names = await nameMap(tx, [
      ...rows.map((r) => r.requesterUserId),
      ...rows.map((r) => r.approverMemberId),
    ])
    return rows.map((r) => shape(r, names, ctx))
  })
}

type RawRow = ApprovalQueueMeta & {
  id: string
  funnelId: string
  opportunityName: string
  requesterUserId: string
  approverMemberId: string | null
  fromStageName: string | null
  targetStageName: string
  reason: string
  status: "pending" | "approved" | "rejected" | "cancelled"
  decisionNote: string | null
  requestedAt: Date
  decidedAt: Date | null
  wonQuotationId?: string | null
  wonQuoteNumber?: string | null
  wonPayload?: WonRequestPayload | null
}

function shape(
  r: RawRow,
  names: Map<string, string>,
  ctx?: ServerContext,
  forceIncomingCanApprove = false
): ApprovalRow {
  return {
    id: r.id,
    funnelId: r.funnelId,
    opportunityName: r.opportunityName,
    requesterName: names.get(r.requesterUserId) ?? null,
    approverName: r.approverMemberId ? names.get(r.approverMemberId) ?? null : null,
    fromStageName: r.fromStageName,
    targetStageName: r.targetStageName,
    reason: r.reason,
    status: r.status,
    decisionNote: r.decisionNote,
    queueSortKey:r.queueSortKey,
    requestedAt: new Date(r.requestedAt).toISOString(),
    decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
    canApprove:
      r.status === "pending" &&
      (!ctx || ctx.isSuperadmin || (ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE) && (forceIncomingCanApprove || r.approverMemberId === ctx.memberId))),
    canCancel:
      r.status === "pending" &&
      (!ctx || r.requesterUserId === ctx.memberId || canManageAllRecords(ctx) || ctx.isSuperadmin),
    won: r.wonQuotationId && r.wonPayload
      ? { quotationId: r.wonQuotationId, quoteNumber: r.wonQuoteNumber ?? null, acceptedOn: r.wonPayload.acceptedOn, attachmentId: r.wonPayload.attachmentId ?? null }
      : null,
  }
}

/**
 * Approve / reject / cancel a request via the core stage service. Returns the
 * resolved {@link DecisionOutcome} so the client can surface an honest message —
 * e.g. an approve that found the funnel already moved on resolves as `obsolete`
 * (request closed) rather than failing.
 */
export async function decideApprovalAction(input: {
  requestId: string
  decision: "approved" | "rejected" | "cancelled"
  note?: string
}): Promise<ActionResult<DecisionOutcome>> {
  return runAction(async () => {
    const ctx = await requireContext()
    const outcome = await decideApproval(ctx, input)
    revalidatePath("/approvals")
    // An approved/obsolete decision changes the funnel's stage, so refresh the
    // funnel views too.
    revalidatePath("/funnel")
    return outcome
  })
}
