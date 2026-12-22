import "server-only"

import { and, eq, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  funnels,
  paymentMilestones,
  projects,
  quotations,
  reversalRequests,
  type ReversalKind,
} from "@/db/schema"
import { canManageAllRecords } from "@/lib/access-scope"
import { canRevertInvoicedMilestone } from "@/lib/payment-milestone-lifecycle"
import { PERMISSIONS } from "@/lib/permissions"
import type { ServerContext } from "@/lib/server-context"
import { writeAudit } from "@/server/audit"
import { logActivity } from "./activity"
import {
  enqueueNotification,
  enqueueNotificationsForMembers,
  lookupMemberName,
} from "./notifications"
import { undoQuotationWon } from "./quotation-won"
import { lockRecordVoidGraph } from "./record-void-lock"
import { activeVoidMembers } from "./record-void"

function requiredPermissionForReversal(kind: ReversalKind): string {
  return kind === "undo_won"
    ? PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO
    : PERMISSIONS.FINANCE_REVERSE
}

export async function getPendingReversalFor(
  tx: Tx,
  tenantId: string,
  kind: ReversalKind,
  entityId: string
): Promise<{ id: string; requesterMemberId: string; reason: string } | null> {
  const [row] = await tx
    .select({
      id: reversalRequests.id,
      requesterMemberId: reversalRequests.requesterMemberId,
      reason: reversalRequests.reason,
    })
    .from(reversalRequests)
    .where(
      and(
        eq(reversalRequests.tenantId, tenantId),
        eq(reversalRequests.kind, kind),
        eq(reversalRequests.entityId, entityId),
        eq(reversalRequests.status, "pending")
      )
    )
    .limit(1)
  return row ?? null
}

async function loadReversalTarget(
  tx: Tx,
  tenantId: string,
  kind: ReversalKind,
  entityId: string
): Promise<{ label: string; funnelId: string | null; projectId: string | null; quotationId: string | null; status: string }> {
  if (kind === "undo_won") {
    const [q] = await tx
      .select({
        id: quotations.id,
        quoteNumber: quotations.quoteNumber,
        funnelId: quotations.funnelId,
        status: quotations.status,
      })
      .from(quotations)
      .where(and(eq(quotations.tenantId, tenantId), eq(quotations.id, entityId), isNull(quotations.deletedAt)))
      .limit(1)
    if (!q) throw new Error("Quotation not found")
    return { label: q.quoteNumber, funnelId: q.funnelId, projectId: null, quotationId: q.id, status: q.status }
  }
  const [m] = await tx
    .select({
      id: paymentMilestones.id,
      title: paymentMilestones.title,
      funnelId: paymentMilestones.funnelId,
      projectId: paymentMilestones.projectId,
      quotationId: paymentMilestones.quotationId,
      status: paymentMilestones.status,
    })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.tenantId, tenantId), eq(paymentMilestones.id, entityId), isNull(paymentMilestones.deletedAt)))
    .limit(1)
  if (!m || (!m.funnelId && !m.projectId)) throw new Error("Payment milestone not found")
  return {
    label: m.title,
    funnelId: m.funnelId,
    projectId: m.projectId,
    quotationId: m.quotationId,
    status: m.status,
  }
}

async function executeRevertInvoicedInTx(
  tx: Tx,
  ctx: ServerContext,
  milestoneId: string,
  reason: string
): Promise<{ funnelId: string | null; projectId: string | null; quotationId: string | null }> {
  const [existing] = await tx
    .select()
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.id, milestoneId), eq(paymentMilestones.tenantId, ctx.tenantId), isNull(paymentMilestones.deletedAt)))
    .limit(1)
    .for("update")
  if (!existing || (!existing.funnelId && !existing.projectId)) throw new Error("Milestone not found")
  if (existing.funnelId) {
    const [funnel] = await tx
      .select({ id: funnels.id })
      .from(funnels)
      .where(and(eq(funnels.id, existing.funnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
      .limit(1)
      .for("update")
    if (!funnel) throw new Error("Parent Funnel not found")
  } else if (existing.projectId) {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, existing.projectId), eq(projects.tenantId, ctx.tenantId), isNull(projects.deletedAt)))
      .limit(1)
      .for("update")
    if (!project) throw new Error("Parent Project not found")
  }
  const linked = await tx.execute(
    sql`select 1 from finance_docs where milestone_id = ${milestoneId} and tenant_id = ${ctx.tenantId} and status <> 'cancelled' limit 1`
  )
  if (!canRevertInvoicedMilestone({ status: existing.status, hasActiveFinanceDocs: linked.length > 0, canReverse: true })) {
    if (existing.status !== "invoiced") {
      throw new Error("Only invoiced milestones can be reverted.")
    }
    throw new Error("Reverse or cancel linked finance documents before reverting this milestone.")
  }
  await tx
    .update(paymentMilestones)
    .set({
      status: "pending_invoicing",
      invoiceNumber: null,
      invoiceDate: null,
      updatedAt: new Date(),
    })
    .where(and(eq(paymentMilestones.id, milestoneId), isNull(paymentMilestones.deletedAt)))
  const auditEntityType = existing.funnelId ? "opportunity" : "project"
  const auditEntityId = existing.funnelId ?? existing.projectId!
  await logActivity(tx, ctx, {
    entityType: auditEntityType,
    entityId: auditEntityId,
    type: "system",
    subject: `Milestone ${existing.title} is no longer marked invoiced`,
    body: reason,
  })
  await writeAudit(tx, ctx, {
    action: "milestone.invoiced_reverted",
    entityType: auditEntityType,
    entityId: auditEntityId,
    before: { milestoneId, status: "invoiced", amount: existing.amount, invoiceNumber: existing.invoiceNumber, invoiceDate: existing.invoiceDate },
    after: { milestoneId, status: "pending_invoicing", reason },
  })
  return { funnelId: existing.funnelId, projectId: existing.projectId, quotationId: existing.quotationId }
}

export async function requestReversal(
  tx: Tx,
  ctx: ServerContext,
  input: { kind: ReversalKind; entityId: string; reason: string },
  outboxIds?: string[]
): Promise<{ requestId: string; completedDirectly: boolean; funnelId: string | null }> {
  const reason = input.reason.trim()
  if (reason.length < 3) throw new Error("Enter a clear reason (at least 3 characters).")
  if (!ctx.memberId) throw new Error("FORBIDDEN")
  await lockRecordVoidGraph(tx, ctx.tenantId)
  const target = await loadReversalTarget(tx, ctx.tenantId, input.kind, input.entityId)
  if (input.kind === "undo_won" && target.status !== "won") {
    throw new Error("Only a Won quotation can be requested for Undo Won.")
  }
  if (input.kind === "revert_invoiced" && target.status !== "invoiced") {
    throw new Error("Only an invoiced payment milestone can be requested for Undo invoiced.")
  }
  const existing = await getPendingReversalFor(tx, ctx.tenantId, input.kind, input.entityId)
  if (existing) throw new Error("A reversal request is already pending for this record.")

  const requiredPerm = requiredPermissionForReversal(input.kind)
  const eligibleReviewers = (await activeVoidMembers(tx, ctx))
    .filter((m) => m.memberId && m.memberId !== ctx.memberId && m.can(requiredPerm))
    .map((m) => m.memberId!)

  if (eligibleReviewers.length === 0) {
    if (ctx.isSuperadmin || ctx.can(requiredPerm)) {
      if (input.kind === "undo_won") {
        const res = await undoQuotationWon(tx, ctx, { quotationId: input.entityId, reason, skipScopeCheck: true })
        if (outboxIds) outboxIds.push(...res.outboxIds)
      } else {
        await executeRevertInvoicedInTx(tx, ctx, input.entityId, reason)
      }
      const [created] = await tx
        .insert(reversalRequests)
        .values({
          tenantId: ctx.tenantId,
          kind: input.kind,
          entityId: input.entityId,
          funnelId: target.funnelId,
          requesterMemberId: ctx.memberId,
          status: "approved",
          reason,
          decisionNote: "Direct reversal (sole eligible reviewer)",
          decidedByMemberId: ctx.memberId,
          decidedAt: new Date(),
        })
        .returning({ id: reversalRequests.id })
      await writeAudit(tx, ctx, {
        action: `reversal.${input.kind}_completed`,
        entityType: "reversal_request",
        entityId: created.id,
        after: { kind: input.kind, entityId: input.entityId, reason, soloReviewerFallback: true },
      })
      return { requestId: created.id, completedDirectly: true, funnelId: target.funnelId }
    }
    throw new Error("No authorised reviewer is available for this reversal. Ask an administrator to grant the reversal permission.")
  }

  const [created] = await tx
    .insert(reversalRequests)
    .values({
      tenantId: ctx.tenantId,
      kind: input.kind,
      entityId: input.entityId,
      funnelId: target.funnelId,
      requesterMemberId: ctx.memberId,
      status: "pending",
      reason,
    })
    .returning({ id: reversalRequests.id })
  await writeAudit(tx, ctx, {
    action: `reversal.${input.kind}_requested`,
    entityType: "reversal_request",
    entityId: created.id,
    after: { kind: input.kind, entityId: input.entityId, label: target.label, reason },
  })
  const requesterName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
  const kindLabel = input.kind === "undo_won" ? "Undo Won" : "Undo invoiced"
  const { outboxIds: queued } = await enqueueNotificationsForMembers(tx, eligibleReviewers, {
    tenantId: ctx.tenantId,
    actorMemberId: ctx.memberId,
    kind: "approval.requested",
    title: `${kindLabel} requested: ${target.label}`,
    body: `${requesterName} requested ${kindLabel} on "${target.label}".`,
    href: `/approvals?tab=incoming&kind=reversal&id=${created.id}`,
    entityType: "reversal_request",
    entityId: created.id,
    sendEmail: true,
    emailSubject: `[Reversal Request] ${kindLabel}: ${target.label}`,
    emailCtaLabel: "Review reversal request",
    emailDetails: [
      { label: "Request", value: kindLabel },
      { label: "Record", value: target.label },
      { label: "Requested By", value: requesterName },
      { label: "Reason", value: reason },
    ],
  })
  if (outboxIds) outboxIds.push(...queued)
  return { requestId: created.id, completedDirectly: false, funnelId: target.funnelId }
}

export async function decideReversal(
  tx: Tx,
  ctx: ServerContext,
  input: { requestId: string; decision: "approved" | "rejected" | "cancelled"; note?: string },
  outboxIds?: string[]
): Promise<{ kind: ReversalKind; entityId: string; funnelId: string | null; projectId: string | null; quotationId: string | null }> {
  await lockRecordVoidGraph(tx, ctx.tenantId)
  const [request] = await tx
    .select()
    .from(reversalRequests)
    .where(and(eq(reversalRequests.tenantId, ctx.tenantId), eq(reversalRequests.id, input.requestId)))
    .limit(1)
    .for("update")
  if (!request) throw new Error("Reversal request not found.")
  if (request.status !== "pending") throw new Error("This reversal request has already been decided.")

  const note = (input.note ?? "").trim().slice(0, 1000) || null
  const target = await loadReversalTarget(tx, ctx.tenantId, request.kind, request.entityId)

  if (input.decision === "cancelled") {
    const allowed = ctx.isSuperadmin || canManageAllRecords(ctx) || request.requesterMemberId === ctx.memberId
    if (!allowed) throw new Error("Only the requester or an administrator can cancel this request.")
    await tx
      .update(reversalRequests)
      .set({
        status: "cancelled",
        decisionNote: note ?? (request.requesterMemberId !== ctx.memberId ? "Cancelled by administrator" : null),
        decidedByMemberId: ctx.memberId ?? null,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(reversalRequests.id, request.id))
    await writeAudit(tx, ctx, {
      action: `reversal.${request.kind}_cancelled`,
      entityType: "reversal_request",
      entityId: request.id,
      after: { kind: request.kind, entityId: request.entityId, note },
    })
    return { kind: request.kind, entityId: request.entityId, funnelId: target.funnelId, projectId: target.projectId, quotationId: target.quotationId }
  }

  const requiredPerm = requiredPermissionForReversal(request.kind)
  if (!ctx.isSuperadmin && !ctx.can(requiredPerm)) {
    throw new Error(`FORBIDDEN: missing ${requiredPerm}`)
  }
  if (ctx.memberId && request.requesterMemberId === ctx.memberId && !ctx.isSuperadmin) {
    throw new Error("Another authorised reviewer must decide your reversal request.")
  }
  if (input.decision === "rejected" && !note) {
    throw new Error("Enter a rejection reason.")
  }

  if (input.decision === "approved") {
    if (request.kind === "undo_won") {
      const res = await undoQuotationWon(tx, ctx, {
        quotationId: request.entityId,
        reason: request.reason,
        skipScopeCheck: true,
      })
      if (outboxIds) outboxIds.push(...res.outboxIds)
    } else {
      await executeRevertInvoicedInTx(tx, ctx, request.entityId, request.reason)
    }
  }

  await tx
    .update(reversalRequests)
    .set({
      status: input.decision,
      decisionNote: note,
      decidedByMemberId: ctx.memberId ?? null,
      decidedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(reversalRequests.id, request.id))
  await writeAudit(tx, ctx, {
    action: `reversal.${request.kind}_${input.decision}`,
    entityType: "reversal_request",
    entityId: request.id,
    after: { kind: request.kind, entityId: request.entityId, note },
  })
  const deciderName = ctx.memberId ? await lookupMemberName(tx, ctx.tenantId, ctx.memberId) : "Platform Admin"
  const kindLabel = request.kind === "undo_won" ? "Undo Won" : "Undo invoiced"
  const { outboxId } = await enqueueNotification(tx, {
    tenantId: ctx.tenantId,
    recipientMemberId: request.requesterMemberId,
    actorMemberId: ctx.memberId ?? null,
    kind: "approval.decided",
    title: `${kindLabel} ${input.decision}: ${target.label}`,
    body: `${deciderName} ${input.decision} your ${kindLabel} request for "${target.label}".`,
    href: `/approvals?tab=mine&kind=reversal&id=${request.id}`,
    entityType: "reversal_request",
    entityId: request.id,
    sendEmail: true,
    emailSubject: `[${input.decision === "approved" ? "Approved" : "Rejected"}] ${kindLabel}: ${target.label}`,
    emailCtaLabel: "View request",
    emailDetails: [
      { label: "Request", value: kindLabel },
      { label: "Record", value: target.label },
      { label: "Decision", value: input.decision === "approved" ? "Approved" : "Rejected" },
      ...(note ? [{ label: "Note", value: note }] : []),
    ],
  })
  if (outboxId && outboxIds) outboxIds.push(outboxId)
  return { kind: request.kind, entityId: request.entityId, funnelId: target.funnelId, projectId: target.projectId, quotationId: target.quotationId }
}
