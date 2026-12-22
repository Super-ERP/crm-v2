import { validateLocationAddress } from "@/server/services/locations"
import "server-only"
import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { runInTenant, type Tx } from "@/db"
import { PERMISSIONS } from "@/lib/permissions"
import { requireManagerApprover, resolveApprovalRoute } from "./approval-routing"
import { getAccountFamily } from "./account-family"
import { leadConversionReviewPoolQuery } from "./lead-conversion-review-pool"
import { assertConversionSnapshot, validateConversionInput, validateConversionReview, normalizeRegistrationNumber, type LeadConversionInput, type LeadConversionReview } from "@/lib/lead-conversion-approval"
import {
  tenantSettings,
  leads,
  accounts,
  persons,
  opportunities,
  funnels,
  pipelines,
  pipelineStages,
  funnelStageHistory,
} from "@/db/schema"
import { FIRST_STAGE_CODE } from "@/lib/funnel-stages"
import {
  tenantConfiguredCurrency,
  tenantCurrencyForRecord,
} from "./tenant-currency"
import {
  createOpportunityContainer,
  recomputeOpportunityTotal,
} from "./opportunity-container"
import { writeAudit } from "@/server/audit"
import { enqueueNotification, enqueueNotificationsForMembers, lookupMemberName } from "./notifications"
import { scheduleOutboxDrain } from "./mailer"
import {
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import type { ServerContext } from "@/lib/server-context"
import { convertedLeadAccountFields, isPureResellerAccount, PURE_RESELLER_DEAL_ERROR } from "@/lib/account-kind"

export type ConversionResult = {
  accountId: string
  personId: string
  /** The created Opportunity container (null when createOpportunity was false). */
  opportunityId: string | null
}

export function resolveDefaultSalesFunnel(
  pipelines: readonly {
    id: string
    isDefault: boolean
    name?: string
    tenantId?: string
  }[],
  stages: readonly {
    id: string
    pipelineId: string
    code: string
    kind: string
    sortOrder: number
    tenantId?: string
  }[],
  tenantId?: string
): { pipelineId: string; stageId: string } {
  const funnel = pipelines.find(
    (pipeline) =>
      pipeline.isDefault && (!tenantId || !pipeline.tenantId || pipeline.tenantId === tenantId)
  )
  if (!funnel) throw new Error("No default Sales Funnel configured")
  const stage = stages
    .filter(
      (candidate) =>
        candidate.pipelineId === funnel.id &&
        (!tenantId || !candidate.tenantId || candidate.tenantId === tenantId) &&
        candidate.code === FIRST_STAGE_CODE &&
        candidate.kind === "OPEN"
    )
    .sort((a, b) => a.sortOrder - b.sortOrder)[0]
  if (!stage) throw new Error("Default Sales Funnel has no OPEN 0E stage")
  return { pipelineId: funnel.id, stageId: stage.id }
}

/**
 * Atomically convert a qualified lead into an Account + Person (+ optional
 * Opportunity seeded at stage 0e). Carries owner & source; links the lead back
 * to the created records and marks it converted.
 */
export async function convertLead(ctx: ServerContext, input: LeadConversionInput): Promise<(ConversionResult & { pending?: false }) | { pending: true; requestId: string; accountId: null; personId: null; opportunityId: null }> {
  if (!ctx.can(PERMISSIONS.LEAD_CONVERT)) throw new Error("FORBIDDEN: missing lead.convert")
  validateConversionInput(input, false)
  const outboxIds: string[] = []
  const outcome = await runInTenant(ctx.tenantId, async tx => {
    const [lead] = await tx.select().from(leads).where(and(eq(leads.id, input.leadId), isNull(leads.deletedAt))).limit(1).for("update")
    if (!lead) throw new Error("Lead not found")
    const visible = await manageableMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, lead.ownerMemberId)) throw new Error("FORBIDDEN: not permitted on this lead")
    await validateLeadAndAccount(tx, ctx, lead, input)
    const pending = await tx.execute(sql`SELECT id FROM lead_conversion_approval_requests WHERE tenant_id = ${ctx.tenantId} AND lead_id = ${lead.id} AND status = 'pending'`)
    if (pending.length) throw new Error("A conversion request is already pending for this lead")
    if (!ctx.memberId) throw new Error("A tenant membership is required")
    // Top-level conversion approvers skip the manager step; everyone else needs a reporting Sales Manager.
    const route = await resolveApprovalRoute(tx, { ...ctx, isSuperadmin: false }, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)
      .catch(() => { throw new Error("You have no reporting Sales Manager who can approve conversions. Ask an administrator to set your reporting manager before converting.") })
    const manager = route.approverMemberId
    const pool = await tx.execute<{ memberId: string }>(leadConversionReviewPoolQuery(ctx.tenantId))
    const poolIds = pool.map(p => p.memberId)
    let eligibleAdmins = poolIds.filter(id => id !== ctx.memberId && id !== manager)
    let singleReviewerFallback = false
    if (eligibleAdmins.length === 0) {
      // Small 2-person tenant fallback: allow the other pool member (even if manager) without permitting self-approval.
      eligibleAdmins = poolIds.filter(id => id !== ctx.memberId)
      if (eligibleAdmins.length > 0) singleReviewerFallback = true
    }
    if (eligibleAdmins.length === 0) throw new Error("No independent Sales Admin can review this conversion. The reviewer must be someone other than you and your Sales Manager. Ask an administrator to configure the review pool.")
    const [request] = await tx.execute<{ id: string }>(sql`
      INSERT INTO lead_conversion_approval_requests (tenant_id, lead_id, requester_member_id, approver_member_id, input_snapshot, lead_snapshot)
      VALUES (${ctx.tenantId}, ${lead.id}, ${ctx.memberId}, ${null}, ${JSON.stringify(input)}::jsonb, ${JSON.stringify(lead)}::jsonb) RETURNING id
    `)
    await writeAudit(tx, ctx, { action: "lead.conversion_requested", entityType: "lead", entityId: lead.id, after: { requestId: request.id, input, approverMemberId: null, ...(singleReviewerFallback ? { singleReviewerFallback: true } : {}) } })
    const requesterName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
    const leadLabel = [lead.name, lead.companyName].filter(Boolean).join(" — ") || lead.name
    const { outboxIds: queued } = await enqueueNotificationsForMembers(tx, eligibleAdmins, {
      tenantId: ctx.tenantId,
      actorMemberId: ctx.memberId,
      kind: "sales_admin.check_requested",
      title: `Sales Admin check: convert lead ${lead.name}`,
      body: `${requesterName} submitted lead "${leadLabel}" for Sales Admin account check.`,
      href: `/approvals?tab=incoming&kind=lead&id=${request.id}`,
      entityType: "lead_conversion_approval_request",
      entityId: request.id,
      sendEmail: true,
      emailSubject: `[Sales Admin Check] Lead conversion: ${lead.name}`,
      emailCtaLabel: "Review lead conversion",
      emailDetails: [
        { label: "Lead", value: lead.name },
        ...(lead.companyName ? [{ label: "Company", value: lead.companyName }] : []),
        { label: "Requested By", value: requesterName },
      ],
    })
    outboxIds.push(...queued)
    return { accountId: null, personId: null, opportunityId: null, pending: true as const, requestId: request.id }
  })
  scheduleOutboxDrain(ctx.tenantId, outboxIds)
  return outcome
}

async function validateLeadAndAccount(
  tx: Tx,
  ctx: ServerContext,
  lead: typeof leads.$inferSelect,
  input: LeadConversionInput,
  opts?: { skipAccountOwnerScopeCheck?: boolean }
) {
  if (lead.status === "converted") throw new Error("Lead already converted")
  if (lead.status === "disqualified") throw new Error("Disqualified leads cannot be converted")
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email?.trim() ?? "")) throw new Error("Add a valid email before converting")
  if (input.createOpportunity) {
    const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    if (!settings?.natures.some(n => n.code === input.projectNatureCode)) throw new Error("Choose a configured Project Nature")
  }
  let rootAccountId: string | null = null
  let familyAccountIds: string[] = []
  if (!input.existingAccountId && input.parentAccountId) {
    const [parent] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, input.parentAccountId), isNull(accounts.deletedAt)))
      .limit(1)
      .for("share")
    if (!parent) throw new Error("Parent account not found")
    const visible = await manageableMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, parent.id)
    const rootAccount = family?.rootAccount ?? parent
    const isResellerParent = parent.accountType === "reseller" || rootAccount.accountType === "reseller"
    if (
      !opts?.skipAccountOwnerScopeCheck &&
      !isResellerParent &&
      !canManageAllRecords(ctx) &&
      !ownsOrManages(visible, parent.ownerMemberId) &&
      !ownsOrManages(visible, rootAccount.ownerMemberId)
    ) {
      throw new Error("FORBIDDEN: not permitted on this parent account")
    }
    if (!rootAccount.ownerMemberId) {
      throw new Error("Assign an owner to the parent account before creating a subaccount.")
    }
    if (
      input.createOpportunity &&
      !input.existingOpportunityId &&
      input.newAccount?.accountType &&
      isPureResellerAccount(convertedLeadAccountFields(input.newAccount.accountType))
    ) {
      throw new Error(PURE_RESELLER_DEAL_ERROR)
    }
    rootAccountId = rootAccount.id
    familyAccountIds = family?.allAccountIds ?? [parent.id]
    await validateLocationAddress(tx, ctx.tenantId, input.newAccount?.address)
    const registration =
      normalizeRegistrationNumber(input.newAccount?.registrationNumber) ||
      normalizeRegistrationNumber(parent.registrationNumber)
    if (registration) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenantId + ':account-identities'}, 0))`)
      const excludeClause = familyAccountIds.length
        ? sql`id NOT IN (${sql.join(familyAccountIds.map((id) => sql`${id}`), sql`, `)})`
        : sql`true`
      const duplicate = await tx.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE tenant_id = ${ctx.tenantId} AND deleted_at IS NULL AND regexp_replace(upper(coalesce(registration_number, '')), '[^A-Z0-9]', '', 'g') = ${registration} AND ${excludeClause} LIMIT 1`)
      if (duplicate.length) throw new Error("An account with this SSM registration number already exists outside this account family.")
    }
  } else if (!input.existingAccountId) {
    if (
      input.createOpportunity &&
      !input.existingOpportunityId &&
      input.newAccount?.accountType &&
      isPureResellerAccount(convertedLeadAccountFields(input.newAccount.accountType))
    ) {
      throw new Error(PURE_RESELLER_DEAL_ERROR)
    }
    await validateLocationAddress(tx, ctx.tenantId, input.newAccount?.address)
    const registration = normalizeRegistrationNumber(input.newAccount?.registrationNumber)
    if (registration) {
      // A tenant lock serializes registration checks with other account writes.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenantId + ':account-identities'}, 0))`)
      const duplicate = await tx.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE tenant_id = ${ctx.tenantId} AND deleted_at IS NULL AND regexp_replace(upper(coalesce(registration_number, '')), '[^A-Z0-9]', '', 'g') = ${registration} LIMIT 1`)
      if (duplicate.length) throw new Error("An account with this SSM registration number already exists. Select the existing account.")
    }
  }
  if (input.existingAccountId) {
    const [account] = await tx.select().from(accounts).where(and(eq(accounts.id, input.existingAccountId), isNull(accounts.deletedAt))).limit(1).for("share")
    if (!account) throw new Error("Account not found")
    const visible = await manageableMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, account.id)
    const rootAccount = family?.rootAccount ?? account
    const isResellerAccount = account.accountType === "reseller" || rootAccount.accountType === "reseller"
    if (
      !opts?.skipAccountOwnerScopeCheck &&
      !isResellerAccount &&
      !canManageAllRecords(ctx) &&
      !ownsOrManages(visible, account.ownerMemberId) &&
      !ownsOrManages(visible, rootAccount.ownerMemberId)
    ) throw new Error("FORBIDDEN: not permitted on this account")
    if (!normalizeRegistrationNumber(account.registrationNumber)) throw new Error("Add the existing account SSM registration number before conversion")
    if (!account.code?.trim()) throw new Error("This account has no Account Code. Ask Sales Admin to assign it, then convert the lead.")
    if (!account.ownerMemberId) throw new Error("This account has no account owner. Ask Sales Admin to assign one, then convert the lead.")
    if (input.createOpportunity && !input.existingOpportunityId && isPureResellerAccount(account)) {
      throw new Error(PURE_RESELLER_DEAL_ERROR)
    }
    rootAccountId = rootAccount.id
    familyAccountIds = family?.allAccountIds ?? [account.id]
  }
  if (input.createOpportunity && input.existingOpportunityId) {
    const [existingOpp] = await tx
      .select({
        id: opportunities.id,
        accountId: opportunities.accountId,
        ownerMemberId: opportunities.ownerMemberId,
      })
      .from(opportunities)
      .where(and(eq(opportunities.id, input.existingOpportunityId), isNull(opportunities.deletedAt)))
      .limit(1)
    if (!existingOpp) throw new Error("Selected opportunity not found")
    if (rootAccountId && existingOpp.accountId !== rootAccountId && !familyAccountIds.includes(existingOpp.accountId)) {
      throw new Error("Selected opportunity does not belong to the parent account")
    }
    const visible = await manageableMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, existingOpp.ownerMemberId)) {
      throw new Error("FORBIDDEN: not permitted on this opportunity")
    }
  }
}

class ReadinessPassed extends Error {}

/** Runs the decision's validation without writing, so the review pane can explain a blocker before anyone clicks. */
export async function checkLeadConversionReadiness(ctx: ServerContext, requestId: string): Promise<{ ready: true } | { ready: false; problem: string }> {
  try {
    await decideLeadConversion(ctx, requestId, "approved", undefined, undefined, { dryRun: true })
    return { ready: true }
  } catch (error) {
    if (error instanceof ReadinessPassed) return { ready: true }
    return { ready: false, problem: error instanceof Error ? error.message.replace(/^FORBIDDEN: /, "") : "This request cannot be decided right now." }
  }
}

export async function decideLeadConversion(ctx: ServerContext, requestId: string, decision: "confirmed" | "approved" | "rejected" | "cancelled", reason?: string, review?: LeadConversionReview, options: { dryRun?: boolean } = {}) {
  if (!["confirmed", "approved", "rejected", "cancelled"].includes(decision)) throw new Error("Invalid decision")

  if (decision === "rejected" && !reason?.trim()) throw new Error("A rejection reason is required")
  const outboxIds: string[] = []
  const outcome = await runInTenant(ctx.tenantId, async tx => {
    const [request] = await tx.execute<{ id: string; lead_id: string; requester_member_id: string; status: string; account_confirmed_by: string | null; reviewed_account_code: string | null; input_snapshot: LeadConversionInput; lead_snapshot: unknown }>(sql`SELECT * FROM lead_conversion_approval_requests WHERE tenant_id = ${ctx.tenantId} AND id = ${requestId} FOR UPDATE`)
    if (!request || request.status !== "pending") throw new Error("Pending request not found")
    if (decision === "cancelled") {
      if (ctx.memberId !== request.requester_member_id && !canManageAllRecords(ctx) && !ctx.isSuperadmin) {
        throw new Error("Only the requester or an administrator can cancel this request")
      }
      if (!reason?.trim() && ctx.memberId !== request.requester_member_id) {
        reason = "Cancelled by administrator"
      }
    } else if (request.account_confirmed_by) {
      if (decision === "confirmed") throw new Error("Account review already completed")
      if (ctx.memberId && (ctx.memberId === request.account_confirmed_by || ctx.memberId === request.requester_member_id)) {
        throw new Error("Only the independent reporting Sales Manager may decide this request")
      }
      if (
        !ctx.isSuperadmin && (
          !ctx.memberId ||
          !ctx.can(PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE) ||
          ctx.memberId !== await requireManagerApprover(tx, request.requester_member_id, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)
        )
      )
        throw new Error("Only the independent reporting Sales Manager may decide this request")
    } else {
      if (!ctx.memberId || !ctx.can(PERMISSIONS.LEAD_CONVERT_APPROVE)) throw new Error("Sales Admin review permission required")
      if (ctx.memberId === request.requester_member_id) throw new Error("Cannot decide your own request")
      if (!ctx.can(PERMISSIONS.ACCOUNT_CODE_MANAGE)) throw new Error("FORBIDDEN: missing account.code.manage")
      const pool = await tx.execute<{ memberId: string }>(leadConversionReviewPoolQuery(ctx.tenantId))
      if (!ctx.isSuperadmin && !pool.some(p => p.memberId === ctx.memberId)) throw new Error("FORBIDDEN: only the active Sales Admin review pool can decide")
    }
    if (decision !== "cancelled") {
      if (ctx.memberId === request.requester_member_id) throw new Error("Cannot decide your own request")
      const [source] = await tx.select().from(leads).where(and(eq(leads.id, request.lead_id), isNull(leads.deletedAt))).limit(1).for("update")
      if (!source) throw new Error("Lead not found")
      const visible = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(visible, source.ownerMemberId)) throw new Error("FORBIDDEN: not permitted on this lead")
    }
    // A dry run checks the step the request is actually at; Sales Admin has not entered account details yet.
    if (options.dryRun && !request.account_confirmed_by) decision = "confirmed"
    let result: ConversionResult | null = null
    if (decision === "approved" || decision === "confirmed") {
      const [lead] = await tx.select().from(leads).where(and(eq(leads.id, request.lead_id), isNull(leads.deletedAt))).limit(1).for("update")
      if (!lead) throw new Error("Lead not found")
      assertConversionSnapshot(request.lead_snapshot, lead)
      if (decision === "approved" && !request.account_confirmed_by) throw new Error("Sales Admin must confirm the account first")
      const precheckingAccount = options.dryRun && decision === "confirmed"
      let reviewedInput = precheckingAccount ? request.input_snapshot
        : validateConversionReview(request.input_snapshot, decision === "confirmed" ? review : { accountCode: request.reviewed_account_code ?? undefined })
      if (!precheckingAccount && !reviewedInput.existingAccountId && reviewedInput.parentAccountId && !normalizeRegistrationNumber(reviewedInput.newAccount?.registrationNumber)) {
        const [parentAccount] = await tx
          .select({ registrationNumber: accounts.registrationNumber })
          .from(accounts)
          .where(and(eq(accounts.id, reviewedInput.parentAccountId), isNull(accounts.deletedAt)))
          .limit(1)
        if (parentAccount?.registrationNumber?.trim()) {
          reviewedInput = {
            ...reviewedInput,
            newAccount: {
              ...reviewedInput.newAccount,
              registrationNumber: parentAccount.registrationNumber.trim(),
            },
          }
        } else {
          throw new Error("Enter an SSM registration number for this subaccount (the parent account has none on file).")
        }
      }
      if (decision === "approved" && !reviewedInput.existingAccountId && !normalizeRegistrationNumber(reviewedInput.newAccount?.registrationNumber))
        throw new Error("The confirmed Account has no SSM registration number. Reject the request so Sales Admin can review the Account again.")
      validateConversionInput(reviewedInput, !precheckingAccount)
      // Re-evaluate the requester's current membership, permission and owner scope.
      const permissions = await tx.execute<{ key: string; userId: string }>(sql`
        SELECT DISTINCT perm.key, m.user_id AS "userId" FROM membership_profiles profile
        JOIN member m ON m.id = profile.member_id AND m.organization_id = ${ctx.tenantId}
        JOIN role_permissions rp ON rp.role_id IN (
          SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = profile.member_id
          UNION ALL SELECT profile.role_id WHERE NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = profile.member_id)
        ) JOIN permissions perm ON perm.id = rp.permission_id
        WHERE profile.member_id = ${request.requester_member_id} AND profile.status = 'active'
      `)
      const keys = new Set(permissions.map(p => p.key))
      const requesterCtx: ServerContext = { ...ctx, memberId: request.requester_member_id, userId: permissions[0]?.userId ?? "", isSuperadmin: false, permissions: keys, can: key => keys.has(key) }
      if (!requesterCtx.can(PERMISSIONS.LEAD_CONVERT)) throw new Error("Requester no longer has permission to convert leads")
      const requesterVisible = await manageableMemberIds(tx, requesterCtx)
      if (!canManageAllRecords(requesterCtx) && !ownsOrManages(requesterVisible, lead.ownerMemberId)) throw new Error("Requester no longer has access to this lead")
      const reassignedAccountDuringReview =
        (reviewedInput.parentAccountId ?? null) !== (request.input_snapshot.parentAccountId ?? null) ||
        (reviewedInput.existingAccountId ?? null) !== (request.input_snapshot.existingAccountId ?? null)
      await validateLeadAndAccount(tx, requesterCtx, lead, reviewedInput, {
        skipAccountOwnerScopeCheck: reassignedAccountDuringReview,
      })
      await validateLeadAndAccount(tx, ctx, lead, reviewedInput)
      const code = reviewedInput.existingAccountId ? null : reviewedInput.newAccount?.code ?? null
      if (code) {
        const [duplicate] = await tx.execute(sql`SELECT id FROM accounts WHERE tenant_id=${ctx.tenantId} AND deleted_at IS NULL AND upper(btrim(code))=${code} LIMIT 1`)
        if (duplicate) throw new Error(decision === "confirmed" ? "Account Code already used by another account. Choose a different code." : `Account Code ${code} was taken by another account during review. Reject the request so Sales Admin can assign a new code.`)
      }
      if (decision === "confirmed") {
        // A requester who approves conversions and has no superior is their own final approver,
        // so the independent Sales Admin confirmation completes the conversion.
        const route = await resolveApprovalRoute(tx, requesterCtx, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)
        const manager = route.approverMemberId
        const pool = await tx.execute<{ memberId: string }>(leadConversionReviewPoolQuery(ctx.tenantId))
        const hasIndependentAdmin = pool.some(p => p.memberId !== request.requester_member_id && p.memberId !== manager)
        if (manager === ctx.memberId && hasIndependentAdmin) {
          throw new Error("A different Sales Admin must confirm this request because you are its final approver")
        }
        const singleReviewerFallback = manager === ctx.memberId && !hasIndependentAdmin
        if (options.dryRun) throw new ReadinessPassed()
        await tx.execute(sql`UPDATE lead_conversion_approval_requests SET input_snapshot=${JSON.stringify(reviewedInput)}::jsonb, account_confirmed_by=${ctx.memberId}, account_confirmed_at=now(), reviewed_account_code=${code}, approver_member_id=${manager} WHERE tenant_id=${ctx.tenantId} AND id=${requestId}`)
        await writeAudit(tx, ctx, { action: "lead.conversion_account_confirmed", entityType: "lead", entityId: lead.id, after: { requestId, manager, code, managerStepSkipped: route.direct || singleReviewerFallback, ...(singleReviewerFallback ? { singleReviewerFallback: true } : {}) } })
        if (!route.direct && !singleReviewerFallback) {
          if (manager) {
            const reviewerName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
            const requesterName = await lookupMemberName(tx, ctx.tenantId, request.requester_member_id)
            const { outboxId } = await enqueueNotification(tx, {
              tenantId: ctx.tenantId,
              recipientMemberId: manager,
              actorMemberId: ctx.memberId,
              kind: "approval.requested",
              title: `Lead conversion approval requested: ${lead.name}`,
              body: `${reviewerName} confirmed account details for ${requesterName}'s lead conversion "${lead.name}". Your manager approval is required.`,
              href: `/approvals?tab=incoming&kind=lead&id=${requestId}`,
              entityType: "lead_conversion_approval_request",
              entityId: requestId,
              sendEmail: true,
              emailSubject: `[Approval Needed] Lead conversion: ${lead.name}`,
              emailCtaLabel: "Review lead conversion",
              emailDetails: [
                { label: "Lead", value: lead.name },
                { label: "Requested By", value: requesterName },
                { label: "Sales Admin Check", value: reviewerName },
                ...(code ? [{ label: "Account Code", value: code }] : []),
              ],
            })
            if (outboxId) outboxIds.push(outboxId)
          }
          return { leadId: lead.id, result: null }
        }
        decision = "approved"
      }
      if (options.dryRun) throw new ReadinessPassed()
      result = await executeConversion(tx, ctx, reviewedInput, request.requester_member_id)
    }
    await tx.execute(sql`UPDATE lead_conversion_approval_requests SET status = ${decision}, decision_note = ${reason?.trim() || null}, decided_at = now(), decided_by_member_id = ${ctx.memberId ?? null} WHERE tenant_id = ${ctx.tenantId} AND id = ${requestId}`)
    await writeAudit(tx, ctx, { action: `lead.conversion_${decision}`, entityType: "lead", entityId: request.lead_id, after: { requestId, reason: reason?.trim(), review: decision === "approved" ? review : undefined, result } })
    if (!options.dryRun && (decision === "approved" || decision === "rejected")) {
      const leadName = (request.lead_snapshot as { name?: string } | null)?.name ?? "Lead"
      const deciderName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
      const trimmedNote = reason?.trim() || null
      const approved = decision === "approved"
      const { outboxId } = await enqueueNotification(tx, {
        tenantId: ctx.tenantId,
        recipientMemberId: request.requester_member_id,
        actorMemberId: ctx.memberId,
        kind: "approval.decided",
        title: `Lead conversion ${decision}: ${leadName}`,
        body: `${deciderName} ${decision} your conversion request for "${leadName}".`,
        href: approved ? `/leads/${request.lead_id}` : `/approvals?tab=mine&kind=lead&id=${requestId}`,
        entityType: "lead_conversion_approval_request",
        entityId: requestId,
        sendEmail: true,
        emailSubject: `[${approved ? "Approved" : "Rejected"}] Lead conversion: ${leadName}`,
        emailCtaLabel: approved ? "View lead" : "View request",
        emailDetails: [
          { label: "Lead", value: leadName },
          { label: "Decision", value: approved ? "Approved" : "Rejected" },
          ...(trimmedNote ? [{ label: "Note", value: trimmedNote }] : []),
        ],
      })
      if (outboxId) outboxIds.push(outboxId)
    }
    return { leadId: request.lead_id, result }
  })
  if (!options.dryRun) scheduleOutboxDrain(ctx.tenantId, outboxIds)
  return outcome
}

/** Private: every caller must pass through submission routing or a locked approval decision. */
async function executeConversion(tx: Tx, ctx: ServerContext, input: LeadConversionInput, initiatingMemberId = ctx.memberId): Promise<ConversionResult> {
    // Lock the lead row so two concurrent converts can't both proceed (TOCTOU).
    const [lead] = await tx
      .select()
      .from(leads)
      .where(and(eq(leads.id, input.leadId), isNull(leads.deletedAt)))
      .limit(1)
      .for("update")
    if (!lead) throw new Error("Lead not found")
    if (lead.status === "converted") throw new Error("Lead already converted")

    // A contact must carry an email. New leads always have one (enforced on
    // create/update), but guard here too so legacy/imported leads can't convert
    // into an email-less contact.
    if (!lead.email?.trim())
      throw new Error("This lead has no email. Add a valid email before converting.")

    // Account: attach to an existing one, or create from the company name. When
    // attaching to a caller-supplied account, validate it exists in this tenant
    // and the caller owns/manages it (mirrors createPerson) — closes the
    // cross-tenant FK / record-scope bypass.
    let accountId = input.existingAccountId ?? null
    let rootAccountId = input.existingAccountId ?? null
    let accountOwnerMemberId: string | null = null
    let isResellerFamily = false
    const convertingOwnerMemberId = lead.ownerMemberId ?? initiatingMemberId ?? null
    if (accountId) {
      const visible = await manageableMemberIds(tx, ctx)
      const [dest] = await tx
        .select({ ownerMemberId: accounts.ownerMemberId, accountType: accounts.accountType })
        .from(accounts)
        .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
        .limit(1)
        .for("share")
      if (!dest) throw new Error("Account not found")
      const family = await getAccountFamily(tx, ctx.tenantId, accountId)
      const rootAccount = family?.rootAccount
      rootAccountId = rootAccount?.id ?? accountId
      accountOwnerMemberId = dest.ownerMemberId
      isResellerFamily = dest.accountType === "reseller" || rootAccount?.accountType === "reseller"
      if (
        !isResellerFamily &&
        !canManageAllRecords(ctx) &&
        !ownsOrManages(visible, dest.ownerMemberId) &&
        !(rootAccount && ownsOrManages(visible, rootAccount.ownerMemberId))
      ) {
        throw new Error("FORBIDDEN: not permitted on this account")
      }
    }
    if (!accountId) {
      const parentAccountId = input.parentAccountId || null
      let parentRow: { id: string; ownerMemberId: string | null; accountType: string | null; registrationNumber: string | null; currency: string } | null = null
      let rootOwnerMemberId: string | null = null
      if (parentAccountId) {
        const [parent] = await tx
          .select({
            id: accounts.id,
            ownerMemberId: accounts.ownerMemberId,
            accountType: accounts.accountType,
            registrationNumber: accounts.registrationNumber,
            currency: accounts.currency,
          })
          .from(accounts)
          .where(and(eq(accounts.id, parentAccountId), isNull(accounts.deletedAt)))
          .limit(1)
          .for("share")
        if (!parent) throw new Error("Parent account not found")
        parentRow = parent
        const parentFamily = await getAccountFamily(tx, ctx.tenantId, parentAccountId)
        rootAccountId = parentFamily?.rootAccount.id ?? parent.id
        rootOwnerMemberId = parentFamily?.rootAccount.ownerMemberId ?? parent.ownerMemberId
        isResellerFamily = parent.accountType === "reseller" || parentFamily?.rootAccount.accountType === "reseller"
      }

      // Company code is compulsory on the new-account path (used in project
      // codes). Validate its format and tenant-uniqueness here too — the dialog
      // pre-checks, but the server is authoritative.
      const code = (input.newAccount?.code ?? "").trim().toUpperCase()
      if (!/^[A-Z0-9]{2,6}$/.test(code))
        throw new Error(
          "A company code (2–6 letters/digits) is required for the new account"
        )
      const [dup] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.tenantId, ctx.tenantId),
            eq(sql`upper(btrim(${accounts.code}))`, code),
            isNull(accounts.deletedAt)
          )
        )
        .limit(1)
      if (dup) throw new Error("Company code already used by another account")

      // Keep only the populated address fields (drop empties) so we never store
      // an object of all-nulls in the jsonb column.
      const rawAddress = input.newAccount?.address ?? null
      const addressEntries = rawAddress
        ? Object.entries(rawAddress).filter(([, v]) => v != null && v !== "")
        : []
      const billingAddress = addressEntries.length
        ? Object.fromEntries(addressEntries)
        : null

      const inheritedRegistration =
        input.newAccount?.registrationNumber?.trim() ||
        parentRow?.registrationNumber?.trim() ||
        null
      const newOwnerMemberId = isResellerFamily
        ? convertingOwnerMemberId
        : parentRow
          ? (parentRow.ownerMemberId ?? rootOwnerMemberId ?? convertingOwnerMemberId)
          : convertingOwnerMemberId

      const [acc] = await tx
        .insert(accounts)
        .values({
          tenantId: ctx.tenantId,
          name: lead.companyName || lead.name,
          code,
          parentAccountId,
          ownerMemberId: newOwnerMemberId,
          currency: await tenantConfiguredCurrency(tx, ctx.tenantId, parentRow?.currency),
          ...convertedLeadAccountFields(input.newAccount?.accountType),
          phone: input.newAccount?.phone?.trim() || null,
          billingAddress,
          registrationNumber: inheritedRegistration,
        })
        .returning()
      accountId = acc.id
      if (!rootAccountId) rootAccountId = acc.id
      accountOwnerMemberId = acc.ownerMemberId
    }
    if (!accountOwnerMemberId) throw new Error("This account has no account owner. Ask Sales Admin to assign one, then convert the lead.")
    const recordOwnerMemberId = isResellerFamily
      ? (convertingOwnerMemberId ?? accountOwnerMemberId)
      : accountOwnerMemberId

    // Person under that account.
    const parts = (lead.name || "").trim().split(/\s+/)
    const firstName = parts[0] || lead.name || "Contact"
    const lastName = parts.slice(1).join(" ") || null
    await tx
      .update(persons)
      .set({ isPrimary: false, updatedAt: new Date() })
      .where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.accountId, accountId), eq(persons.isPrimary, true), isNull(persons.deletedAt)))
    const [person] = await tx
      .insert(persons)
      .values({
        tenantId: ctx.tenantId,
        accountId,
        ownerMemberId: recordOwnerMemberId,
        firstName,
        lastName,
        email: lead.email,
        phone: lead.phone,
        isPrimary: true,
      })
      .returning()

    // Optional Opportunity container (+ first funnel) anchored on Root Parent Account at the first stage.
    let containerId: string | null = null
    if (input.createOpportunity) {
      let targetOppAccountId = rootAccountId ?? accountId
      if (!input.existingOpportunityId && rootAccountId && rootAccountId !== accountId) {
        const [rootMeta] = await tx
          .select({ accountType: accounts.accountType, isCustomer: accounts.isCustomer })
          .from(accounts)
          .where(eq(accounts.id, rootAccountId))
          .limit(1)
        if (rootMeta && isPureResellerAccount(rootMeta)) {
          targetOppAccountId = accountId
        }
      }
      const [defaultFunnel] = await tx
        .select({
          id: pipelines.id,
          name: pipelines.name,
          isDefault: pipelines.isDefault,
          tenantId: pipelines.tenantId,
        })
        .from(pipelines)
        .where(and(eq(pipelines.tenantId, ctx.tenantId), eq(pipelines.isDefault, true)))
        .limit(1)
      const stages = defaultFunnel
        ? await tx
            .select()
            .from(pipelineStages)
            .where(
              and(
                eq(pipelineStages.pipelineId, defaultFunnel.id),
                eq(pipelineStages.code, FIRST_STAGE_CODE),
                eq(pipelineStages.kind, "OPEN")
              )
            )
            .orderBy(asc(pipelineStages.sortOrder))
        : []
      const resolved = resolveDefaultSalesFunnel(
        defaultFunnel ? [defaultFunnel] : [],
        stages,
        ctx.tenantId
      )
      const stage = stages.find((candidate) => candidate.id === resolved.stageId)!
      const dealName =
        input.opportunityName || `${lead.companyName || lead.name} opportunity`
      const funnelName = input.funnelName || dealName
      const [rootAcc] = await tx
        .select({ currency: accounts.currency, ownerMemberId: accounts.ownerMemberId })
        .from(accounts)
        .where(eq(accounts.id, targetOppAccountId))
        .limit(1)
      const currency = await tenantCurrencyForRecord(
        tx,
        ctx.tenantId,
        undefined,
        rootAcc?.currency
      )
      const ownerMemberId = isResellerFamily
        ? (convertingOwnerMemberId ?? rootAcc?.ownerMemberId ?? accountOwnerMemberId)
        : (rootAcc?.ownerMemberId ?? accountOwnerMemberId)
      if (input.existingOpportunityId) {
        const [existingOpp] = await tx
          .select({
            id: opportunities.id,
            accountId: opportunities.accountId,
            ownerMemberId: opportunities.ownerMemberId,
            currency: opportunities.currency,
          })
          .from(opportunities)
          .where(and(eq(opportunities.id, input.existingOpportunityId), isNull(opportunities.deletedAt)))
          .limit(1)
        if (!existingOpp) throw new Error("Selected opportunity not found")
        if (existingOpp.accountId !== targetOppAccountId) {
          throw new Error("Selected opportunity does not belong to the parent account")
        }
        containerId = existingOpp.id
        const [opp] = await tx
          .insert(funnels)
          .values({
            tenantId: ctx.tenantId,
            opportunityId: existingOpp.id,
            name: funnelName,
            accountId: targetOppAccountId,
            primaryPersonId: person.id,
            pipelineId: resolved.pipelineId,
            currentStageId: stage.id,
            ownerMemberId: existingOpp.ownerMemberId ?? ownerMemberId,
            currency: existingOpp.currency || currency,
            expectedCloseDate: input.expectedCloseDate ?? null,
            projectNatureCode: input.projectNatureCode!,
            projectNatures: [input.projectNatureCode!],
          })
          .returning()
        await tx.insert(funnelStageHistory).values({
          tenantId: ctx.tenantId,
          funnelId: opp.id,
          toStageId: stage.id,
          changedByMemberId: ctx.memberId,
          probabilityAtChange: stage.probability,
          source: "manual",
        })
        await recomputeOpportunityTotal(tx, ctx.tenantId, existingOpp.id)
      } else {
        // Lead → Opportunity CONTAINER on Parent/Root Account, with a first funnel under it.
        const container = await createOpportunityContainer(tx, ctx, {
          accountId: targetOppAccountId,
          ownerMemberId,
          name: dealName,
          year: input.expectedCloseDate
            ? Number(input.expectedCloseDate.slice(0, 4))
            : null,
          currency,
          primaryPersonId: person.id,
          projectNatureCode: input.projectNatureCode!,
          projectNatures: [input.projectNatureCode!],
        })
        containerId = container.id
        const [opp] = await tx
          .insert(funnels)
          .values({
            tenantId: ctx.tenantId,
            opportunityId: container.id,
            name: funnelName,
            accountId: targetOppAccountId,
            primaryPersonId: person.id,
            pipelineId: resolved.pipelineId,
            currentStageId: stage.id,
            ownerMemberId,
            currency,
            expectedCloseDate: input.expectedCloseDate ?? null,
            projectNatureCode: input.projectNatureCode!,
            projectNatures: [input.projectNatureCode!],
          })
          .returning()
        await tx.insert(funnelStageHistory).values({
          tenantId: ctx.tenantId,
          funnelId: opp.id,
          toStageId: stage.id,
          changedByMemberId: ctx.memberId,
          probabilityAtChange: stage.probability,
          source: "manual",
        })
        await recomputeOpportunityTotal(tx, ctx.tenantId, container.id)
      }
    }

    await tx
      .update(leads)
      .set({
        status: "converted",
        convertedAccountId: accountId,
        convertedPersonId: person.id,
        convertedOpportunityId: containerId,
        convertedAt: new Date(),
      })
      .where(eq(leads.id, input.leadId))

    await writeAudit(tx, ctx, {
      action: "lead.converted",
      entityType: "lead",
      entityId: input.leadId,
      after: { accountId, personId: person.id, opportunityId: containerId },
    })

    return { accountId, personId: person.id, opportunityId: containerId }
}
