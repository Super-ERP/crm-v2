import "server-only"
import { requiresCommitSetup, type ProjectCodeChoice } from "@/lib/commit-stage"
import { assignFunnelProjectCode, assertCommitNature, assertFunnelCodeAccess } from "./project-code-assignment"
import { assertBillingScheduleForFunnel, saveBillingSchedule, type BillingScheduleInput } from "./billing-schedule"
import { findManagerApprover, resolveApprovalRoute } from "./approval-routing"
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm"
import { runInTenant, type Tx } from "@/db"
import {
  funnels,
  opportunities,
  accounts,
  quotations,
  quotationLineItems,
  pipelineStages,
  funnelStageHistory,
  stageApprovalRequests,
  tenantSettings,
} from "@/db/schema"
import {
  recomputeOpportunityTotal,
} from "@/server/services/opportunity-container"
import { PERMISSIONS } from "@/lib/permissions"
import {
  buildStageGate,
  missingFromKeys,
  requiresCloseRemarks,
  closeRemarksLabel,
  stagesRequiredBefore,
  requiredKeysForStages,
  isPresetFieldKey,
  assertTransitionAllowed,
  isRollbackTransition,
  requiresApprovalForTransition,
  requiresTransitionReason,
  type CustomFunnelField,
  type StageGateState,
} from "@/lib/stage-gate"
import { writeAudit } from "@/server/audit"
import { logActivity } from "@/server/services/activity"
import { enqueueNotification, lookupMemberName } from "@/server/services/notifications"
import { scheduleOutboxDrain } from "@/server/services/mailer"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { canManageAllRecords } from "@/lib/access-scope"
import type { ServerContext } from "@/lib/server-context"
import { normalizeCustomFieldValue } from "@/lib/input-validation"
import { WON_STARTABLE_STATUSES, wonStageMoveBlockedMessage, type WonRequestPayload } from "@/lib/quotation-won"
import type { QuotationStatus } from "@/lib/quotation-transitions"
// Shared LOCAL YYYY-MM-DD formatter. Deriving `actualCloseDate` from this (a
// local-calendar slice) instead of a raw UTC `toISOString().slice(0,10)` keeps
// the date consistent with the `closedAt` timestamptz instead of rolling a day
// early for tenants east of UTC. (No per-tenant timezone field exists yet; the
// reporting layer remains the place to re-localize if needed.)
import { businessToday } from "@/lib/dates"

type StageRow = typeof pipelineStages.$inferSelect
type OppRow = typeof funnels.$inferSelect

function kindToStatus(kind: string): "open" | "won" | "lost" | "on_hold" {
  switch (kind) {
    case "WON":
      return "won"
    case "LOST":
      return "lost"
    case "PARKED":
      return "on_hold"
    default:
      return "open"
  }
}

/** Allocate on the first eligible entry, including a direct advance to Won. */
export function shouldAllocateOpportunityProjectCode(stageCode: string): boolean {
  return ["4a", "won"].includes(stageCode.trim().toLowerCase())
}

function normalizeAdvanceCustomFields(
  customFields: Record<string, string> | null | undefined,
  defs: CustomFunnelField[]
): Record<string, string> | undefined {
  if (customFields === undefined) return undefined
  const safeCustomFields = customFields ?? {}
  const byKey = new Map(defs.map((f) => [f.key, f]))
  const normalized: Record<string, string> = {}
  for (const [key, rawValue] of Object.entries(safeCustomFields)) {
    const def = byKey.get(key)
    if (!def) continue
    const type = def.type ?? "text"
    const options = type === "select" ? def.options ?? [] : []
    normalized[key] = normalizeCustomFieldValue(
      rawValue,
      type,
      options,
      `${def.label} (${key})`
    )
  }
  return normalized
}

/**
 * Create (or reuse) a pending stage approval request routed to the reporting manager.
 */
async function createApprovalRequest(
  tx: Tx,
  ctx: ServerContext,
  opp: OppRow,
  target: StageRow,
  approverMemberId: string,
  reason?: string,
  won?: { quotationId?: string; payload?: WonRequestPayload; seededMilestone?: boolean }
): Promise<{ approvalRequestId: string; created: boolean; wonReplaced: boolean }> {
  if (!ctx.memberId) throw new Error("No member context")

  const [existing] = await tx
    .select({ id: stageApprovalRequests.id, wonQuotationId: stageApprovalRequests.wonQuotationId, requesterMemberId: stageApprovalRequests.requesterMemberId })
    .from(stageApprovalRequests)
    .where(
      and(
        eq(stageApprovalRequests.funnelId, opp.id),
        eq(stageApprovalRequests.targetStageId, target.id),
        eq(stageApprovalRequests.status, "pending")
      )
    )
    .limit(1)
  const wonSet = {
    ...(won?.quotationId !== undefined ? { wonQuotationId: won.quotationId } : {}),
    ...(won?.payload !== undefined ? { wonPayload: won.payload } : {}),
  }
  const wonMetadata = won?.quotationId
    ? { wonQuotationId: won.quotationId, seededMilestone: !!won.seededMilestone }
    : undefined
  if (existing) {
    // A Mark as Won repeat refreshes the Won data on the pending request. The
    // requester and approver stay; the change is audited and notifies the approver.
    if (Object.keys(wonSet).length > 0) {
      await tx
        .update(stageApprovalRequests)
        .set(wonSet)
        .where(eq(stageApprovalRequests.id, existing.id))
      await writeAudit(tx, ctx, {
        action: "approval.won_updated",
        entityType: "stage_approval_request",
        entityId: existing.id,
        before: { wonQuotationId: existing.wonQuotationId },
        after: { wonQuotationId: won?.quotationId ?? existing.wonQuotationId },
        metadata: { ...wonMetadata, requesterMemberId: existing.requesterMemberId },
      })
      return { approvalRequestId: existing.id, created: false, wonReplaced: true }
    }
    return { approvalRequestId: existing.id, created: false, wonReplaced: false }
  }

  const [req] = await tx
    .insert(stageApprovalRequests)
    .values({
      tenantId: ctx.tenantId,
      funnelId: opp.id,
      requesterMemberId: ctx.memberId,
      fromStageId: opp.currentStageId,
      targetStageId: target.id,
      // Approval requests need an audit label, but requester does not need to
      // write a reason unless closing Lost/KIV.
      reason: reason?.trim() || "Stage advance requested",
      status: "pending",
      approverMemberId,
      ...wonSet,
    })
    .returning()
  await writeAudit(tx, ctx, {
    action: "approval.requested",
    entityType: "stage_approval_request",
    entityId: req.id,
    after: { funnelId: opp.id, targetStage: target.code },
    ...(wonMetadata ? { metadata: wonMetadata } : {}),
  })
  return { approvalRequestId: req.id, created: true, wonReplaced: false }
}

async function cancelPendingApprovalRequests(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  reason = "funnel moved back",
  exceptTargetStageId?: string
): Promise<void> {
  const pending = await tx
    .select({ id: stageApprovalRequests.id })
    .from(stageApprovalRequests)
    .where(
      and(
        eq(stageApprovalRequests.funnelId, funnelId),
        eq(stageApprovalRequests.status, "pending"),
        exceptTargetStageId ? sql`${stageApprovalRequests.targetStageId} <> ${exceptTargetStageId}` : undefined
      )
    )
    .for("update")

  for (const request of pending) {
    const cancelled = await tx
      .update(stageApprovalRequests)
      .set({
        status: "cancelled",
        decidedAt: new Date(),
        decisionNote: `Request cancelled because the ${reason}.`,
      })
      .where(
        and(
          eq(stageApprovalRequests.id, request.id),
          eq(stageApprovalRequests.status, "pending")
        )
      )
      .returning({ id: stageApprovalRequests.id })
    if (cancelled.length === 0) continue
    await writeAudit(tx, ctx, {
      action: "approval.cancelled",
      entityType: "stage_approval_request",
      entityId: request.id,
      after: { reason },
    })
  }
}

async function hasQualifyingQuotationForStage(
  tx: Tx,
  tenantId: string,
  funnelId: string
): Promise<boolean> {
  const rows = await tx.execute<{ ok: number }>(sql`
    select 1 as ok
    from quotations
    where tenant_id = ${tenantId}
      and funnel_id = ${funnelId}
      and deleted_at is null
      and status in ('approved', 'won')
      and bom_superseded_at is null
    limit 1
  `)
  return rows.length > 0
}

function stageGateState(
  opp: OppRow,
  container: typeof opportunities.$inferSelect,
  hasQualifyingQuote: boolean
): StageGateState {
  return {
    hasEstimate:
      (opp.estimatedAmount != null && Number(opp.estimatedAmount) > 0) ||
      (opp.amount != null && Number(opp.amount) === 0 && hasQualifyingQuote),
    hasCloseDate: !!opp.expectedCloseDate,
    hasContact: !!opp.primaryPersonId,
    hasNature:
      Array.isArray(opp.projectNatures) && opp.projectNatures.length > 0,
    hasQuote: hasQualifyingQuote,
    hasVision: !!container.vision?.trim(),
    hasPain: !!container.pain?.trim(),
    hasOwnerContact: !!container.ownerContactId,
    hasOwnerBudgetLimit:
      container.ownerBudgetLimit != null && Number(container.ownerBudgetLimit) > 0,
    hasOppEstimatedBudget:
      container.estimatedBudget != null && Number(container.estimatedBudget) > 0,
    hasOppEstimatedCloseDate: !!container.estimatedCloseDate,
    hasValue: !!container.value?.trim(),
    hasPowerSponsorContact: !!container.powerSponsorContactId,
    hasPowerSponsorBudgetLimit:
      container.powerSponsorBudgetLimit != null &&
      Number(container.powerSponsorBudgetLimit) > 0,
    hasControl: !!container.control?.trim(),
    hasProcurementStage: !!opp.procurementStage?.trim(),
    hasNegotiationDone: !!opp.negotiationDone,
    hasNegotiationDate: !!opp.negotiationDate,
    hasExpectedInvoice:
      !!opp.expectedInvoiceMonth && !!opp.expectedInvoiceYear,
    hasProjectYear: opp.projectYear != null,
    hasAwardDate: !!opp.awardDate,
    hasPurchaseOrderNumber: !!opp.purchaseOrderNumber?.trim(),
    hasContract: !!opp.contract?.trim(),
  }
}

function requiredKeysForTransition(
  allStages: StageRow[],
  from: StageRow,
  target: StageRow,
  customFieldDefs: CustomFunnelField[],
  skipPpvvc = false
): string[] {
  const customKeys = new Set(customFieldDefs.map((field) => field.key))
  return requiredKeysForStages(
    stagesRequiredBefore(allStages, from.id, target.id),
    {
      skipPpvvcForWonTransition: skipPpvvc || target.kind === "WON",
    }
  ).filter((key) => customKeys.has(key) || isPresetFieldKey(key))
}


async function applyStageMove(
  tx: Tx,
  ctx: ServerContext,
  opp: OppRow,
  toStage: StageRow,
  source: "manual" | "approval" | "quote_won" | "reopen",
  approvalRequestId?: string | null,
  reason?: string | null,
  /** Judge the billing schedule against this quotation (Mark as Won). */
  wonQuotationId?: string
): Promise<void> {
  const status = kindToStatus(toStage.kind)
  const closing = status === "won" || status === "lost"
  // Preserve the original close timestamp/date if the deal was already closed;
  // only stamp a new one when a still-open deal is being closed. Derive
  // actualCloseDate from this same timestamp so the date and timestamptz agree.
  const closeTs = closing ? opp.closedAt ?? new Date() : null
  // SF "Closed Remarks" persists to the dedicated per-kind text field (not
  // just funnel_stage_history.reason), so a report reading the funnel row
  // directly sees it too.
  const remarksSet: Partial<typeof funnels.$inferInsert> = {}
  if (reason?.trim()) {
    if (toStage.kind === "LOST") remarksSet.lostReason = reason.trim()
    else if (toStage.kind === "PARKED") remarksSet.kivReason = reason.trim()
  }
  await tx
    .update(funnels)
    .set({
      currentStageId: toStage.id,
      status,
      closedAt: closeTs,
      actualCloseDate: closeTs
        ? opp.actualCloseDate ?? businessToday(closeTs)
        : null,
      ...remarksSet,
    })
    .where(eq(funnels.id, opp.id))

  const commitStage = await tx.select({sortOrder:pipelineStages.sortOrder}).from(pipelineStages).where(and(eq(pipelineStages.pipelineId,opp.pipelineId),eq(pipelineStages.code,"4a"))).limit(1)
  // A reopen (Won/Lost/Parked → open stage) is a step back: the 4a commit
  // checks run again when the funnel moves forward, so they must not block
  // the reopen that lets the user revise the quotation and billing schedule.
  const [fromStage] = opp.currentStageId ? await tx.select().from(pipelineStages).where(eq(pipelineStages.id, opp.currentStageId)).limit(1) : []
  const reopening = !!fromStage && isRollbackTransition(fromStage, toStage)
  if (!reopening && (toStage.kind === "WON" || (toStage.kind === "OPEN" && commitStage[0] && toStage.sortOrder >= commitStage[0].sortOrder))) {
    await assertCommitNature(tx, ctx, opp)
    if (!opp.projectCode?.trim()) throw new Error("Choose a project code before advancing to 4a.")
    await assertBillingScheduleForFunnel(tx, opp.id, { quotationId: wonQuotationId })
  }

  // ── Salesforce "Closed Won" automations (core) ─────────────────────────────
  if (status === "won") {
    const wonSet: Partial<typeof funnels.$inferInsert> = {}
    // Award Date → Estimated Funnel Close Date.
    if (opp.awardDate) wonSet.expectedCloseDate = opp.awardDate
    // Quoted Amount → Estimated Funnel Amount (only on Full realisation, never overwriting BOM on partial).
    let isPartialWon = false
    if (wonQuotationId) {
      const [wq] = await tx
        .select({ realisationKind: quotations.realisationKind })
        .from(quotations)
        .where(eq(quotations.id, wonQuotationId))
        .limit(1)
      isPartialWon = wq?.realisationKind === "partial"
    }
    if (!isPartialWon && opp.amount != null && Number(opp.amount) >= 0) {
      wonSet.estimatedAmount = opp.amount
    }
    if (Object.keys(wonSet).length > 0) {
      await tx.update(funnels).set(wonSet).where(eq(funnels.id, opp.id))
    }
    // Account type Prospect → Customer (parent account + end-client bill-to/line accounts, without promoting plain Resellers).
    const customerAccountIds = new Set<string>([opp.accountId])
    const wonQuotesOnFunnel = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, opp.id), eq(quotations.status, "won"), isNull(quotations.deletedAt)))
    const quoteIdsToPromote = new Set<string>(
      [...wonQuotesOnFunnel.map((q) => q.id), wonQuotationId].filter((id): id is string => Boolean(id))
    )
    for (const qId of quoteIdsToPromote) {
      const [quoteRow] = await tx
        .select({
          billToAccountId: quotations.billToAccountId,
          billToAccountType: accounts.accountType,
        })
        .from(quotations)
        .leftJoin(accounts, eq(quotations.billToAccountId, accounts.id))
        .where(and(eq(quotations.id, qId), isNull(quotations.deletedAt)))
        .limit(1)
      if (
        quoteRow?.billToAccountId &&
        (quoteRow.billToAccountId === opp.accountId || quoteRow.billToAccountType !== "reseller")
      ) {
        customerAccountIds.add(quoteRow.billToAccountId)
      }
      const lineAccounts = await tx
        .select({ accountId: quotationLineItems.accountId })
        .from(quotationLineItems)
        .where(eq(quotationLineItems.quotationId, qId))
      for (const line of lineAccounts) {
        if (line.accountId) customerAccountIds.add(line.accountId)
      }
    }
    await tx
      .update(accounts)
      .set({ isCustomer: true })
      .where(
        and(
          inArray(accounts.id, [...customerAccountIds]),
          or(
            and(
              or(eq(accounts.accountType, "client"), isNull(accounts.accountType)),
              or(eq(accounts.isCustomer, false), isNull(accounts.isCustomer))
            ),
            and(eq(accounts.accountType, "reseller"), eq(accounts.isCustomer, false))
          )
        )
      )
    // Account type Prospect → Customer...
  }
  // Always refresh parent Opportunity container rollup on every status change
  // (including Closed Lost and Reopen from Lost), not only on Closed Won.
  await recomputeOpportunityTotal(tx, ctx.tenantId, opp.opportunityId)

  const ownerOrActorId = opp.ownerMemberId ?? ctx.memberId
  const candidateManager =
    source === "manual" &&
    !reopening &&
    toStage.kind === "OPEN" &&
    commitStage[0] &&
    toStage.sortOrder < commitStage[0].sortOrder &&
    ownerOrActorId
      ? await findManagerApprover(tx, ownerOrActorId, PERMISSIONS.STAGE_ADVANCE_APPROVE)
      : null
  const notifiedManagerId =
    candidateManager && candidateManager !== ctx.memberId ? candidateManager : null

  await tx.insert(funnelStageHistory).values({
    tenantId: ctx.tenantId,
    funnelId: opp.id,
    fromStageId: opp.currentStageId,
    toStageId: toStage.id,
    changedByMemberId: ctx.memberId,
    notifiedManagerId,
    approvalRequestId: approvalRequestId ?? null,
    probabilityAtChange: toStage.probability,
    valueAtChange: opp.amount,
    source,
    reason: reason ?? null,
  })

  if (notifiedManagerId) {
    const actorName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
    const fromLabel = fromStage?.name ?? "previous stage"
    await enqueueNotification(tx, {
      tenantId: ctx.tenantId,
      recipientMemberId: notifiedManagerId,
      actorMemberId: ctx.memberId,
      kind: "funnel.stage_moved",
      title: `${opp.name} moved to ${toStage.name}`,
      body: `${actorName} moved funnel "${opp.name}" from ${fromLabel} to ${toStage.name}.`,
      href: `/funnel/${opp.id}`,
      entityType: "funnel",
      entityId: opp.id,
      sendEmail: false,
    })
  }

  await writeAudit(tx, ctx, {
    action: "opportunity.stage_changed",
    entityType: "opportunity",
    entityId: opp.id,
    after: { stage: toStage.code, source },
  })
  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: opp.id,
    type: "stage_change",
    subject: `Stage → ${toStage.name}`,
  })
  // Stage + status feed the partner-facing intercompany mirror (no-op unless
  // this deal is intercompany). Loaded lazily so this next-free service carries
  // no static dependency on the finance plugin.
  if ((await getEntitledModuleMap()).finance) {
    const { syncIntercompanyMirror } = await import("@/server/services/intercompany")
    await syncIntercompanyMirror(tx, opp.id)
  }
}

export type AdvanceOutcome = { moved: boolean; approvalRequestId?: string }

export type AdvanceInput = {
  funnelId: string
  targetStageId: string
  reason?: string
  /** Custom-field values captured in the advance dialog, merged onto the
   *  funnel before the entry gate is evaluated. */
  customFields?: Record<string, string>
  /** Kanban moves do not require PPVVC completion before stage change. */
  skipPpvvc?: boolean
  projectCodeChoice?: ProjectCodeChoice
  billingSchedule?: BillingScheduleInput[]
  /** Stage-history source of a direct move. */
  source?: "manual" | "quote_won" | "reopen"
  /** Judge the billing schedule against this quotation as if it were Won (Mark as Won below 4a). */
  wonQuotationId?: string
  /** Stored on the approval request; applied by decideApproval. */
  wonRequest?: WonRequestPayload
  /** Mark as Won seeded the default 100% milestone for this request (recorded in its audit). */
  wonSeededMilestone?: boolean
  /** Authorized Won reopen path (`undoQuotationWon`) bypassing direct Won → open guards. */
  allowWonReopen?: boolean
}

/** The public stage-move input: never carries the Mark as Won fields. */
export type StageAdvanceRequest = Omit<AdvanceInput, "source" | "wonQuotationId" | "wonRequest" | "wonSeededMilestone" | "allowWonReopen">

/** Approvers with no superior act directly; everyone else routes to their reporting manager (with Sales Admin fallback to Funnel owner's line). */
async function findActiveApproverMember(tx: Tx, memberId: string, permission: string): Promise<string | null> {
  const rows = await tx.execute<{ memberId: string }>(sql`
    SELECT profile.member_id AS "memberId"
    FROM membership_profiles profile
    WHERE profile.member_id = ${memberId} AND profile.status = 'active' AND EXISTS (
      SELECT 1 FROM role_permissions rp
      JOIN permissions perm ON perm.id = rp.permission_id
      WHERE perm.key = ${permission} AND rp.role_id IN (
        SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = profile.member_id
        UNION ALL
        SELECT profile.role_id WHERE NOT EXISTS (
          SELECT 1 FROM member_roles mr WHERE mr.member_id = profile.member_id
        )
      )
    )
    LIMIT 1
  `)
  return rows[0]?.memberId ?? null
}

async function stageApprovalRoute(
  tx: Tx,
  ctx: ServerContext,
  from: StageRow,
  target: StageRow,
  allStages: StageRow[],
  funnelOwnerMemberId?: string | null
): Promise<{ direct: boolean; approverMemberId: string | null }> {
  if (!requiresApprovalForTransition(from, target, allStages)) {
    return { direct: true, approverMemberId: null }
  }
  try {
    return await resolveApprovalRoute(tx, ctx, PERMISSIONS.STAGE_ADVANCE_APPROVE)
  } catch (error) {
    if (
      ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY) &&
      funnelOwnerMemberId &&
      funnelOwnerMemberId !== ctx.memberId
    ) {
      const ownerManager = await findManagerApprover(
        tx,
        funnelOwnerMemberId,
        PERMISSIONS.STAGE_ADVANCE_APPROVE
      )
      if (ownerManager && ownerManager !== ctx.memberId) {
        return { direct: false, approverMemberId: ownerManager }
      }
      const ownerSelf = await findActiveApproverMember(
        tx,
        funnelOwnerMemberId,
        PERMISSIONS.STAGE_ADVANCE_APPROVE
      )
      if (ownerSelf) return { direct: false, approverMemberId: ownerSelf }
    }
    throw error
  }
}

/** Same route decision advanceStageInTx makes; used by the Won preflight. */
export async function wouldNeedStageApproval(
  tx: Tx,
  ctx: ServerContext,
  funnel: { currentStageId: string; pipelineId: string; ownerMemberId?: string | null },
  targetStageId: string
): Promise<boolean> {
  const allStages = await tx
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, funnel.pipelineId))
  const from = allStages.find((s) => s.id === funnel.currentStageId)
  if (!from) throw new Error("Current stage not found")
  const target = allStages.find((s) => s.id === targetStageId)
  if (!target) throw new Error("Stage not found")
  return !(await stageApprovalRoute(tx, ctx, from, target, allStages, funnel.ownerMemberId)).direct
}

/**
 * Labels of the entry fields a forward move to `targetStageId` would still
 * miss: the same gate advanceStageInTx applies (PPVVC is skipped for Closed
 * Won). Read-only; used by the Mark as Won checks.
 */
export async function missingStageEntryFieldEntries(
  tx: Tx,
  ctx: ServerContext,
  opp: OppRow,
  targetStageId: string,
  opts?: { willSeedMilestone?: boolean }
): Promise<{ key: string; label: string }[]> {
  const allStages = await tx
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, opp.pipelineId))
  const from = allStages.find((s) => s.id === opp.currentStageId)
  const target = allStages.find((s) => s.id === targetStageId)
  if (!from || !target || target.sortOrder <= from.sortOrder || isRollbackTransition(from, target)) return []
  const [container] = await tx
    .select()
    .from(opportunities)
    .where(and(eq(opportunities.id, opp.opportunityId), isNull(opportunities.deletedAt)))
    .limit(1)
  if (!container) return []
  const [settings] = await tx
    .select({ customFunnelFields: tenantSettings.customFunnelFields })
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, ctx.tenantId))
    .limit(1)
  const defs = settings?.customFunnelFields ?? []
  const hasQualifyingQuote = await hasQualifyingQuotationForStage(tx, ctx.tenantId, opp.id)
  const gate = buildStageGate(stageGateState(opp, container, hasQualifyingQuote), (opp.customFields ?? {}) as Record<string, unknown>, defs)
  const missing = missingFromKeys(requiredKeysForTransition(allStages, from, target, defs), gate)
  if (missing.some((m) => m.key === "expectedInvoice")) {
    let satisfied = !!opts?.willSeedMilestone
    if (!satisfied) {
      const [earliest] = await tx.execute<{ id: string }>(sql`
        select id from payment_milestones
        where funnel_id = ${opp.id} and tenant_id = ${ctx.tenantId} and deleted_at is null
          and expected_invoice_month is not null and expected_invoice_year is not null
        limit 1
      `)
      satisfied = !!earliest
    }
    if (!satisfied && Number(opp.amount ?? 0) === 0 && hasQualifyingQuote) {
      satisfied = true
    }
    if (satisfied) return missing.filter((m) => m.key !== "expectedInvoice")
  }
  return missing
}

export async function missingStageEntryFields(
  tx: Tx,
  ctx: ServerContext,
  opp: OppRow,
  targetStageId: string,
  opts?: { willSeedMilestone?: boolean }
): Promise<string[]> {
  const missing = await missingStageEntryFieldEntries(tx, ctx, opp, targetStageId, opts)
  return missing.map((m) => m.label)
}

/** Cancel pending requests on the Funnel that target a different stage (a Won request replaces them). */
export async function cancelOtherPendingApprovalRequests(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  keepTargetStageId: string
): Promise<void> {
  await cancelPendingApprovalRequests(tx, ctx, funnelId, "Funnel was marked as Won", keepTargetStageId)
}

async function assertWonReopenAllowed(
  tx: Tx,
  tenantId: string,
  funnelId: string
): Promise<string | null> {
  const rows = await tx.execute<{
    won_quote: string | null
    has_invoiced_or_finance: boolean
    has_project: boolean
  }>(sql`
    select
      (select q.quote_number from quotations q
       where q.tenant_id = ${tenantId} and q.funnel_id = ${funnelId}
         and q.deleted_at is null and q.status = 'won'
       limit 1) as won_quote,
      exists(
        select 1 from payment_milestones m
        where m.tenant_id = ${tenantId} and m.funnel_id = ${funnelId}
          and m.deleted_at is null
          and (
            m.status = 'invoiced'
            or exists(
              select 1 from finance_docs d
              where d.tenant_id = m.tenant_id and d.milestone_id = m.id
                and d.status <> 'cancelled'
            )
          )
      ) as has_invoiced_or_finance,
      exists(
        select 1 from projects p
        where p.tenant_id = ${tenantId} and p.deleted_at is null
          and (
            p.funnel_id = ${funnelId}
            or p.quotation_id in (
              select q.id from quotations q
              where q.tenant_id = ${tenantId} and q.funnel_id = ${funnelId}
            )
          )
      ) as has_project
  `)
  const row = rows[0]
  if (!row) return null
  if (row.won_quote) {
    return `Use Undo Won on ${row.won_quote} to reopen this Closed Won Funnel. Sales Admin or an Admin can do this.`
  }
  if (row.has_invoiced_or_finance) {
    return "Cannot reopen this Closed Won Funnel because it has invoiced milestones or active finance documents."
  }
  if (row.has_project) {
    return "Cannot reopen this Closed Won Funnel because a delivery Project is linked. Request Void on that Project first."
  }
  return null
}

/**
 * The stage move inside the caller's transaction. The caller must hold
 * `stage.advance` and schedule an outbox drain for the returned ids after
 * commit. See requestStageAdvance for the two gates.
 */
export async function advanceStageInTx(
  tx: Tx,
  ctx: ServerContext,
  input: AdvanceInput
): Promise<AdvanceOutcome & { outboxIds: string[] }> {
  const outboxIds: string[] = []
  const opp = await assertFunnelCodeAccess(tx, ctx, input.funnelId)

  // The SF-parity validation rules read the parent Opportunity CONTAINER's
  // live fields (e.g. `Opportunity__r.Vision__c`), not the funnel's cascaded
  // copy, which can drift after a container edit.
  const [container] = await tx
    .select()
    .from(opportunities)
    .where(
      and(
        eq(opportunities.id, opp.opportunityId),
        isNull(opportunities.deletedAt)
      )
    )
    .limit(1)
  if (!container) throw new Error("Opportunity not found")

  // Every stage of this funnel — needed to resolve the requirements of any
  // intermediate stages a multi-stage jump skips over.
  const allStages = await tx
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, opp.pipelineId))

  const from = allStages.find((s) => s.id === opp.currentStageId)
  if (!from) throw new Error("Current stage not found")

  const target = allStages.find((s) => s.id === input.targetStageId)
  if (!target) throw new Error("Stage not found")
  if (target.pipelineId !== opp.pipelineId)
    throw new Error("Stage does not belong to this funnel")

  // Enforce the stage state machine before anything else.
  assertTransitionAllowed(from, target)
  if (from.kind === "WON" && !input.allowWonReopen) {
    const reopenBlocker = await assertWonReopenAllowed(tx, ctx.tenantId, opp.id)
    if (reopenBlocker) throw new Error(reopenBlocker)
  }
  const rollback = isRollbackTransition(from, target)
  const hasQualifyingQuote = await hasQualifyingQuotationForStage(tx, ctx.tenantId, opp.id)
  if (!rollback && requiresCommitSetup(from, target, allStages)) {
    if (!hasQualifyingQuote && !input.wonQuotationId) {
      throw new Error("Approve a quotation matching the current BOM before advancing to 4a.")
    }
    await assertCommitNature(tx, ctx, opp)
    if (!input.projectCodeChoice || !["new", "existing"].includes(input.projectCodeChoice.mode)) throw new Error("Choose Generate new project code or Select existing project code before advancing to 4a.")
    opp.projectCode = await assignFunnelProjectCode(tx, ctx, opp.id, input.projectCodeChoice)
    if (input.billingSchedule !== undefined) {
      if (!ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE)) throw new Error("FORBIDDEN: missing payment_milestone.manage")
      await saveBillingSchedule(tx, { funnelId: opp.id, rows: input.billingSchedule })
    }
    const skipPreSeedBillingCheck = Boolean(input.wonRequest && input.wonSeededMilestone)
    if (!skipPreSeedBillingCheck) {
      await assertBillingScheduleForFunnel(tx, opp.id, {
        quotationId: input.wonQuotationId,
        realisationKind: input.wonRequest?.realisationKind,
      })
    }
    // Compatibility fields summarize the earliest scheduled invoice, while the
    // schedule remains the authoritative per-row forecast.
    const rows = await tx.execute<{month:string;year:number}>(sql`select expected_invoice_month as month, expected_invoice_year as year from payment_milestones where funnel_id=${opp.id} and tenant_id=${ctx.tenantId} and deleted_at is null order by expected_invoice_year, array_position(ARRAY['January','February','March','April','May','June','July','August','September','October','November','December'],expected_invoice_month),sort_order limit 1`)
    if (rows[0]) {
      opp.expectedInvoiceMonth=rows[0].month; opp.expectedInvoiceYear=rows[0].year
      await tx.update(funnels).set({expectedInvoiceMonth:opp.expectedInvoiceMonth,expectedInvoiceYear:opp.expectedInvoiceYear}).where(eq(funnels.id,opp.id))
    }
  }

  const [settings] = await tx
    .select()
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, ctx.tenantId))
    .limit(1)
  const customFieldDefs = settings?.customFunnelFields ?? []
  const stageCustomFields = normalizeAdvanceCustomFields(
    input.customFields,
    customFieldDefs
  )

  // Merge the dialog's custom-field values onto the funnel before evaluating
  // the gate, so the info the user just filled in counts.
  const mergedCustom: Record<string, unknown> = {
    ...((opp.customFields ?? {}) as Record<string, unknown>),
    ...(stageCustomFields ?? {}),
  }

  if (target.kind === "LOST") {
    const [activeProject] = await tx.execute<{ id: string; project_code: string }>(
      sql`select id, project_code from projects where tenant_id = ${ctx.tenantId} and funnel_id = ${opp.id} and deleted_at is null limit 1`
    )
    if (activeProject) {
      throw new Error(`Cannot mark Closed Lost while Delivery Project ${activeProject.project_code} is active. Void the Project first.`)
    }
    const [lockedMs] = await tx.execute<{ id: string }>(
      sql`select m.id from payment_milestones m where m.tenant_id = ${ctx.tenantId} and m.funnel_id = ${opp.id} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.tenant_id = m.tenant_id and d.milestone_id = m.id and d.status <> 'cancelled')) limit 1`
    )
    if (lockedMs) {
      throw new Error("Cannot mark Closed Lost while payment milestones are invoiced or linked to finance documents.")
    }
  }

  // Entry requirements: the information that must be on the funnel before it
  // may enter this stage (mirrors Salesforce's "fill the info to mark this
  // stage" gate). Authoritative — the dialog pre-checks the same rules.
  // Presets read real columns; custom fields read the merged values. A
  // multi-stage jump (e.g. 0e→4a) must satisfy every stage it passes through.
  const stageGate = buildStageGate(
    stageGateState(opp, container, hasQualifyingQuote),
    mergedCustom,
    customFieldDefs
  )
  const requiredKeys = requiredKeysForTransition(
    allStages,
    from,
    target,
    customFieldDefs,
    input.skipPpvvc
  )
  let missing = rollback ? [] : missingFromKeys(requiredKeys, stageGate)
  if (!rollback && missing.some((m) => m.key === "expectedInvoice")) {
    const [earliest] = await tx.execute<{ month: string; year: number }>(sql`
      select expected_invoice_month as month, expected_invoice_year as year
      from payment_milestones
      where funnel_id = ${opp.id} and tenant_id = ${ctx.tenantId} and deleted_at is null
        and expected_invoice_month is not null and expected_invoice_year is not null
      order by expected_invoice_year,
        array_position(ARRAY['January','February','March','April','May','June','July','August','September','October','November','December'], expected_invoice_month),
        sort_order
      limit 1
    `)
    if (earliest) {
      opp.expectedInvoiceMonth = earliest.month
      opp.expectedInvoiceYear = earliest.year
      await tx
        .update(funnels)
        .set({ expectedInvoiceMonth: earliest.month, expectedInvoiceYear: earliest.year })
        .where(eq(funnels.id, opp.id))
      missing = missing.filter((m) => m.key !== "expectedInvoice")
    } else {
      let expectedInvoiceCovered = Boolean(input.wonRequest && input.wonSeededMilestone)
      if (!expectedInvoiceCovered && Number(opp.amount ?? 0) === 0 && hasQualifyingQuote) {
        expectedInvoiceCovered = true
      }
      if (!expectedInvoiceCovered && input.wonQuotationId) {
        const [wq] = await tx
          .select({ subtotal: quotations.subtotal, discountTotal: quotations.discountTotal })
          .from(quotations)
          .where(and(eq(quotations.id, input.wonQuotationId), eq(quotations.tenantId, ctx.tenantId)))
          .limit(1)
        if (wq && Math.round((Number(wq.subtotal ?? 0) - Number(wq.discountTotal ?? 0)) * 100) === 0) {
          expectedInvoiceCovered = true
        }
      }
      if (expectedInvoiceCovered) {
        missing = missing.filter((m) => m.key !== "expectedInvoice")
      }
    }
  }
  if (!rollback && missing.length > 0) {
    throw new Error(
      `Add ${missing.map((m) => m.label).join(", ")} before moving to ${target.name}.`
    )
  }
  if (requiresTransitionReason(from, target) && !input.reason?.trim()) {
    throw new Error(
      `${(from.kind === "LOST" || from.kind === "WON") && !requiresCloseRemarks(target.kind) ? "Reopen reason" : closeRemarksLabel(target.kind)} is required to move to ${target.name}.`
    )
  }

  // Persist the captured custom-field values (even when the move only queues
  // an approval — the info is now on record for the approver).
  if (stageCustomFields && Object.keys(stageCustomFields).length > 0) {
    await tx
      .update(funnels)
      .set({ customFields: mergedCustom as Record<string, string> })
      .where(eq(funnels.id, opp.id))
  }

  if (!ctx.memberId && !ctx.isSuperadmin) throw new Error("An active member is required to change stage")
  const route = await stageApprovalRoute(tx, ctx, from, target, allStages, opp.ownerMemberId)

  if (route.direct) {
    await cancelPendingApprovalRequests(tx, ctx, opp.id, rollback ? "funnel moved back" : "funnel moved directly")
    await applyStageMove(
      tx,
      ctx,
      opp,
      target,
      input.source ?? "manual",
      null,
      input.reason?.trim() || null,
      input.wonQuotationId
    )
    return { moved: true, outboxIds }
  }

  if (!route.approverMemberId) throw new Error("No eligible reporting manager")
  const { approvalRequestId, created, wonReplaced } = await createApprovalRequest(
    tx,
    ctx,
    opp,
    target,
    route.approverMemberId,
    input.reason,
    { quotationId: input.wonQuotationId, payload: input.wonRequest, seededMilestone: input.wonSeededMilestone }
  )
  if (created || wonReplaced) {
    const requesterName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
    const { outboxId } = await enqueueNotification(tx, {
      tenantId: ctx.tenantId,
      recipientMemberId: route.approverMemberId,
      actorMemberId: ctx.memberId,
      kind: "approval.requested",
      title: wonReplaced
        ? `Won request updated: ${opp.name}`
        : `Stage approval requested: ${opp.name}`,
      body: wonReplaced
        ? `${requesterName} updated the pending Won request on "${opp.name}".`
        : `${requesterName} requested moving funnel "${opp.name}" from ${from.name} to ${target.name}.`,
      href: `/approvals?tab=incoming&kind=stage&id=${approvalRequestId}`,
      entityType: "stage_approval_request",
      entityId: approvalRequestId,
      sendEmail: true,
      emailSubject: `[Approval Needed] Stage move to ${target.name}: ${opp.name}`,
      emailCtaLabel: "Review stage request",
      emailDetails: [
        { label: "Funnel", value: opp.name },
        { label: "From Stage", value: from.name },
        { label: "Target Stage", value: target.name },
        { label: "Requested By", value: requesterName },
        ...(input.reason?.trim() ? [{ label: "Reason", value: input.reason.trim() }] : []),
      ],
    })
    if (outboxId) outboxIds.push(outboxId)
  }
  return { moved: false, approvalRequestId, outboxIds }
}

/**
 * Two gates: (1) the caller must already hold `stage.advance`. (2) if the target
 * stage requires approval AND the actor does not hold stage-approval permission, the stage does NOT move — a pending approval request is
 * created and routed to the upline. Otherwise the stage moves immediately.
 */
export async function requestStageAdvance(
  ctx: ServerContext,
  input: StageAdvanceRequest
): Promise<AdvanceOutcome> {
  if (!ctx.can(PERMISSIONS.STAGE_ADVANCE)) throw new Error("FORBIDDEN: missing stage.advance")
  // Server-action input is not runtime-typed: copy only the public fields so a
  // crafted request cannot set the Won-only fields (Mark as Won calls
  // advanceStageInTx directly).
  const safeInput: StageAdvanceRequest = {
    funnelId: input.funnelId,
    targetStageId: input.targetStageId,
    reason: input.reason,
    customFields: input.customFields,
    skipPpvvc: input.skipPpvvc,
    projectCodeChoice: input.projectCodeChoice,
    billingSchedule: input.billingSchedule,
  }
  const { outboxIds, ...outcome } = await runInTenant(
    ctx.tenantId,
    (tx) => advanceStageInTx(tx, ctx, safeInput),
    { deadlockRetries: 2 }
  )
  scheduleOutboxDrain(ctx.tenantId, outboxIds)
  return outcome
}

/**
 * Outcome of a decision. `status` is the request's resolved status — note the
 * extra `"obsolete"` value: an approve that could no longer be applied because
 * the funnel had already moved past/closed the target stage (the request is
 * recorded as `rejected` in the DB with an explanatory note, but reported as
 * obsolete here so the UI can show a neutral, non-error message). `message` is a
 * friendly, user-facing summary the caller can surface in a toast.
 */
export type DecisionOutcome = {
  status: "approved" | "rejected" | "cancelled" | "obsolete"
  message: string
}

async function resolveApprovalAsObsolete(
  tx: Tx,
  ctx: ServerContext,
  requestId: string,
  note: string
): Promise<DecisionOutcome> {
  const resolved = await tx
    .update(stageApprovalRequests)
    .set({
      status: "rejected",
      approverMemberId: ctx.memberId,
      decidedAt: new Date(),
      decisionNote: note,
    })
    .where(
      and(
        eq(stageApprovalRequests.id, requestId),
        eq(stageApprovalRequests.status, "pending")
      )
    )
    .returning({ id: stageApprovalRequests.id })
  if (resolved.length === 0) throw new Error("Request already decided")
  await writeAudit(tx, ctx, {
    action: "approval.obsolete",
    entityType: "stage_approval_request",
    entityId: requestId,
    after: { reason: note },
  })
  return { status: "obsolete", message: note }
}

/** Approve (performs the move), reject (no change), or cancel (requester only). */
export async function decideApproval(
  ctx: ServerContext,
  input: {
    requestId: string
    decision: "approved" | "rejected" | "cancelled"
    note?: string
  }
): Promise<DecisionOutcome> {
  const outboxIds: string[] = []
  const outcome = await runInTenant(ctx.tenantId, async (tx) => {
    // Rejections only need the request lock. Approvals lock funnel then request
    // below, matching stage advancement lock order.
    const initialQuery = tx
      .select()
      .from(stageApprovalRequests)
      .where(eq(stageApprovalRequests.id, input.requestId))
      .limit(1)
    const [initialReq] = await (input.decision === "rejected"
      ? initialQuery.for("update")
      : initialQuery)
    if (!initialReq) throw new Error("Request not found")
    let req = initialReq
    if (req.status !== "pending") throw new Error("Request already decided")

    if (input.decision === "cancelled") {
      if (req.requesterMemberId !== ctx.memberId && !canManageAllRecords(ctx) && !ctx.isSuperadmin)
        throw new Error("Only the requester or an administrator can cancel")
      const cancelledByAdmin = req.requesterMemberId !== ctx.memberId
      const decisionNote = input.note?.trim() || (cancelledByAdmin ? "Cancelled by administrator" : null)
      // Conditional update guarded by status so a racing decision can't be
      // overwritten; rowCount of 0 means it was already decided.
      const cancelled = await tx
        .update(stageApprovalRequests)
        .set({ status: "cancelled", decidedAt: new Date(), decisionNote })
        .where(
          and(
            eq(stageApprovalRequests.id, req.id),
            eq(stageApprovalRequests.status, "pending")
          )
        )
        .returning({ id: stageApprovalRequests.id })
      if (cancelled.length === 0) throw new Error("Request already decided")
      await writeAudit(tx, ctx, {
        action: "approval.cancelled",
        entityType: "stage_approval_request",
        entityId: req.id,
        after: { cancelledByAdmin, decisionNote },
      })
      return { status: "cancelled", message: "Request cancelled" } as const
    }

    const assertCanDecideBasic = () => {
      if (req.requesterMemberId === ctx.memberId)
        throw new Error("Cannot approve your own request")
      if (ctx.isSuperadmin) return
      if (!ctx.memberId || !ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE))
        throw new Error("Not authorized to decide this request")
    }
    const assertCurrentApprover = async (funnelOwnerMemberId?: string | null) => {
      assertCanDecideBasic()
      if (ctx.isSuperadmin) return
      let liveApprover = await findManagerApprover(
        tx,
        req.requesterMemberId,
        PERMISSIONS.STAGE_ADVANCE_APPROVE
      )
      if (
        !liveApprover &&
        (req.wonQuotationId ||
          (await findActiveApproverMember(tx, req.requesterMemberId, PERMISSIONS.QUOTATION_MANAGE_ANY)))
      ) {
        const ownerId =
          funnelOwnerMemberId !== undefined
            ? funnelOwnerMemberId
            : (
                await tx
                  .select({ ownerMemberId: funnels.ownerMemberId })
                  .from(funnels)
                  .where(eq(funnels.id, req.funnelId))
                  .limit(1)
              )[0]?.ownerMemberId ?? null
        if (ownerId && ownerId !== req.requesterMemberId) {
          const ownerManager = await findManagerApprover(tx, ownerId, PERMISSIONS.STAGE_ADVANCE_APPROVE)
          liveApprover =
            (ownerManager && ownerManager !== req.requesterMemberId ? ownerManager : null) ??
            (ownerId === ctx.memberId && ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE) ? ownerId : null)
        }
      }
      if (liveApprover !== ctx.memberId) {
        throw new Error("Not authorized to decide this request")
      }
    }
    // Reject already holds the request row; approval locks funnel then request.
    // Delay the recursive route read until after those locks so it is current
    // and successful approvals need only one route query.
    if (input.decision === "rejected") await assertCurrentApprover()
    else assertCanDecideBasic()

    if (input.decision === "rejected") {
      const rejected = await tx
        .update(stageApprovalRequests)
        .set({
          status: "rejected",
          approverMemberId: ctx.memberId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
        })
        .where(
          and(
            eq(stageApprovalRequests.id, req.id),
            eq(stageApprovalRequests.status, "pending")
          )
        )
        .returning({ id: stageApprovalRequests.id })
      if (rejected.length === 0) throw new Error("Request already decided")
      await writeAudit(tx, ctx, {
        action: "approval.rejected",
        entityType: "stage_approval_request",
        entityId: req.id,
      })
      const [funnelRow] = await tx
        .select({ name: funnels.name })
        .from(funnels)
        .where(eq(funnels.id, req.funnelId))
        .limit(1)
      const [targetStage] = await tx
        .select({ name: pipelineStages.name })
        .from(pipelineStages)
        .where(eq(pipelineStages.id, req.targetStageId))
        .limit(1)
      const deciderName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
      const funnelName = funnelRow?.name ?? "Funnel"
      const targetName = targetStage?.name ?? "target stage"
      const note = input.note?.trim() || null
      const { outboxId } = await enqueueNotification(tx, {
        tenantId: ctx.tenantId,
        recipientMemberId: req.requesterMemberId,
        actorMemberId: ctx.memberId,
        kind: "approval.decided",
        title: `Stage move rejected: ${funnelName}`,
        body: `${deciderName} rejected moving "${funnelName}" to ${targetName}.${note ? ` Note: ${note}` : ""}`,
        href: `/approvals?tab=mine&kind=stage&id=${req.id}`,
        entityType: "stage_approval_request",
        entityId: req.id,
        sendEmail: true,
        emailSubject: `[Rejected] Stage move to ${targetName}: ${funnelName}`,
        emailCtaLabel: "View request",
        emailDetails: [
          { label: "Funnel", value: funnelName },
          { label: "Target Stage", value: targetName },
          { label: "Decision", value: "Rejected" },
          ...(note ? [{ label: "Reason", value: note }] : []),
        ],
      })
      if (outboxId) outboxIds.push(outboxId)
      return { status: "rejected", message: "Request rejected" } as const
    }

    // Approved: lock the funnel and re-validate the transition against its
    // *current* stage — it may have advanced to/past the target, or closed
    // entirely, since the request was filed.
    const [opp] = await tx
      .select()
      .from(funnels)
      .where(eq(funnels.id, req.funnelId))
      .limit(1)
      .for("update")
    if (!opp) throw new Error("Funnel or stage missing")
    const [lockedReq] = await tx
      .select()
      .from(stageApprovalRequests)
      .where(eq(stageApprovalRequests.id, req.id))
      .limit(1)
      .for("update")
    if (!lockedReq || lockedReq.status !== "pending")
      throw new Error("Request already decided")
    req = lockedReq
    // A reporting-line or role change may have committed while locks waited.
    await assertCurrentApprover(opp.ownerMemberId)
    const [from] = await tx
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.id, opp.currentStageId))
      .limit(1)
    const [target] = await tx
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.id, req.targetStageId))
      .limit(1)
    if (!from || !target) throw new Error("Funnel or stage missing")

    // A request represents one exact transition. Resolve it as obsolete if
    // current state can no longer perform that forward move. This path must
    // commit the request decision, otherwise stale requests remain pending.
    const transitionStillAllowed = (() => {
      try {
        assertTransitionAllowed(from, target)
        return true
      } catch {
        return false
      }
    })()
    const staleTransition =
      !transitionStillAllowed ||
      from.id === target.id ||
      target.pipelineId !== opp.pipelineId ||
      req.fromStageId !== from.id ||
      (isRollbackTransition(from, target) && !requiresApprovalForTransition(from, target))
    if (staleTransition) {
      const closeNote =
        "This funnel no longer has the requested forward transition; request closed."
      const note = input.note?.trim()
        ? `${input.note.trim()} — ${closeNote}`
        : closeNote
      return resolveApprovalAsObsolete(tx, ctx, req.id, note)
    }

    if (from.kind === "WON") {
      const reopenBlocker = await assertWonReopenAllowed(tx, ctx.tenantId, opp.id)
      if (reopenBlocker) {
        const note = input.note?.trim() ? `${input.note.trim()} — ${reopenBlocker}` : reopenBlocker
        return resolveApprovalAsObsolete(tx, ctx, req.id, note)
      }
    }

    const [container] = await tx
      .select()
      .from(opportunities)
      .where(
        and(
          eq(opportunities.id, opp.opportunityId),
          isNull(opportunities.deletedAt)
        )
      )
      .limit(1)
      .for("update")
    const [settings] = await tx
      .select()
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)
    const allStages = await tx
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.pipelineId, opp.pipelineId))
    if (!container) {
      return resolveApprovalAsObsolete(
        tx,
        ctx,
        req.id,
        "Current funnel data is unavailable; request closed."
      )
    }
    const customFieldDefs = settings?.customFunnelFields ?? []
    const requiredKeys = requiredKeysForTransition(
      allStages,
      from,
      target,
      customFieldDefs
    )
    const hasQualifyingQuote = await hasQualifyingQuotationForStage(tx, ctx.tenantId, opp.id)
    let missing = missingFromKeys(
      requiredKeys,
      buildStageGate(
        stageGateState(opp, container, hasQualifyingQuote),
        (opp.customFields ?? {}) as Record<string, unknown>,
        customFieldDefs
      )
    )
    if (missing.some((m) => m.key === "expectedInvoice")) {
      const [earliest] = await tx.execute<{ month: string; year: number }>(sql`
        select expected_invoice_month as month, expected_invoice_year as year
        from payment_milestones
        where funnel_id = ${opp.id} and tenant_id = ${ctx.tenantId} and deleted_at is null
          and expected_invoice_month is not null and expected_invoice_year is not null
        order by expected_invoice_year,
          array_position(ARRAY['January','February','March','April','May','June','July','August','September','October','November','December'], expected_invoice_month),
          sort_order
        limit 1
      `)
      if (earliest) {
        opp.expectedInvoiceMonth = earliest.month
        opp.expectedInvoiceYear = earliest.year
        await tx
          .update(funnels)
          .set({ expectedInvoiceMonth: earliest.month, expectedInvoiceYear: earliest.year })
          .where(eq(funnels.id, opp.id))
        missing = missing.filter((m) => m.key !== "expectedInvoice")
      } else if (req.wonQuotationId && req.wonPayload) {
        const [anyMilestone] = await tx.execute<{ id: string }>(sql`
          select id from payment_milestones
          where funnel_id = ${opp.id} and tenant_id = ${ctx.tenantId} and deleted_at is null
          limit 1
        `)
        if (!anyMilestone) {
          // 0 milestones on a Won request will be seeded on approval (Decision 2) or is an RM 0.00 FOC deal (Decision 3).
          missing = missing.filter((m) => m.key !== "expectedInvoice")
        }
      } else if (Number(opp.amount ?? 0) === 0 && hasQualifyingQuote) {
        missing = missing.filter((m) => m.key !== "expectedInvoice")
      }
    }
    if (missing.length > 0) {
      const closeNote = `Current requirements are no longer satisfied: ${missing
        .map((field) => field.label)
        .join(", ")}. Request closed.`
      const note = input.note?.trim()
        ? `${input.note.trim()} — ${closeNote}`
        : closeNote
      return resolveApprovalAsObsolete(tx, ctx, req.id, note)
    }

    // A Won request (JIE-113) also needs its quotation to still be startable
    // (or already Won, ruling R9). Full realisations close as obsolete if
    // another Realised quotation appeared in the meantime; Partial/Addendum
    // realisations coexist cleanly with existing Realised quotations.
    const won = req.wonQuotationId && req.wonPayload
      ? { quotationId: req.wonQuotationId, payload: req.wonPayload }
      : null
    if (won) {
      const [quote] = await tx
        .select({
          status: quotations.status,
          funnelId: quotations.funnelId,
          deletedAt: quotations.deletedAt,
          bomSupersededAt: quotations.bomSupersededAt,
        })
        .from(quotations)
        .where(and(eq(quotations.id, won.quotationId), eq(quotations.tenantId, ctx.tenantId)))
        .limit(1)
        .for("update")
      const requestKind = won.payload.realisationKind ?? "full"
      const [otherWon] = requestKind === "full"
        ? await tx
            .select({ id: quotations.id })
            .from(quotations)
            .where(and(
              eq(quotations.tenantId, ctx.tenantId),
              eq(quotations.funnelId, opp.id),
              ne(quotations.id, won.quotationId),
              isNull(quotations.deletedAt),
              eq(quotations.status, "won")
            ))
            .limit(1)
        : []
      const startable = !!quote && !quote.deletedAt && quote.funnelId === opp.id &&
        quote.bomSupersededAt === null &&
        (quote.status === "won" || WON_STARTABLE_STATUSES.includes(quote.status as QuotationStatus))
      if (!startable || otherWon) {
        const closeNote = "The quotation changed after the request; request closed."
        const note = input.note?.trim()
          ? `${input.note.trim()} — ${closeNote}`
          : closeNote
        return resolveApprovalAsObsolete(tx, ctx, req.id, note)
      }
    }

    // A plain Closed Won request (no Won quotation): if a live, non-Won
    // approved quotation exists, the Funnel closes through Mark as Won instead.
    if (!won && target.kind === "WON") {
      const [eligible] = await tx
        .select({ quoteNumber: quotations.quoteNumber })
        .from(quotations)
        .where(and(
          eq(quotations.tenantId, ctx.tenantId),
          eq(quotations.funnelId, opp.id),
          isNull(quotations.deletedAt),
          eq(quotations.status, "approved"),
          isNull(quotations.bomSupersededAt)
        ))
        .limit(1)
      if (eligible) {
        const closeNote = wonStageMoveBlockedMessage(eligible.quoteNumber)
        const note = input.note?.trim()
          ? `${input.note.trim()} — ${closeNote}`
          : closeNote
        return resolveApprovalAsObsolete(tx, ctx, req.id, note)
      }
    }

    const claimed = await tx
      .update(stageApprovalRequests)
      .set({
        status: "approved",
        approverMemberId: ctx.memberId,
        decidedAt: new Date(),
        decisionNote: input.note ?? null,
      })
      .where(
        and(
          eq(stageApprovalRequests.id, req.id),
          eq(stageApprovalRequests.status, "pending")
        )
      )
      .returning({ id: stageApprovalRequests.id })
    if (claimed.length === 0) throw new Error("Request already decided")

    let moving = opp
    if (won) {
      // Apply deferred nature, project code, and proof file atomically on approval.
      if (won.payload.projectNatureCode && !moving.projectNatureCode?.trim()) {
        const [natureSettings] = await tx
          .select({ natures: tenantSettings.projectNatures })
          .from(tenantSettings)
          .where(eq(tenantSettings.organizationId, ctx.tenantId))
          .limit(1)
        const isConfigured = (code: string | null) =>
          !!code && !!natureSettings?.natures?.some((t) => t.code === code)
        if (isConfigured(won.payload.projectNatureCode)) {
          const kept = (moving.projectNatures ?? []).filter(isConfigured)
          const natures = kept.includes(won.payload.projectNatureCode)
            ? kept
            : [won.payload.projectNatureCode, ...kept]
          await tx
            .update(funnels)
            .set({ projectNatureCode: won.payload.projectNatureCode, projectNatures: natures, updatedAt: new Date() })
            .where(eq(funnels.id, moving.id))
          moving = { ...moving, projectNatureCode: won.payload.projectNatureCode, projectNatures: natures }
        }
      }
      if (won.payload.projectCodeChoice && !moving.projectCode?.trim()) {
        try {
          const assignedCode = await assignFunnelProjectCode(tx, ctx, moving.id, won.payload.projectCodeChoice)
          moving = { ...moving, projectCode: assignedCode }
        } catch (err) {
          const closeNote = `Project Code assignment failed: ${err instanceof Error ? err.message : "check code"}. Request closed.`
          return resolveApprovalAsObsolete(tx, ctx, req.id, input.note?.trim() ? `${input.note.trim()} — ${closeNote}` : closeNote)
        }
      }
      let resolvedPayload = won.payload
      if (won.payload.pendingProof && !won.payload.attachmentId) {
        const { attachments } = await import("@/db/schema")
        const [att] = await tx
          .insert(attachments)
          .values({
            tenantId: ctx.tenantId,
            attachableType: "quotation",
            attachableId: won.quotationId,
            fileName: won.payload.pendingProof.fileName,
            contentType: won.payload.pendingProof.contentType,
            byteSize: won.payload.pendingProof.byteSize,
            storageKey: won.payload.pendingProof.storageKey,
            uploadedByMemberId: req.requesterMemberId,
          })
          .returning({ id: attachments.id })
        resolvedPayload = { ...won.payload, attachmentId: att.id, pendingProof: null }
      }
      // Loaded lazily: quotation-won imports this module.
      const { applyQuotationWon } = await import("./quotation-won")
      await applyQuotationWon(tx, ctx, won.quotationId, resolvedPayload, { source: "approval", stageOutcome: "moved" })
      // Primary, amount and products changed with the Won; move the fresh row.
      const [fresh] = await tx.select().from(funnels).where(eq(funnels.id, opp.id)).limit(1)
      moving = fresh ?? moving
    }
    try {
      await applyStageMove(
        tx,
        ctx,
        moving,
        target,
        won ? "quote_won" : "approval",
        req.id,
        req.reason,
        won?.quotationId
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Stage requirements changed"
      if (
        /project code|project nature|billing schedule|payment milestone|bom|stage|closed/i.test(msg)
      ) {
        const closeNote = `${msg} Request closed.`
        return resolveApprovalAsObsolete(tx, ctx, req.id, input.note?.trim() ? `${input.note.trim()} — ${closeNote}` : closeNote)
      }
      throw err
    }
    await writeAudit(tx, ctx, {
      action: "approval.approved",
      entityType: "stage_approval_request",
      entityId: req.id,
    })
    const deciderName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
    const note = input.note?.trim() || null
    const { outboxId } = await enqueueNotification(tx, {
      tenantId: ctx.tenantId,
      recipientMemberId: req.requesterMemberId,
      actorMemberId: ctx.memberId,
      kind: "approval.decided",
      title: `Stage move approved: ${opp.name}`,
      body: `${deciderName} approved moving "${opp.name}" to ${target.name}.`,
      href: `/funnel/${req.funnelId}`,
      entityType: "funnel",
      entityId: req.funnelId,
      sendEmail: true,
      emailSubject: `[Approved] Stage moved to ${target.name}: ${opp.name}`,
      emailCtaLabel: "View funnel",
      emailDetails: [
        { label: "Funnel", value: opp.name },
        { label: "New Stage", value: target.name },
        { label: "Decision", value: "Approved" },
        ...(note ? [{ label: "Note", value: note }] : []),
      ],
    })
    if (outboxId) outboxIds.push(outboxId)
    return {
      status: "approved",
      message: `Request approved — moved to ${target.name}`,
    } as const
  }, { deadlockRetries: 2 })
  scheduleOutboxDrain(ctx.tenantId, outboxIds)
  return outcome
}
