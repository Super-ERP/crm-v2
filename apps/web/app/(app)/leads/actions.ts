"use server"

import { getTableFields } from "@/lib/table-controls/registry"

import { and, desc, eq, isNull, ne, sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { withTenant, requireContext } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { leadsList, leadsGet, leadsFilterSources } from "@/lib/api-readers"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import {
  leads,
  leadConversionApprovalRequests,
  opportunities,
  pipelineStages,
  tenantSettings,
} from "@/db/schema"
import { writeAudit } from "@/server/audit"
import { convertLead } from "@/server/services/conversion"
import { getAccountFamily } from "@/server/services/account-family"
import { logActivity } from "@/server/services/activity"
import { recordChanges } from "@/server/services/changes/record"
import { runAction, type ActionResult } from "@/lib/action-result"
import { canOpenRecord } from "@/lib/record-link-access"
import { recordLinkAccess } from "@/server/services/record-link-access"
import {
  ownsOrManages,
  ownerScope,
  visibleMemberIds,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { clean, normalizeLeadInput, type LeadInput } from "@/lib/lead-rules"

export type Lead = typeof leads.$inferSelect

/** List row with flags for the converted records the viewer can open. */
export type LeadListItem = Lead & {
  convertedAccountCanView: boolean
  convertedPersonCanView: boolean
  convertedOpportunityCanView: boolean
}

export type { LeadInput } from "@/lib/lead-rules"

/**
 * Leads must carry a valid email — it becomes the contact's email on conversion,
 * so we enforce it at the source. Trims, then rejects empty or malformed input.
 * Mirrors the client-side zod rule in lead-form.tsx.
 */
function requireEmail(v?: string | null): string {
  const email = (v ?? "").trim()
  if (!email) throw new Error("Email is required")
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("Enter a valid email")
  return email
}

export async function listLeadPage(input: ServerTableQuery): Promise<{ rows: LeadListItem[]; total: number }> {
  return withTenant(PERMISSIONS.LEAD_VIEW, async (tx, ctx) => {
    const page = await leadsList(tx, ctx,
      normalizeRecordListQuery(input, ["name", "company", "status", "ownerName", "source", "createdAt"], ["status", "source", "ownerName"], getTableFields("leads")))
    const links = await recordLinkAccess(tx, ctx, {
      account: page.rows.map((row) => row.convertedAccountId),
      person: page.rows.map((row) => row.convertedPersonId),
      opportunity: page.rows.map((row) => row.convertedOpportunityId),
    })
    return {
      ...page,
      rows: page.rows.map((row) => ({
        ...row,
        convertedAccountCanView: canOpenRecord(links, "account", row.convertedAccountId),
        convertedPersonCanView: canOpenRecord(links, "person", row.convertedPersonId),
        convertedOpportunityCanView: canOpenRecord(links, "opportunity", row.convertedOpportunityId),
      })),
    }
  })
}

/** Leads converted into this Account or Opportunity that the viewer can open. */
export async function listSourceLeads(target: { accountId: string } | { opportunityId: string }): Promise<{ id: string; name: string }[]> {
  const ctx = await requireContext()
  if (!ctx.can(PERMISSIONS.LEAD_VIEW)) return []
  return withTenant(PERMISSIONS.LEAD_VIEW, async (tx, tctx) => tx
    .select({ id: leads.id, name: leads.name })
    .from(leads)
    .where(and(
      "accountId" in target ? eq(leads.convertedAccountId, target.accountId) : eq(leads.convertedOpportunityId, target.opportunityId),
      eq(leads.tenantId, tctx.tenantId),
      isNull(leads.deletedAt),
      ownerScope(leads.ownerMemberId, await visibleMemberIds(tx, tctx))
    ))
    .orderBy(leads.createdAt, leads.id)
    .limit(5))
}

export async function listLeadFilterSources(): Promise<string[]> {
  return withTenant(PERMISSIONS.LEAD_VIEW, (tx, ctx) => leadsFilterSources(tx, ctx))
}

export type LeadDetail = {
  lead: Lead
  stageName: string | null
  funnelName: string | null
  convertedOpportunityLabel: string | null
  accountName: string | null
  personName: string | null
}

/**
 * A single lead with resolved names for its current stage and the entities it
 * was converted into (account / person / funnel).
 */
export async function getLead(id: string): Promise<LeadDetail | null> {
  return withTenant(PERMISSIONS.LEAD_VIEW, (tx, ctx) => leadsGet(tx, ctx, id))
}

export async function createLead(input: LeadInput): Promise<ActionResult<Lead>> {
  return runAction(async () => {
    const normalized = normalizeLeadInput(input)
    if (normalized.status === "converted") throw new Error("Use the conversion approval workflow to convert a lead")
    if (!normalized.name) throw new Error("Name is required")
    const email = requireEmail(normalized.email)

    const row = await withTenant(PERMISSIONS.LEAD_CREATE, async (tx, ctx) => {
      // Duplicate guard: a live lead with the same email is almost always the
      // same person being keyed in twice — point at the existing one instead
      // of splitting the follow-up history.
      if (email) {
        const [dup] = await tx
          .select({ name: leads.name })
          .from(leads)
          .where(
            and(
              sql`lower(${leads.email}) = lower(${email})`,
              isNull(leads.deletedAt),
              ne(leads.status, "converted"),
              ne(leads.status, "disqualified")
            )
          )
          .limit(1)
        if (dup) {
          throw new Error(
            `A lead with this email already exists ("${dup.name}") — work that lead instead of creating a duplicate.`
          )
        }
      }

      const [lead] = await tx
        .insert(leads)
        .values({
          tenantId: ctx.tenantId,
          name: normalized.name,
          companyName: normalized.companyName,
          email,
          phone: normalized.phone,
          source: normalized.source,
          status: normalized.status ?? "new",
          ownerMemberId: ctx.memberId,
        })
        .returning()

      await logActivity(tx, ctx, {
        entityType: "lead",
        entityId: lead.id,
        type: "system",
        subject: "Created",
      })

      // Automation: schedule the first-contact follow-up so a fresh lead can
      // never silently rot (Settings → Behavior → Auto lead follow-up).
      const [s] = await tx
        .select({ leadFollowUpDays: tenantSettings.leadFollowUpDays })
        .from(tenantSettings)
        .where(eq(tenantSettings.organizationId, ctx.tenantId))
        .limit(1)
      if (s?.leadFollowUpDays) {
        const dueAt = new Date()
        dueAt.setDate(dueAt.getDate() + s.leadFollowUpDays)
        await logActivity(tx, ctx, {
          entityType: "lead",
          entityId: lead.id,
          type: "note",
          subject: `First contact: ${lead.name}`,
          body: "Auto-created when the lead was captured.",
          dueAt,
        })
      }

      await writeAudit(tx, ctx, {
        action: "lead.created",
        entityType: "lead",
        entityId: lead.id,
        after: lead,
      })
      return lead
    })

    revalidatePath("/leads")
    return row
  })
}

export async function updateLead(
  id: string,
  input: LeadInput
): Promise<ActionResult<Lead>> {
  return runAction(async () => {
    const row = await withTenant(PERMISSIONS.LEAD_UPDATE, async (tx, ctx) => {
      const [before] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), isNull(leads.deletedAt)))
        .limit(1)
      if (!before) throw new Error("Lead not found")

      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, before.ownerMemberId))
        throw new Error("FORBIDDEN: not permitted on this lead")

      if (before.status === "converted") throw new Error("Converted leads cannot be edited")
      const [pendingConversion] = await tx
        .select({ id: leadConversionApprovalRequests.id })
        .from(leadConversionApprovalRequests)
        .where(
          and(
            eq(leadConversionApprovalRequests.tenantId, ctx.tenantId),
            eq(leadConversionApprovalRequests.leadId, id),
            eq(leadConversionApprovalRequests.status, "pending")
          )
        )
        .limit(1)
      if (pendingConversion) {
        throw new Error("This lead has a pending conversion approval request. Cancel or decide it before editing.")
      }
      const normalized = normalizeLeadInput(input)
      if (normalized.status === "converted") throw new Error("Use the conversion approval workflow to convert a lead")
      if (!normalized.name) throw new Error("Name is required")
      const email = requireEmail(normalized.email)
      if (email.toLowerCase() !== (before.email ?? "").trim().toLowerCase()) {
        const [dup] = await tx
          .select({ name: leads.name })
          .from(leads)
          .where(
            and(
              sql`lower(${leads.email}) = lower(${email})`,
              ne(leads.id, id),
              isNull(leads.deletedAt),
              ne(leads.status, "converted"),
              ne(leads.status, "disqualified")
            )
          )
          .limit(1)
        if (dup) {
          throw new Error(
            `A lead with this email already exists ("${dup.name}") — work that lead instead of duplicating it.`
          )
        }
      }

      const updated = {
        name: normalized.name,
        companyName: normalized.companyName,
        email,
        phone: normalized.phone,
        source: normalized.source,
        status: normalized.status ?? before.status,
        updatedAt: new Date(),
      }

      const [lead] = await tx
        .update(leads)
        .set(updated)
        .where(eq(leads.id, id))
        .returning()


      await recordChanges(tx, ctx, {
        entityType: "lead",
        registryKey: "lead",
        entityId: id,
        before,
        after: { ...before, ...updated },
        subject: "Lead updated",
      })
      return lead
    })

    revalidatePath("/leads")
    revalidatePath(`/leads/${id}`)
    return row
  })
}

/** Move a lead to a pipeline stage and log a stage_change activity. */
export async function setLeadStage(
  id: string,
  stageId: string
): Promise<ActionResult<Lead>> {
  return runAction(async () => {
    const targetStageId = clean(stageId)
    if (!targetStageId) throw new Error("A stage is required")

    const row = await withTenant(PERMISSIONS.LEAD_UPDATE, async (tx, ctx) => {
      const [before] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), isNull(leads.deletedAt)))
        .limit(1)
      if (!before) throw new Error("Lead not found")
      if (before.status === "converted" || before.status === "disqualified") {
        throw new Error(`A ${before.status} lead cannot change stage.`)
      }

      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, before.ownerMemberId))
        throw new Error("FORBIDDEN: not permitted on this lead")

      const [stage] = await tx
        .select({ id: pipelineStages.id, name: pipelineStages.name, pipelineId: pipelineStages.pipelineId })
        .from(pipelineStages)
        .where(eq(pipelineStages.id, targetStageId))
        .limit(1)
      if (!stage) throw new Error("Stage not found")

      const [lead] = await tx
        .update(leads)
        .set({
          pipelineId: stage.pipelineId,
          currentStageId: stage.id,
          updatedAt: new Date(),
        })
        .where(eq(leads.id, id))
        .returning()

      if (before.currentStageId !== stage.id) {
        await logActivity(tx, ctx, {
          entityType: "lead",
          entityId: id,
          type: "stage_change",
          subject: `Moved to ${stage.name}`,
        })
      }

      await writeAudit(tx, ctx, {
        action: "lead.stage_changed",
        entityType: "lead",
        entityId: id,
        before,
        after: lead,
      })
      return lead
    })

    revalidatePath("/leads")
    revalidatePath(`/leads/${id}`)
    return row
  })
}

/**
 * Quick lead-status change from the clickable status path. Only the pre-outcome
 * statuses are settable here (new/contacted/qualified); reaching Converted goes
 * through the Convert flow and Disqualified needs a reason, so both are refused.
 */
export async function setLeadStatus(
  id: string,
  status: string
): Promise<ActionResult<Lead>> {
  return runAction(async () => {
    const allowed = ["new", "contacted", "qualified"] as const
    const next = status as (typeof allowed)[number]
    if (!allowed.includes(next))
      throw new Error("Use Convert or Disqualify to reach that status")

    const row = await withTenant(PERMISSIONS.LEAD_UPDATE, async (tx, ctx) => {
      const [before] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), isNull(leads.deletedAt)))
        .limit(1)
      if (!before) throw new Error("Lead not found")

      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, before.ownerMemberId))
        throw new Error("FORBIDDEN: not permitted on this lead")

      if (before.status === "converted")
        throw new Error("Converted leads cannot change status")

      const [lead] = await tx
        .update(leads)
        .set({ status: next, updatedAt: new Date() })
        .where(eq(leads.id, id))
        .returning()

      if (before.status !== next) {
        await logActivity(tx, ctx, {
          entityType: "lead",
          entityId: id,
          type: "stage_change",
          subject: `Status set to ${next}`,
        })
      }

      await writeAudit(tx, ctx, {
        action: "lead.status_changed",
        entityType: "lead",
        entityId: id,
        before,
        after: lead,
      })
      return lead
    })

    revalidatePath("/leads")
    revalidatePath(`/leads/${id}`)
    return row
  })
}

/** Soft delete — never hard DELETE. */
export async function deleteLead(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    void id
    await withTenant(PERMISSIONS.LEAD_DELETE, async () => {
      throw new Error("Use Void to request reviewed cancellation")
    })
  })
}

export async function disqualifyLead(
  id: string,
  reason: string
): Promise<ActionResult<Lead>> {
  return runAction(async () => {
    const trimmed = (reason ?? "").trim()
    if (!trimmed) throw new Error("A reason is required to disqualify")

    const row = await withTenant(PERMISSIONS.LEAD_UPDATE, async (tx, ctx) => {
      const [before] = await tx
        .select()
        .from(leads)
        .where(and(eq(leads.id, id), isNull(leads.deletedAt)))
        .limit(1)
      if (!before) throw new Error("Lead not found")

      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, before.ownerMemberId))
        throw new Error("FORBIDDEN: not permitted on this lead")

      if (before.status === "converted")
        throw new Error("Converted leads cannot be disqualified")

      const [lead] = await tx
        .update(leads)
        .set({
          status: "disqualified",
          disqualifyReason: trimmed,
          updatedAt: new Date(),
        })
        .where(eq(leads.id, id))
        .returning()

      await logActivity(tx, ctx, {
        entityType: "lead",
        entityId: id,
        type: "system",
        subject: "Disqualified",
        body: trimmed,
      })

      await writeAudit(tx, ctx, {
        action: "lead.disqualified",
        entityType: "lead",
        entityId: id,
        before,
        after: lead,
      })
      return lead
    })

    revalidatePath("/leads")
    revalidatePath(`/leads/${id}`)
    return row
  })
}

/** Details captured for the account created during conversion (new-account path). */
export type ConvertNewAccountInput = {
  accountType?: "client" | "reseller" | null
  /** Compulsory company code for the new account (used in project codes). */
  code?: string | null
  registrationNumber?: string | null
  phone?: string | null
  address?: {
    line1?: string | null
    line2?: string | null
    locationCityId?: string | null
    city?: string | null
    state?: string | null
    postcode?: string | null
    country?: string | null
  } | null
}

export type ConvertLeadInput = {
  leadId: string
  createOpportunity?: boolean
  opportunityName?: string | null
  /** Funnel's own name — defaults to opportunityName when omitted. */
  funnelName?: string | null
  expectedCloseDate?: string | null
  projectNatureCode?: string | null
  accountMode?: "individual" | "subaccount" | "existing" | null
  existingAccountId?: string | null
  parentAccountId?: string | null
  existingOpportunityId?: string | null
  /** Used only when no existingAccountId is given (creating a new account). */
  newAccount?: ConvertNewAccountInput | null
}

export async function listOpportunitiesForAccount(
  accountId: string
): Promise<{ id: string; code: string | null; name: string }[]> {
  if (!accountId) return []
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await manageableMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, accountId)
    const rootAccountId = family?.rootAccount.id ?? accountId
    return tx
      .select({
        id: opportunities.id,
        code: opportunities.code,
        name: opportunities.name,
      })
      .from(opportunities)
      .where(
        and(
          eq(opportunities.accountId, rootAccountId),
          isNull(opportunities.deletedAt),
          ownerScope(opportunities.ownerMemberId, visible)
        )
      )
      .orderBy(desc(opportunities.createdAt))
  })
}

export async function convertLeadAction(input: ConvertLeadInput) {
  return runAction(async () => {
    const ctx = await requireContext()
    // Authorization is enforced by the convert permission before the service runs.
    if (!ctx.can(PERMISSIONS.LEAD_CONVERT))
      throw new Error(`FORBIDDEN: missing ${PERMISSIONS.LEAD_CONVERT}`)

    // Record-level gate: only convert a lead the caller owns/manages (or is elevated).
    await withTenant(PERMISSIONS.LEAD_CONVERT, async (tx, gateCtx) => {
      const manageable = await manageableMemberIds(tx, gateCtx)
      const [src] = await tx
        .select({ ownerMemberId: leads.ownerMemberId })
        .from(leads)
        .where(and(eq(leads.id, input.leadId), isNull(leads.deletedAt)))
        .limit(1)
      if (!src) throw new Error("Lead not found")
      if (!canManageAllRecords(gateCtx) && !ownsOrManages(manageable, src.ownerMemberId))
        throw new Error("FORBIDDEN: not permitted on this lead")
    })

    const existingAccountId = clean(input.existingAccountId)
    const parentAccountId = existingAccountId ? null : clean(input.parentAccountId)
    const accountMode =
      existingAccountId
        ? "existing"
        : parentAccountId || input.accountMode === "subaccount"
          ? "subaccount"
          : (input.accountMode ?? "individual")

    const result = await convertLead(ctx, {
      leadId: input.leadId,
      createOpportunity: input.createOpportunity,
      opportunityName: clean(input.opportunityName) ?? undefined,
      funnelName: clean(input.funnelName) ?? undefined,
      expectedCloseDate: clean(input.expectedCloseDate),
      projectNatureCode: clean(input.projectNatureCode),
      accountMode,
      existingAccountId,
      parentAccountId,
      existingOpportunityId: clean(input.existingOpportunityId),
      newAccount: existingAccountId ? null : input.newAccount ?? null,
    })

    revalidatePath("/leads")
    revalidatePath(`/leads/${input.leadId}`)
    revalidatePath("/approvals")
    return result
  })
}
