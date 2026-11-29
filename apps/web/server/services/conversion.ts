import { validateLocationAddress } from "@/server/services/locations"
import "server-only"
import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { runInTenant, type Tx } from "@/db"
import { PERMISSIONS } from "@/lib/permissions"
import { requireManagerApprover, resolveApprovalRoute } from "./approval-routing"
import { leadConversionReviewPoolQuery } from "./lead-conversion-review-pool"
import { assertConversionSnapshot, validateConversionInput, validateConversionReview, normalizeRegistrationNumber, type LeadConversionInput, type LeadConversionReview } from "@/lib/lead-conversion-approval"
import {
  tenantSettings,
  leads,
  accounts,
  persons,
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
import {
  visibleMemberIds,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import type { ServerContext } from "@/lib/server-context"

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
  return runInTenant(ctx.tenantId, async tx => {
    const [lead] = await tx.select().from(leads).where(and(eq(leads.id, input.leadId), isNull(leads.deletedAt))).limit(1).for("update")
    if (!lead) throw new Error("Lead not found")
    const visible = await visibleMemberIds(tx, ctx)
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
    if (!pool.some(p => p.memberId !== ctx.memberId && p.memberId !== manager)) throw new Error("No independent Sales Admin can review this conversion. The reviewer must be someone other than you and your Sales Manager. Ask an administrator to configure the review pool.")
    const [request] = await tx.execute<{ id: string }>(sql`
      INSERT INTO lead_conversion_approval_requests (tenant_id, lead_id, requester_member_id, approver_member_id, input_snapshot, lead_snapshot)
      VALUES (${ctx.tenantId}, ${lead.id}, ${ctx.memberId}, ${null}, ${JSON.stringify(input)}::jsonb, ${JSON.stringify(lead)}::jsonb) RETURNING id
    `)
    await writeAudit(tx, ctx, { action: "lead.conversion_requested", entityType: "lead", entityId: lead.id, after: { requestId: request.id, input, approverMemberId: null } })
    return { accountId: null, personId: null, opportunityId: null, pending: true as const, requestId: request.id }
  })
}

async function validateLeadAndAccount(tx: Tx, ctx: ServerContext, lead: typeof leads.$inferSelect, input: LeadConversionInput) {
  if (lead.status === "converted") throw new Error("Lead already converted")
  if (lead.status === "disqualified") throw new Error("Disqualified leads cannot be converted")
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email?.trim() ?? "")) throw new Error("Add a valid email before converting")
  if (input.createOpportunity) {
    const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    if (!settings?.natures.some(n => n.code === input.projectNatureCode)) throw new Error("Choose a configured Project Nature")
  }
  if (!input.existingAccountId) {
    await validateLocationAddress(tx, ctx.tenantId, input.newAccount?.address)
    const registration = normalizeRegistrationNumber(input.newAccount?.registrationNumber)
    if (!registration) return
    // A tenant lock serializes registration checks with other account writes.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenantId + ':account-identities'}, 0))`)
    const duplicate = await tx.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE tenant_id = ${ctx.tenantId} AND deleted_at IS NULL AND regexp_replace(upper(coalesce(registration_number, '')), '[^A-Z0-9]', '', 'g') = ${registration} LIMIT 1`)
    if (duplicate.length) throw new Error("An account with this SSM registration number already exists. Select the existing account.")
  }
  if (input.existingAccountId) {
    const [account] = await tx.select().from(accounts).where(and(eq(accounts.id, input.existingAccountId), isNull(accounts.deletedAt))).limit(1).for("share")
    if (!account) throw new Error("Account not found")
    const visible = await visibleMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, account.ownerMemberId)) throw new Error("FORBIDDEN: not permitted on this account")
    if (!normalizeRegistrationNumber(account.registrationNumber)) throw new Error("Add the existing account SSM registration number before conversion")
    if (!account.code?.trim()) throw new Error("Assign the existing account code before conversion")
    if (!account.ownerMemberId) throw new Error("Assign an account owner before converting this lead.")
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
  return runInTenant(ctx.tenantId, async tx => {
    const [request] = await tx.execute<{ id: string; lead_id: string; requester_member_id: string; status: string; account_confirmed_by: string | null; reviewed_account_code: string | null; input_snapshot: LeadConversionInput; lead_snapshot: unknown }>(sql`SELECT * FROM lead_conversion_approval_requests WHERE tenant_id = ${ctx.tenantId} AND id = ${requestId} FOR UPDATE`)
    if (!request || request.status !== "pending") throw new Error("Pending request not found")
    if (decision === "cancelled") {
      if (ctx.memberId !== request.requester_member_id) throw new Error("Only the requester can cancel this request")
    } else if (request.account_confirmed_by) {
      if (decision === "confirmed") throw new Error("Account review already completed")
      if (!ctx.memberId || ctx.memberId === request.account_confirmed_by || ctx.memberId === request.requester_member_id ||
          !ctx.can(PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE) ||
          ctx.memberId !== await requireManagerApprover(tx, request.requester_member_id, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE))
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
      const visible = await visibleMemberIds(tx, ctx)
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
      const reviewedInput = precheckingAccount ? request.input_snapshot
        : validateConversionReview(request.input_snapshot, decision === "confirmed" ? review : { accountCode: request.reviewed_account_code ?? undefined })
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
      const requesterVisible = await visibleMemberIds(tx, requesterCtx)
      if (!canManageAllRecords(requesterCtx) && !ownsOrManages(requesterVisible, lead.ownerMemberId)) throw new Error("Requester no longer has access to this lead")
      await validateLeadAndAccount(tx, requesterCtx, lead, reviewedInput)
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
        if (manager === ctx.memberId) throw new Error("A different Sales Admin must confirm this request because you are its final approver")
        if (options.dryRun) throw new ReadinessPassed()
        await tx.execute(sql`UPDATE lead_conversion_approval_requests SET input_snapshot=${JSON.stringify(reviewedInput)}::jsonb, account_confirmed_by=${ctx.memberId}, account_confirmed_at=now(), reviewed_account_code=${code}, approver_member_id=${manager} WHERE tenant_id=${ctx.tenantId} AND id=${requestId}`)
        await writeAudit(tx, ctx, { action: "lead.conversion_account_confirmed", entityType: "lead", entityId: lead.id, after: { requestId, manager, code, managerStepSkipped: route.direct } })
        if (!route.direct) return { leadId: lead.id, result: null }
        decision = "approved"
      }
      if (options.dryRun) throw new ReadinessPassed()
      result = await executeConversion(tx, ctx, reviewedInput, request.requester_member_id)
    }
    await tx.execute(sql`UPDATE lead_conversion_approval_requests SET status = ${decision}, decision_note = ${reason?.trim() || null}, decided_at = now(), decided_by_member_id = ${ctx.memberId} WHERE tenant_id = ${ctx.tenantId} AND id = ${requestId}`)
    await writeAudit(tx, ctx, { action: `lead.conversion_${decision}`, entityType: "lead", entityId: request.lead_id, after: { requestId, reason: reason?.trim(), review: decision === "approved" ? review : undefined, result } })
    return { leadId: request.lead_id, result }
  })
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
    let accountOwnerMemberId: string | null = null
    if (accountId) {
      const visible = await visibleMemberIds(tx, ctx)
      const [dest] = await tx
        .select({ ownerMemberId: accounts.ownerMemberId })
        .from(accounts)
        .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
        .limit(1)
        .for("share")
      if (!dest) throw new Error("Account not found")
      accountOwnerMemberId = dest.ownerMemberId
      if (
        !canManageAllRecords(ctx) &&
        !ownsOrManages(visible, dest.ownerMemberId)
      ) {
        throw new Error("FORBIDDEN: not permitted on this account")
      }
    }
    if (!accountId) {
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

      const [acc] = await tx
        .insert(accounts)
        .values({
          tenantId: ctx.tenantId,
          name: lead.companyName || lead.name,
          code,
          ownerMemberId: lead.ownerMemberId ?? initiatingMemberId,
          currency: await tenantConfiguredCurrency(tx, ctx.tenantId, undefined),
          accountType:
            input.newAccount?.accountType === "reseller" ? "reseller" : "client",
          phone: input.newAccount?.phone?.trim() || null,
          billingAddress,
          registrationNumber: input.newAccount?.registrationNumber?.trim() || null,
        })
        .returning()
      accountId = acc.id
      accountOwnerMemberId = acc.ownerMemberId
    }
    if (!accountOwnerMemberId) throw new Error("Assign an account owner before converting this lead.")

    // Person under that account.
    const parts = (lead.name || "").trim().split(/\s+/)
    const firstName = parts[0] || lead.name || "Contact"
    const lastName = parts.slice(1).join(" ") || null
    const [person] = await tx
      .insert(persons)
      .values({
        tenantId: ctx.tenantId,
        accountId,
        ownerMemberId: accountOwnerMemberId,
        firstName,
        lastName,
        email: lead.email,
        phone: lead.phone,
        isPrimary: true,
      })
      .returning()

    // Optional Opportunity container (+ first funnel) at the first stage.
    let containerId: string | null = null
    if (input.createOpportunity) {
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
      const [account] = await tx
        .select({ currency: accounts.currency })
        .from(accounts)
        .where(eq(accounts.id, accountId))
        .limit(1)
      const currency = await tenantCurrencyForRecord(
        tx,
        ctx.tenantId,
        undefined,
        account?.currency
      )
      const ownerMemberId = accountOwnerMemberId
      // Lead → Opportunity CONTAINER, with a first funnel under it.
      const container = await createOpportunityContainer(tx, ctx, {
        accountId,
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
          accountId,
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
