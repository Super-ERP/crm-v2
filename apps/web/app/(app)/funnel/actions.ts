"use server"

import { updateOpportunityContainerInTransaction, type OpportunityContainerUpdateInput } from "@/server/services/update-opportunity-container"

import { getTableFields } from "@/lib/table-controls/registry"

import { activeProjectCodeFunnel } from "@/server/services/project-code-visibility"
import {
  listFunnelProducts,
  saveFunnelProducts,
  setFunnelDealScopeMode,
  type FunnelProductRow,
  type FunnelProductInput,
} from "@/server/services/funnel-products"
import { getAccountFamily, type AccountFamilyMember } from "@/server/services/account-family"
import { isPureResellerAccount, PURE_RESELLER_DEAL_ERROR } from "@/lib/account-kind"
import { buildCloneFunnelPrefill, type FunnelClonePrefill } from "@/lib/funnel-clone"

import { findManagerApprover, requireManagerApprover, resolveApprovalRoute } from "@/server/services/approval-routing"
import { funnelCreationRoute } from "@/lib/funnel-creation-route"
import type { ServerContext } from "@/lib/server-context"
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { withTenant, requireContext, assertCan } from "@/lib/actions"
import { runInTenant } from "@/db"
import { PERMISSIONS } from "@/lib/permissions"
import {
  visibleMemberIds,
  ownerScope,
  accountReadScope,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import {
  funnels,
  opportunities,
  accounts,
  persons,
  pipelineStages,
  funnelStageHistory,
  quotations,
  projects,
  intercompanyDealParties,
  tenantSettings,
} from "@/db/schema"
import type { Tx } from "@/db"
import { writeAudit } from "@/server/audit"
import { logActivity } from "@/server/services/activity"
import { enqueueNotification, lookupMemberName } from "@/server/services/notifications"
import { scheduleOutboxDrain } from "@/server/services/mailer"
import { recordChanges } from "@/server/services/changes/record"
import {
  assertCurrencyLock,
  tenantCurrencyForRecord,
} from "@/server/services/tenant-currency"
import {
  deriveOriginRecognizedPercent,
  validatePartyShares,
} from "@/lib/interco-share"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import type { BillingScheduleInput } from "@/lib/billing-schedule"
import { requestStageAdvance } from "@/server/services/stage"
import { getEntitledModuleMap } from "@/lib/modules.server"
import {
  createOpportunityContainer,
  recomputeOpportunityTotal,
  pickNature,
} from "@/server/services/opportunity-container"
import { pickPpvvc, type Ppvvc } from "@/lib/opportunity-code"
import { normalizePpvvcPatch } from "@/lib/ppvvc"
import {
  recordPpvvcSyncChanges,
  updateFunnelPpvvc,
} from "@/server/services/ppvvc"
import { runAction, type ActionResult } from "@/lib/action-result"
import { listEntities } from "@/lib/lookups"
import {
  normalizeDateInput,
  normalizeMoneyInput,
  normalizeCustomFieldValue,
  normalizeYearInput,
  isValidPercentInput,
} from "@/lib/input-validation"
import { type CustomFunnelField } from "@/lib/stage-gate"
import {
  funnelsList,
  funnelsFilterOptions,
  funnelsGet,
  loadPartiesByOpportunity,
  type PartyRow,
} from "@/lib/api-readers"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import { closedWonRoute, wonStageMoveBlockedMessage } from "@/lib/quotation-won"

export type PartyInput = {
  partnerEntityId: string
  shareType: "percent" | "amount"
  shareValue: string
  /** The party's own invoicing currency. Defaults to the deal currency. */
  currency?: string | null
  /** Deal currency -> party currency rate, manual. Null = same currency. */
  manualFxRate?: string | null
}

/**
 * Validate + resolve a deal's full intercompany party list. Each partner MUST
 * be another entity (organization) the caller belongs to — never an external
 * customer account — AND, when the tenant has configured an explicit partner
 * allow-list (Settings), one of the listed entities. Shares are validated
 * together against the deal basis (see lib/interco-share.ts). Returns the
 * resolved rows (with live name snapshots) or [] when the deal isn't
 * intercompany / has no parties.
 */
async function resolvePartyList(
  tx: Tx,
  ctx: { tenantId: string },
  isIntercompany: boolean | undefined,
  parties: PartyInput[] | null | undefined,
  dealBasis: number
): Promise<PartyRow[]> {
  if (!isIntercompany || !parties || parties.length === 0) return []

  const entities = await listEntities()
  const [s] = await tx
    .select({ allowed: tenantSettings.intercompanyPartnerIds })
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, ctx.tenantId))
    .limit(1)
  const allowed = s?.allowed ?? null

  const resolved: PartyRow[] = parties.map((p) => {
    const id = (p.partnerEntityId ?? "").trim()
    const normalizedShareValue = normalizeMoneyInput(p.shareValue, "Partner share value")
    if (normalizedShareValue === null) {
      throw new Error("Handling partner share value is required.")
    }
    const match = entities.find((e) => e.id === id)
    if (!match)
      throw new Error(
        "Every handling partner must be one of your own entities, not an external account."
      )
    if (allowed && allowed.length > 0 && !allowed.includes(match.id)) {
      throw new Error(
        `${match.name} is not on your intercompany partner allow-list (Settings → General).`
      )
    }
    return {
      partnerEntityId: match.id,
      partnerName: match.name,
      shareType: p.shareType,
      shareValue: normalizedShareValue,
      currency: p.currency || null,
      manualFxRate: p.manualFxRate || null,
    }
  })

  const validation = validatePartyShares(
    resolved.map((p) => ({
      partnerEntityId: p.partnerEntityId,
      shareType: p.shareType,
      shareValue: Number(p.shareValue),
    })),
    dealBasis
  )
  if (!validation.ok) throw new Error(validation.error)

  return resolved
}

/** Replace an opportunity's intercompany_deal_parties rows to match `parties`. */
async function saveParties(
  tx: Tx,
  funnelId: string,
  parties: PartyRow[],
  dealCurrency: string
): Promise<void> {
  await tx
    .delete(intercompanyDealParties)
    .where(eq(intercompanyDealParties.funnelId, funnelId))
  if (parties.length === 0) return
  await tx.insert(intercompanyDealParties).values(
    parties.map((p, i) => ({
      funnelId,
      partnerEntityId: p.partnerEntityId,
      shareType: p.shareType,
      shareValue: p.shareValue,
      currency: p.currency || dealCurrency,
      manualFxRate: p.manualFxRate || null,
      sortOrder: i,
    }))
  )
}

async function loadCustomFunnelFieldDefs(
  tx: Tx,
  tenantId: string
): Promise<CustomFunnelField[]> {
  const [row] = await tx
    .select({ customFunnelFields: tenantSettings.customFunnelFields })
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, tenantId))
    .limit(1)
  return row?.customFunnelFields ?? []
}

function normalizeOpportunityCustomFields(
  customFields: Record<string, string> | null | undefined,
  defs: CustomFunnelField[]
): Record<string, string> {
  if (!customFields) return {}
  const byKey = new Map(defs.map((f) => [f.key, f]))
  const normalized: Record<string, string> = {}
  for (const [key, rawValue] of Object.entries(customFields)) {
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

/** Server-side range guard for the recognized-% (the client Zod schema alone
 *  is bypassable). Accepts undefined/null/"" (= unset). */
function assertRecognizedPercent(v: string | null | undefined): void {
  if (v === undefined || v === null || v === "") return
  if (!isValidPercentInput(v)) {
    throw new Error("Recognized % must be between 0 and 100.")
  }
}

export type OpportunityListRow = {
  projectCode?: string | null
  crossDealProjectCode?: string | null
  id: string
  opportunityId: string
  name: string
  accountId: string
  accountName: string
  accountCanView?: boolean
  opportunityCanView?: boolean
  accountOwnerMemberId: string | null
  accountOwnerName: string | null
  opportunityName: string
  opportunityCode: string | null
  /** Quoted amount (synced from the primary quotation), display only. */
  amount: string | null
  /** Estimated Funnel Amount — the deal's headline value; drives the forecast. */
  estimatedAmount: string | null
  /** The origin's own recognized cut (%) — cache: 100 - sum(party shares). */
  recognizedPercent: string | null
  description: string | null
  projectYear: number | null
  isIntercompany: boolean
  /** Handling partners on this deal (0..MAX_INTERCOMPANY_PARTIES). */
  parties: PartyRow[]
  currency: string
  status: string
  awardDate: string | null
  expectedCloseDate: string | null
  actualCloseDate: string | null
  ownerMemberId: string
  ownerName: string | null
  stageId: string
  stageName: string
  stageKind: string
  stageProbability: string
  stageSortOrder: number
  pipelineId: string
  pipelineIsDefault: boolean
  primaryQuotationId: string | null
  primaryQuotationNumber?: string | null
  projectNatureCode: string | null
  projectNatures: string[] | null
  pain: string | null
  power: string | null
  vision: string | null
  value: string | null
  control: string | null
  customFields: Record<string, string> | null
  createdAt?: Date | string
  updatedAt?: Date | string
}

export type OpportunityInput = {
  name: string
  accountId: string
  primaryPersonId?: string | null
  /** Parent Opportunity container. When omitted, a 1:1 container is auto-created. */
  opportunityId?: string | null
  /** PPVVC analysis — seeds the auto-created container and cascades to the funnel. */
  pain?: string | null
  power?: string | null
  vision?: string | null
  value?: string | null
  control?: string | null
  pipelineId: string
  currentStageId: string
  /** Estimated Funnel Amount (manual) — drives the forecast + recognized amount. */
  estimatedAmount?: string | null
  /** Manual recognized % override — ignored/recomputed when isIntercompany + parties are set. */
  recognizedPercent?: string | null
  description?: string | null
  projectYear?: number | null
  awardDate?: string | null
  purchaseOrderNumber?: string | null
  contract?: string | null
  isIntercompany?: boolean
  /** Handling partners on this deal (0..MAX_INTERCOMPANY_PARTIES). */
  parties?: PartyInput[] | null
  currency: string
  expectedCloseDate?: string | null
  /** Primary project nature (drives the project code). */
  projectNatureCode?: string | null
  /** Full set of project natures the deal covers (first = primary). */
  projectNatures?: string[] | null
  /** Tenant custom field values, keyed by the field key (cf_…). */
  customFields?: Record<string, string> | null
  /** Project year / renewal flag / clone provenance. */
  isRenewal?: boolean
  clonedFromFunnelId?: string | null
  /** Commit (4A) gate fields — see the SF Sales_Stage_to_4A validation rule. */
  procurementStage?: string | null
  negotiationDone?: boolean
  negotiationDate?: string | null
  expectedInvoiceMonth?: string | null
  expectedInvoiceYear?: number | null
}

// loadPartiesByOpportunity now lives in @/lib/api-readers (shared with the
// funnels reader) and is imported above; it's still used by the mutation
// actions below (createOpportunity / updateOpportunity).

const FUNNEL_SORTS = ["id", "accountId", "projectCode", "amount", "awardDate", "expectedCloseDate", "ownerMemberId", "status", "updatedAt", "createdAt"]
const FUNNEL_FILTERS = ["accountId", "opportunityId", "id", "accountOwnerMemberId", "ownerMemberId", "stageId", "status", "expectedCloseDate", "awardDate"]

export async function listFunnelPage(input: ServerTableQuery): Promise<{ rows: OpportunityListRow[]; total: number }> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => funnelsList(tx, ctx,
    normalizeRecordListQuery(input, FUNNEL_SORTS, FUNNEL_FILTERS, getTableFields("funnel"))))
}

export async function listFunnelStagePage(input: ServerTableQuery & { stageId: string }): Promise<{ rows: OpportunityListRow[]; total: number; valueTotalsByCurrency: Array<{currency: string; total: string}> }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.stageId)) {
    return { rows: [], total: 0, valueTotalsByCurrency: [] }
  }
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => funnelsList(tx, ctx, {
    ...normalizeRecordListQuery(input, FUNNEL_SORTS, FUNNEL_FILTERS, getTableFields("funnel")),
    stageId: input.stageId,
  }))
}

export async function listFunnelFilterOptions() {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => funnelsFilterOptions(tx, ctx))
}

export type OpportunityDetail = {
  /** Handling partners on this deal, with live-resolved names. */
  parties: PartyRow[]
  /** Each party's handshake on the assignment, keyed by partnerEntityId. */
  partnerResponses: {
    partnerEntityId: string
    response: "accepted" | "declined"
    reason: string | null
    respondedAt: Date
  }[]
  opportunity: typeof funnels.$inferSelect
  accountName: string
  /** Parent Opportunity container (full row — SF-parity gate fields included). */
  container: typeof opportunities.$inferSelect | null
  personName: string | null
  ownerName: string | null
  stage: typeof pipelineStages.$inferSelect
  funnelStagesList: (typeof pipelineStages.$inferSelect)[]
  /** Quote number of the primary quotation, if the amount derives from one. */
  quoteNumber: string | null
  /** True when opportunity.amount is synced from a primary quotation (net). */
  amountFromQuote: boolean
  /** A pending stage-advance approval for this opportunity, if one is in flight. */
  pendingApproval: { id: string; targetStageName: string; requesterMemberId: string } | null
  quotations: {
    id: string
    quoteNumber: string
    status: QuotationStatus
    netValue: string
    total: string
    currency: string
    taxInclusive: boolean
    isPrimary: boolean
    realisationKind: string | null
    validUntil: string | null
    deletedAt: Date | null
  }[]
  history: {
    id: string
    fromStageName: string | null
    toStageName: string
    source: string
    probabilityAtChange: string | null
    valueAtChange: string | null
    changedAt: Date
    changedByName: string | null
  }[]
}

/** Full detail for one opportunity: stage, lookups, quotations, history. */
export async function getOpportunity(
  id: string
): Promise<OpportunityDetail | null> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => funnelsGet(tx, ctx, id))
}

async function assertConfiguredFunnelNature(tx: Tx, tenantId: string, natures: string[]): Promise<void> {
  if (!natures.length) throw new Error("Project Nature is required")
  const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, tenantId)).limit(1)
  if (natures.some(code => !settings?.natures.some(n => n.code === code))) throw new Error("Choose a configured Project Nature")
}

async function processFunnelCreation(tx:Tx,ctx:ServerContext,input:OpportunityInput,approved:boolean,outboxIds?:string[]) {
      const [stage] = await tx
        .select()
        .from(pipelineStages)
        .where(eq(pipelineStages.id, input.currentStageId))
        .limit(1)
      if (!stage) throw new Error("Invalid stage")
      if (stage.pipelineId !== input.pipelineId)
        throw new Error("Stage does not belong to the selected funnel")

      // SF "Only_0E_During_Funnel_Creation": a new funnel must start at its
      // pipeline's first OPEN-kind stage — can't be created directly at a
      // later stage (or a terminal one).
      const [firstOpenStage] = await tx
        .select({ id: pipelineStages.id })
        .from(pipelineStages)
        .where(
          and(eq(pipelineStages.pipelineId, input.pipelineId), eq(pipelineStages.kind, "OPEN"))
        )
        .orderBy(asc(pipelineStages.sortOrder))
        .limit(1)
      if (!firstOpenStage || firstOpenStage.id !== stage.id)
        throw new Error("A new Funnel must start at its pipeline's first stage.")

      const estimatedAmount = normalizeMoneyInput(input.estimatedAmount, "Estimated funnel amount")
      const expectedCloseDate = normalizeDateInput(
        input.expectedCloseDate,
        "Expected close date"
      )
      const projectYear = normalizeYearInput(input.projectYear, "Project / license year")
      assertRecognizedPercent(input.recognizedPercent)
      const dealBasis = Number(estimatedAmount ?? 0)
      // Intercompany billing is part of the finance plugin — force it off when
      // that plugin is disabled so no partner rows or mirror are written.
      const wantsInterco = false
      const parties = await resolvePartyList(
        tx,
        ctx,
        wantsInterco,
        input.parties,
        dealBasis
      )
      const customFieldDefs = await loadCustomFunnelFieldDefs(
        tx,
        ctx.tenantId
      )
      const customFields = normalizeOpportunityCustomFields(
        input.customFields,
        customFieldDefs
      )

      // Multi-party interco split: when parties are authored, recognizedPercent
      // is DERIVED as the remainder after every party's share (see
      // lib/interco-share.ts) so the percent-based forecast/displays keep
      // working. Billing later mirrors each party's exact leg. No parties →
      // legacy manual recognizedPercent entry (non-interco deal).
      const recognizedPercentValue = parties.length
        ? (() => {
            const p = deriveOriginRecognizedPercent(
              dealBasis,
              parties.map((pt) => ({
                shareType: pt.shareType,
                shareValue: Number(pt.shareValue),
              }))
            )
            return p != null ? String(p) : null
          })()
        : input.recognizedPercent
          ? input.recognizedPercent
          : null

      // Resolve the parent Opportunity container: use the one passed in (PPVVC
      // cascades DOWN from it), or auto-create a 1:1 container so the single-step
      // "create a funnel" UX keeps working. The funnel's account is inherited
      // from the container (Salesforce "auto-populate funnel account").
      let containerId = ""
      let containerAccountId = input.accountId
      let parentOwnerMemberId: string | null = null
      let ppvvc: Ppvvc
      let nature: { projectNatureCode: string | null; projectNatures: string[] | null }
      if (input.opportunityId) {
        const [c] = await tx
          .select()
          .from(opportunities)
          .where(
            and(
              eq(opportunities.id, input.opportunityId),
              isNull(opportunities.deletedAt)
            )
          )
          .limit(1)
        if (!c) throw new Error("Parent opportunity not found")
        containerId = c.id
        containerAccountId = c.accountId
        parentOwnerMemberId = c.ownerMemberId
        ppvvc = pickPpvvc(c)
        nature = pickNature(c)
      } else {
        ppvvc = pickPpvvc(input)
        nature = pickNature(input)
      }
      // New funnels require an explicit nature, including those under legacy containers.
      const requestedNature = pickNature(input)
      if (requestedNature.projectNatureCode) nature = requestedNature
      await assertConfiguredFunnelNature(tx, ctx.tenantId, nature.projectNatures?.length ? nature.projectNatures : nature.projectNatureCode ? [nature.projectNatureCode] : [])
      const [account] = await tx
        .select({
          currency: accounts.currency,
          ownerMemberId: accounts.ownerMemberId,
          accountType: accounts.accountType,
          isCustomer: accounts.isCustomer,
        })
        .from(accounts)
        .where(and(eq(accounts.id, containerAccountId), isNull(accounts.deletedAt)))
        .limit(1)
        .for("share")
      if (!account) throw new Error("Account not found")
      if (!input.opportunityId && isPureResellerAccount(account)) {
        throw new Error(PURE_RESELLER_DEAL_ERROR)
      }
      const isResellerAccount = account.accountType === "reseller"
      if (!account.ownerMemberId && !(isResellerAccount && (parentOwnerMemberId || ctx.memberId))) {
        throw new Error("Assign an account owner before creating a Funnel.")
      }
      const manageable = await manageableMemberIds(tx, ctx)
      const effectiveOwnerForAuth = isResellerAccount && input.opportunityId
        ? (parentOwnerMemberId ?? account.ownerMemberId)
        : account.ownerMemberId
      // Sales Admin may create a Funnel on any account; it is owned by the
      // account owner (the Sales person), so Sales Admin stays view-only.
      // Shared reseller accounts also allow a salesperson to own their own deal.
      const canActOnReseller = isResellerAccount && !input.opportunityId
      if (
        !canManageAllRecords(ctx) &&
        !ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER) &&
        !canActOnReseller &&
        !ownsOrManages(manageable, effectiveOwnerForAuth)
      ) {
        throw new Error("FORBIDDEN: not permitted on this account")
      }
      const ownerMemberId = (
        isResellerAccount
          ? input.opportunityId
            ? (parentOwnerMemberId ?? account.ownerMemberId ?? ctx.memberId)
            : canManageAllRecords(ctx) || ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER) || ownsOrManages(manageable, account.ownerMemberId)
              ? account.ownerMemberId
              : (ctx.memberId ?? account.ownerMemberId)
          : account.ownerMemberId
      ) as string
      const currency = await tenantCurrencyForRecord(
        tx,
        ctx.tenantId,
        input.currency,
        account?.currency
      )
      // Sales Admin creating for a Sales owner: the owner's manager reviews it.
      const [ownerProfile] = await tx.execute<{m:string|null}>(sql`select manager_member_id m from membership_profiles where member_id=${ownerMemberId} and tenant_id=${ctx.tenantId} limit 1`)
      const ownerHasManager = !!ownerProfile?.m
      const forOwner = funnelCreationRoute({
        creatorMemberId: ctx.memberId,
        ownerMemberId,
        isSuperadmin: ctx.isSuperadmin,
        // Sales Admin holds records.manage_all without stage_advance.approve, so
        // creating a Funnel for a Sales owner still routes to that owner's manager.
        managesAllRecords: canManageAllRecords(ctx) && ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE),
        ownerApproverMemberId: ownerHasManager ? await findManagerApprover(tx, ownerMemberId, PERMISSIONS.STAGE_ADVANCE_APPROVE) : null,
      }) === "owner"
      const needsReview = !approved && (forOwner
        ? ownerHasManager
        : !(await resolveApprovalRoute(tx,ctx,PERMISSIONS.STAGE_ADVANCE_APPROVE)).direct)
      if (needsReview) {
        if (!ctx.memberId) throw new Error("An active salesperson is required")
        const routeMember = forOwner ? ownerMemberId : null
        const approverMemberId = await requireManagerApprover(tx, routeMember ?? ctx.memberId, PERMISSIONS.STAGE_ADVANCE_APPROVE)
        const [request] = await tx.execute<{id:string}>(sql`insert into funnel_creation_requests(tenant_id,requester,route_member,approver_member_id,input)
          values (${ctx.tenantId},${ctx.memberId},${routeMember},${approverMemberId},${JSON.stringify(input)}::jsonb) returning id`)
        const requesterName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
        const { outboxId } = await enqueueNotification(tx, {
          tenantId: ctx.tenantId,
          recipientMemberId: approverMemberId,
          actorMemberId: ctx.memberId,
          kind: "approval.requested",
          title: `New funnel approval requested: ${input.name}`,
          body: `${requesterName} requested manager approval to create funnel "${input.name}".`,
          href: `/approvals?tab=incoming&kind=funnel_create&id=${request.id}`,
          entityType: "funnel_creation_request",
          entityId: request.id,
          sendEmail: true,
          emailSubject: `[Approval Needed] New funnel: ${input.name}`,
          emailCtaLabel: "Review funnel request",
          emailDetails: [
            { label: "Funnel", value: input.name },
            ...(input.projectNatureCode ? [{ label: "Project Nature", value: input.projectNatureCode }] : []),
            { label: "Requested By", value: requesterName },
          ],
        })
        if (outboxId && outboxIds) outboxIds.push(outboxId)
        return {id:request.id,pending:true}
      }
      if (!input.opportunityId) {
        const c = await createOpportunityContainer(tx, ctx, {
          accountId: containerAccountId,
          ownerMemberId,
          name: input.name,
          year: projectYear,
          currency,
          description: input.description,
          ppvvc,
          primaryPersonId: input.primaryPersonId,
          projectNatureCode: input.projectNatures?.[0] ?? input.projectNatureCode ?? null,
          projectNatures: input.projectNatures ?? null,
        })
        containerId = c.id
        ppvvc = c.ppvvc
        nature = c.nature
      }

      const [row] = await tx
        .insert(funnels)
        .values({
          tenantId: ctx.tenantId,
          opportunityId: containerId,
          name: input.name,
          accountId: containerAccountId,
          primaryPersonId: input.primaryPersonId || null,
          pipelineId: input.pipelineId,
          currentStageId: input.currentStageId,
          ownerMemberId,
          ...ppvvc,
          // amount stays null on create — it's synced from the primary quote.
          estimatedAmount,
          recognizedPercent: recognizedPercentValue,
          description: input.description || null,
          projectYear,
          ...(input.isRenewal !== undefined ? { isRenewal: input.isRenewal } : {}),
          isIntercompany: wantsInterco,
          currency,
          // Cascaded from the container (source of truth) — same pattern as PPVVC.
          ...nature,
          customFields,
          expectedCloseDate,
        })
        .returning({ id: funnels.id })

      if ((await getEntitledModuleMap()).finance) {
        await saveParties(tx, row.id, parties, currency)
      }

      // Seed the stage history with the opening stage.
      await tx.insert(funnelStageHistory).values({
        tenantId: ctx.tenantId,
        funnelId: row.id,
        fromStageId: null,
        toStageId: stage.id,
        changedByMemberId: ctx.memberId,
        probabilityAtChange: stage.probability,
        valueAtChange: estimatedAmount,
        source: "manual",
      })

      await writeAudit(tx, ctx, {
        action: "opportunity.created",
        entityType: "opportunity",
        entityId: row.id,
        after: {
          name: input.name,
          ...(input.clonedFromFunnelId ? { clonedFromFunnelId: input.clonedFromFunnelId } : {}),
        },
      })
      await logActivity(tx, ctx, {
        entityType: "opportunity",
        entityId: row.id,
        type: "system",
        subject: input.clonedFromFunnelId ? "Funnel cloned at 0e" : "Funnel created",
      })
      // Publish the partner-facing mirror rows (no-op unless intercompany).
      // Loaded lazily so core funnel carries no static dependency on finance.
      if ((await getEntitledModuleMap()).finance) {
        const { syncIntercompanyMirror } = await import(
          "@/server/services/intercompany"
        )
        await syncIntercompanyMirror(tx, row.id)
      }
      // Roll the new funnel's estimate up into its container total.
      await recomputeOpportunityTotal(tx, ctx.tenantId, containerId)
      return {id:row.id,pending:false}
}

export async function createOpportunity(input:OpportunityInput) {
  return runAction(async()=>{
    const outboxIds:string[]=[]
    const {result,tenantId}=await withTenant(PERMISSIONS.OPPORTUNITY_CREATE,async(tx,ctx)=>({
      result:await processFunnelCreation(tx,ctx,input,false,outboxIds),
      tenantId:ctx.tenantId,
    }))
    scheduleOutboxDrain(tenantId,outboxIds)
    revalidatePath("/approvals")
    return result
  })
}

export type CloneFunnelOverrides = {
  name: string
  projectNatures?: string[]
  projectNatureCode?: string | null
  currency: string
  primaryPersonId?: string | null
  projectYear?: number | null
  isRenewal?: boolean
  recognizedPercent?: string | null
  description?: string | null
  customFields?: Record<string, string>
}

export async function getCloneFunnelPrefill(sourceFunnelId: string): Promise<
  ActionResult<{
    prefill: FunnelClonePrefill
    contacts: { id: string; name: string }[]
    projectNatures: { code: string; name: string }[]
    currencies: string[]
    customFieldDefs: CustomFunnelField[]
  }>
> {
  return runAction(async () => {
    return withTenant(PERMISSIONS.OPPORTUNITY_CREATE, async (tx, ctx) => {
      const [source] = await tx
        .select()
        .from(funnels)
        .where(
          and(
            eq(funnels.tenantId, ctx.tenantId),
            eq(funnels.id, sourceFunnelId),
            isNull(funnels.deletedAt)
          )
        )
        .limit(1)
      if (!source) throw new Error("Funnel not found")

      const manageable = await manageableMemberIds(tx, ctx)
      if (
        !canManageAllRecords(ctx) &&
        !ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER) &&
        !ownsOrManages(manageable, source.ownerMemberId)
      ) {
        throw new Error("FORBIDDEN: not permitted to clone this Funnel")
      }

      const [parent] = await tx
        .select({ id: opportunities.id, name: opportunities.name })
        .from(opportunities)
        .where(
          and(
            eq(opportunities.tenantId, ctx.tenantId),
            eq(opportunities.id, source.opportunityId),
            isNull(opportunities.deletedAt)
          )
        )
        .limit(1)
      if (!parent) throw new Error("Parent Opportunity not found")

      const [account] = await tx
        .select({ name: accounts.name })
        .from(accounts)
        .where(and(eq(accounts.tenantId, ctx.tenantId), eq(accounts.id, source.accountId)))
        .limit(1)

      const family = await getAccountFamily(tx, ctx.tenantId, source.accountId)
      const familyIds = family?.allAccountIds.length ? family.allAccountIds : [source.accountId]
      const familyNames = new Map(family?.allAccounts.map((a) => [a.id, a.name]) ?? [])

      const contactsRows = await tx
        .select({
          id: persons.id,
          accountId: persons.accountId,
          firstName: persons.firstName,
          lastName: persons.lastName,
        })
        .from(persons)
        .where(
          and(
            eq(persons.tenantId, ctx.tenantId),
            inArray(persons.accountId, familyIds),
            isNull(persons.deletedAt)
          )
        )
        .orderBy(asc(persons.firstName), asc(persons.lastName))

      const contacts = contactsRows.map((c) => {
        const baseName = [c.firstName, c.lastName].filter(Boolean).join(" ")
        const subName = c.accountId !== source.accountId ? familyNames.get(c.accountId) : null
        return {
          id: c.id,
          name: subName ? `${baseName} (${subName})` : baseName,
        }
      })

      const activePrimaryPersonId =
        source.primaryPersonId && contacts.some((c) => c.id === source.primaryPersonId)
          ? source.primaryPersonId
          : null

      const [settings] = await tx
        .select({
          projectNatures: tenantSettings.projectNatures,
          currencies: tenantSettings.currencies,
          defaultCurrency: tenantSettings.defaultCurrency,
        })
        .from(tenantSettings)
        .where(eq(tenantSettings.organizationId, ctx.tenantId))
        .limit(1)

      const customFieldDefs = await loadCustomFunnelFieldDefs(tx, ctx.tenantId)
      const prefill = buildCloneFunnelPrefill({
        id: source.id,
        opportunityId: source.opportunityId,
        opportunityName: parent.name,
        accountId: source.accountId,
        accountName: account?.name ?? null,
        name: source.name,
        projectNatureCode: source.projectNatureCode,
        projectNatures: source.projectNatures,
        currency: source.currency,
        activePrimaryPersonId,
        projectYear: source.projectYear,
        isRenewal: source.isRenewal,
        recognizedPercent: source.recognizedPercent,
        description: source.description,
        customFields: (source.customFields ?? {}) as Record<string, unknown>,
      })

      return {
        prefill,
        contacts,
        projectNatures: settings?.projectNatures ?? [],
        currencies: settings?.currencies?.length ? settings.currencies : [settings?.defaultCurrency || source.currency],
        customFieldDefs,
      }
    })
  })
}

export async function cloneFunnel(
  sourceFunnelId: string,
  overrides: CloneFunnelOverrides
): Promise<ActionResult<{ id: string; pending: boolean }>> {
  return runAction(async () => {
    let sourceOpportunityId = ""
    let tenantId = ""
    const outboxIds: string[] = []
    const result = await withTenant(PERMISSIONS.OPPORTUNITY_CREATE, async (tx, ctx) => {
      tenantId = ctx.tenantId
      const [source] = await tx
        .select()
        .from(funnels)
        .where(
          and(
            eq(funnels.tenantId, ctx.tenantId),
            eq(funnels.id, sourceFunnelId),
            isNull(funnels.deletedAt)
          )
        )
        .limit(1)
      if (!source) throw new Error("Funnel not found")

      const manageable = await manageableMemberIds(tx, ctx)
      if (
        !canManageAllRecords(ctx) &&
        !ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER) &&
        !ownsOrManages(manageable, source.ownerMemberId)
      ) {
        throw new Error("FORBIDDEN: not permitted to clone this Funnel")
      }
      sourceOpportunityId = source.opportunityId

      const [firstOpenStage] = await tx
        .select({ id: pipelineStages.id })
        .from(pipelineStages)
        .where(
          and(
            eq(pipelineStages.tenantId, ctx.tenantId),
            eq(pipelineStages.pipelineId, source.pipelineId),
            eq(pipelineStages.kind, "OPEN")
          )
        )
        .orderBy(asc(pipelineStages.sortOrder))
        .limit(1)
      if (!firstOpenStage) throw new Error("Opening 0e stage not found on pipeline")

      const trimmedName = overrides.name.trim()
      if (!trimmedName) throw new Error("Funnel name is required")

      if (overrides.primaryPersonId) {
        const family = await getAccountFamily(tx, ctx.tenantId, source.accountId)
        const familyIds = family?.allAccountIds.length ? family.allAccountIds : [source.accountId]
        const [contact] = await tx
          .select({ id: persons.id })
          .from(persons)
          .where(
            and(
              eq(persons.tenantId, ctx.tenantId),
              eq(persons.id, overrides.primaryPersonId),
              inArray(persons.accountId, familyIds),
              isNull(persons.deletedAt)
            )
          )
          .limit(1)
        if (!contact) throw new Error("Selected contact is no longer active on this account.")
      }

      const natures =
        overrides.projectNatures && overrides.projectNatures.length > 0
          ? overrides.projectNatures
          : overrides.projectNatureCode
            ? [overrides.projectNatureCode]
            : []

      return processFunnelCreation(
        tx,
        ctx,
        {
          name: trimmedName,
          accountId: source.accountId,
          opportunityId: source.opportunityId,
          pipelineId: source.pipelineId,
          currentStageId: firstOpenStage.id,
          currency: overrides.currency || source.currency,
          primaryPersonId: overrides.primaryPersonId || null,
          projectYear: overrides.projectYear ?? null,
          isRenewal: overrides.isRenewal ?? false,
          recognizedPercent: overrides.recognizedPercent || null,
          description: overrides.description ?? null,
          projectNatureCode: natures[0] ?? null,
          projectNatures: natures,
          customFields: overrides.customFields ?? {},
          // Explicit blank defaults — never copy estimate, close date, or downstream child data.
          estimatedAmount: null,
          expectedCloseDate: null,
          clonedFromFunnelId: source.id,
        },
        false,
        outboxIds
      )
    })

    if (tenantId) scheduleOutboxDrain(tenantId, outboxIds)
    revalidatePath("/funnel")
    revalidatePath(`/funnel/${sourceFunnelId}`)
    if (sourceOpportunityId) revalidatePath(`/opportunities/${sourceOpportunityId}`)
    if (!result.pending) revalidatePath(`/funnel/${result.id}`)
    revalidatePath("/approvals")
    return result
  })
}

export async function decideFunnelCreation(id:string,decision:"approved"|"rejected"|"cancelled",note?:string) {
  return runAction(async()=>{
    const reason=note?.trim()||null
    if (decision==="rejected" && !reason) throw new Error("Enter a rejection reason")
    const outboxIds:string[]=[]
    const tenantId=await withTenant(decision==="cancelled"?PERMISSIONS.OPPORTUNITY_VIEW:PERMISSIONS.STAGE_ADVANCE_APPROVE,async(tx,ctx)=>{
      const [request]=await tx.execute<{requester:string;route_member:string|null;input:OpportunityInput}>(sql`select requester,route_member,input from funnel_creation_requests where tenant_id=${ctx.tenantId} and id=${id} and status='pending' for update`)
      if (!request) throw new Error("This request is no longer pending")
      let finalNote = reason
      if (decision==="cancelled") {
        const adminCancelOverride = canManageAllRecords(ctx) || ctx.isSuperadmin
        const requesterCancel = request.requester === ctx.memberId && ctx.can(PERMISSIONS.OPPORTUNITY_CREATE)
        if (!requesterCancel && !adminCancelOverride) throw new Error("Only the requester or an administrator can cancel this request")
        if (!finalNote && request.requester !== ctx.memberId) {
          finalNote = "Cancelled by administrator"
        }
      } else if (!ctx.memberId || request.requester===ctx.memberId || ctx.memberId!==await requireManagerApprover(tx,request.route_member??request.requester,PERMISSIONS.STAGE_ADVANCE_APPROVE)) throw new Error("Only the assigned reporting manager can review this request")
      let funnelId:string|null=null
      if(decision==="approved"){
        const roles=await tx.execute<{key:string;user_id:string}>(sql`select distinct perm.key,m.user_id from membership_profiles p join member m on m.id=p.member_id and m.organization_id=p.tenant_id
          join role_permissions rp on rp.tenant_id=p.tenant_id and rp.role_id in (
            select role_id from member_roles where member_id=p.member_id union all select p.role_id where not exists(select 1 from member_roles where member_id=p.member_id))
          join permissions perm on perm.id=rp.permission_id where p.member_id=${request.requester} and p.tenant_id=${ctx.tenantId} and p.status='active'`)
        const permissions=new Set(roles.map(r=>r.key))
        if (!permissions.has(PERMISSIONS.OPPORTUNITY_CREATE)) throw new Error("Requester no longer has permission to create a Funnel")
        const requester={...ctx,memberId:request.requester,userId:roles[0].user_id,isSuperadmin:false,permissions,can:(key:string)=>permissions.has(key)}
        funnelId=(await processFunnelCreation(tx,requester,request.input,true)).id
      }
      await tx.execute(sql`update funnel_creation_requests set status=${decision},decided_at=now(),decided_by=${ctx.memberId},decision_note=${finalNote},funnel_id=${funnelId} where id=${id} and tenant_id=${ctx.tenantId}`)
      await writeAudit(tx,ctx,{action:`funnel.creation_${decision}`,entityType:'opportunity',entityId:funnelId??id,after:{requestId:id,note:finalNote}})
      if (decision==="approved" || decision==="rejected") {
        const deciderName=await lookupMemberName(tx,ctx.tenantId,ctx.memberId)
        const approved=decision==="approved"
        const funnelName=request.input.name
        const {outboxId}=await enqueueNotification(tx,{
          tenantId:ctx.tenantId,
          recipientMemberId:request.requester,
          actorMemberId:ctx.memberId,
          kind:"approval.decided",
          title:`New funnel ${decision}: ${funnelName}`,
          body:`${deciderName} ${decision} your new funnel request "${funnelName}".`,
          href:approved&&funnelId?`/funnel/${funnelId}`:`/approvals?tab=mine&kind=funnel_create&id=${id}`,
          entityType:"funnel_creation_request",
          entityId:id,
          sendEmail:true,
          emailSubject:`[${approved?"Approved":"Rejected"}] New funnel: ${funnelName}`,
          emailCtaLabel:approved&&funnelId?"View funnel":"View request",
          emailDetails:[
            {label:"Funnel",value:funnelName},
            {label:"Decision",value:approved?"Approved":"Rejected"},
            ...(reason?[{label:"Reason",value:reason}]:[]),
          ],
        })
        if (outboxId) outboxIds.push(outboxId)
      }
      return ctx.tenantId
    })
    scheduleOutboxDrain(tenantId,outboxIds)
    revalidatePath('/approvals')
    revalidatePath('/funnel')
  })
}

export async function updateOpportunity(
  id: string,
  input: Partial<OpportunityInput> & { opportunityFields?: OpportunityContainerUpdateInput }
): Promise<ActionResult> {
  return runAction(async () => {
  const linkedOpportunityId = await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, async (tx, ctx) => {
    const manageable = await manageableMemberIds(tx, ctx)
    const [existing] = await tx
      .select()
      .from(funnels)
      .where(and(eq(funnels.id, id), isNull(funnels.deletedAt)))
      .limit(1)
      .for("update")
    if (!existing) throw new Error("Funnel not found")
    if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, existing.ownerMemberId))
      throw new Error("FORBIDDEN: not permitted on this Funnel")
    // The container cascades its compatibility snapshots first; the explicit
    // Funnel patch below must remain final when both include project nature.
    if (input.opportunityFields && Object.keys(input.opportunityFields).length) {
      if (!existing.opportunityId) throw new Error("Funnel has no linked Opportunity")
      await updateOpportunityContainerInTransaction(tx, ctx, existing.opportunityId, input.opportunityFields)
    }
    const resolvedCurrency = await tenantCurrencyForRecord(
      tx,
      ctx.tenantId,
      input.currency,
      existing.currency
    )

    // The primary quotation freezes its currency at creation and is never
    // re-snapshotted, so a divergent opportunity currency would have the same
    // money reported under two currencies (and re-denominated with no FX in the
    // forecast/pipeline views). Reject a currency change while a differing,
    // non-deleted primary quotation exists.
    if (existing.primaryQuotationId) {
      const [pq] = await tx
        .select({ currency: quotations.currency })
        .from(quotations)
        .where(
          and(
            eq(quotations.id, existing.primaryQuotationId),
            isNull(quotations.deletedAt)
          )
        )
        .limit(1)
      assertCurrencyLock(resolvedCurrency, existing.currency, pq?.currency)
    }

    // Resolve the party list against the effective intercompany flag: a
    // non-intercompany deal clears it; an explicit `parties` array replaces it;
    // otherwise the existing parties are kept (but re-validated against the
    // possibly-changed basis/allow-list).
    // Intercompany billing belongs to the finance plugin — force it off (and
    // clear any parties) when that plugin is disabled.
    const effectiveInterco = false
    const nextEstimated =
      input.estimatedAmount === undefined
        ? existing.estimatedAmount
        : normalizeMoneyInput(input.estimatedAmount, "Estimated funnel amount")
    assertRecognizedPercent(input.recognizedPercent)
    const dealBasis = Number(existing.amount ?? nextEstimated ?? 0)
    const expectedCloseDate =
      input.expectedCloseDate === undefined
        ? undefined
        : normalizeDateInput(input.expectedCloseDate, "Expected close date")
    const projectYear =
      input.projectYear === undefined
        ? undefined
        : normalizeYearInput(input.projectYear, "Project / license year")
    const customFieldDefs = await loadCustomFunnelFieldDefs(tx, ctx.tenantId)
    const customFields =
      input.customFields === undefined
        ? existing.customFields
        : normalizeOpportunityCustomFields(input.customFields, customFieldDefs)

    const ppvvcInput = normalizePpvvcPatch({
      pain: input.pain,
      power: input.power,
      vision: input.vision,
      value: input.value,
      control: input.control,
    })
    const hasPpvvcInput = Object.keys(ppvvcInput).length > 0

    let partyInputs: PartyInput[] | null = input.parties ?? null
    if (effectiveInterco && input.parties === undefined) {
      partyInputs = (await loadPartiesByOpportunity(tx, [id])).get(id) ?? []
    }
    const parties = await resolvePartyList(
      tx,
      ctx,
      effectiveInterco,
      partyInputs,
      dealBasis
    )

    // Multi-party interco split (see createOpportunity): recognizedPercent is
    // derived as the remainder after every party's share. Cleared/manual when
    // no longer intercompany.
    const recognizedPercentValue = parties.length
      ? (() => {
          const p = deriveOriginRecognizedPercent(
            dealBasis,
            parties.map((pt) => ({
              shareType: pt.shareType,
              shareValue: Number(pt.shareValue),
            }))
          )
          return p != null ? String(p) : existing.recognizedPercent
        })()
      : input.recognizedPercent === undefined
        ? existing.recognizedPercent
        : input.recognizedPercent || null

    if (input.accountId !== undefined && input.accountId !== existing.accountId) {
      throw new Error("End customer cannot be changed on a Funnel directly. Use Reassign End User Account on the parent Opportunity.")
    }
    const nextAccountId = existing.accountId
    const [accountOwner] = await tx
      .select({ ownerMemberId: accounts.ownerMemberId, accountType: accounts.accountType })
      .from(accounts)
      .where(and(eq(accounts.id, nextAccountId), isNull(accounts.deletedAt)))
      .limit(1)
      .for("share")
    if (!accountOwner) throw new Error("Account not found")
    if (!accountOwner.ownerMemberId && !existing.ownerMemberId) {
      throw new Error("Assign an account owner before updating a Funnel.")
    }
    if (
      !canManageAllRecords(ctx) &&
      !ownsOrManages(manageable, existing.ownerMemberId) &&
      !(accountOwner.accountType !== "reseller" && ownsOrManages(manageable, accountOwner.ownerMemberId))
    ) {
      throw new Error("FORBIDDEN: not permitted on this account")
    }

    if (input.projectNatures !== undefined || input.projectNatureCode !== undefined) {
      const nature = pickNature(input)
      if (nature.projectNatureCode || nature.projectNatures?.length || existing.projectNatureCode || existing.projectNatures?.length) await assertConfiguredFunnelNature(tx, ctx.tenantId, nature.projectNatures?.length ? nature.projectNatures : nature.projectNatureCode ? [nature.projectNatureCode] : [])
    }
    const updated = {
      name: input.name ?? existing.name,
      accountId: nextAccountId,
      primaryPersonId:
        input.primaryPersonId === undefined
          ? existing.primaryPersonId
          : input.primaryPersonId || null,
      ownerMemberId: existing.ownerMemberId ?? accountOwner.ownerMemberId!,
      // amount is quote-derived (never user-edited here).
      estimatedAmount: nextEstimated,
      recognizedPercent: recognizedPercentValue,
      description:
        input.description === undefined
          ? existing.description
          : input.description || null,
      projectYear:
        input.projectYear === undefined
          ? existing.projectYear
          : projectYear,
      awardDate:
        input.awardDate === undefined
          ? existing.awardDate
          : normalizeDateInput(input.awardDate, "Award date"),
      purchaseOrderNumber:
        input.purchaseOrderNumber === undefined
          ? existing.purchaseOrderNumber
          : input.purchaseOrderNumber || null,
      contract:
        input.contract === undefined ? existing.contract : input.contract || null,
      isIntercompany: effectiveInterco,
      currency: resolvedCurrency,
      projectNatures:
        input.projectNatures === undefined
          ? existing.projectNatures
          : input.projectNatures && input.projectNatures.length
            ? input.projectNatures
            : null,
      customFields:
        input.customFields === undefined
          ? existing.customFields
          : customFields,
      projectNatureCode:
        input.projectNatures !== undefined
          ? input.projectNatures?.[0] ?? null
          : input.projectNatureCode === undefined
            ? existing.projectNatureCode
            : input.projectNatureCode || null,
      expectedCloseDate:
        input.expectedCloseDate === undefined
          ? existing.expectedCloseDate
          : expectedCloseDate,
      procurementStage:
        input.procurementStage === undefined
          ? existing.procurementStage
          : input.procurementStage || null,
      negotiationDone: input.negotiationDone ?? existing.negotiationDone,
      negotiationDate:
        input.negotiationDate === undefined
          ? existing.negotiationDate
          : input.negotiationDate || null,
      expectedInvoiceMonth:
        input.expectedInvoiceMonth === undefined
          ? existing.expectedInvoiceMonth
          : input.expectedInvoiceMonth || null,
      expectedInvoiceYear:
        input.expectedInvoiceYear === undefined
          ? existing.expectedInvoiceYear
          : input.expectedInvoiceYear ?? null,
      updatedAt: new Date(),
    }

    const syncedPpvvc = hasPpvvcInput
      ? await updateFunnelPpvvc(tx, {
          funnelId: id,
          tenantId: ctx.tenantId,
          values: ppvvcInput,
          actorId: ctx.userId,
        })
      : null
    if (syncedPpvvc) await recordPpvvcSyncChanges(tx, ctx, syncedPpvvc)

    await tx.update(funnels).set(updated).where(eq(funnels.id, id))

    // estimatedAmount may have changed → refresh the parent container's rollup.
    await recomputeOpportunityTotal(tx, ctx.tenantId, existing.opportunityId)

    if ((await getEntitledModuleMap()).finance) {
      await saveParties(tx, id, parties, resolvedCurrency)
    }

    await recordChanges(tx, ctx, {
      entityType: "opportunity",
      registryKey: "funnel",
      entityId: id,
      before: existing,
      after: {
        ...existing,
        ...updated,
      },
      subject: "Funnel updated",
    })
    // Re-publish (or retract, if interco was switched off) the partner mirror.
    if ((await getEntitledModuleMap()).finance) {
      const { syncIntercompanyMirror } = await import(
        "@/server/services/intercompany"
      )
      await syncIntercompanyMirror(tx, id)
    }
    return existing.opportunityId
  })
  if (linkedOpportunityId && input.opportunityFields) revalidatePath(`/opportunities/${linkedOpportunityId}`)
  revalidatePath("/funnel")
  revalidatePath(`/funnel/${id}`)
  })
}

/** All persons with their accountId, for client-side filtering in the form. */
export async function listPersonsWithAccount(): Promise<
  { id: string; name: string; accountId: string; designation: string | null; department: string | null }[]
> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const rows = await tx
      .select({
        id: persons.id,
        firstName: persons.firstName,
        lastName: persons.lastName,
        accountId: persons.accountId,
        designation: persons.title,
        department: persons.department,
      })
      .from(persons)
      .innerJoin(accounts, eq(persons.accountId, accounts.id))
      .where(
        and(
          isNull(persons.deletedAt),
          accountReadScope(visible)
        )
      )
      .orderBy(asc(persons.firstName))
    return rows.map((p) => ({
      id: p.id,
      name: [p.firstName, p.lastName].filter(Boolean).join(" "),
      accountId: p.accountId,
      designation: p.designation ?? null,
      department: p.department ?? null,
    }))
  })
}

export type OpportunityProjectRow = {
  id: string
  projectCode: string
  name: string
  status: string
}

/** Delivery projects created from this opportunity (non-deleted). */
export async function listOpportunityProjects(
  funnelId: string
): Promise<OpportunityProjectRow[]> {
  if (!(await getEntitledModuleMap()).projects) return []
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    if (!ctx.can(PERMISSIONS.PROJECT_VIEW)) return []
    const visible = await visibleMemberIds(tx, ctx)
    const [source] = await tx.select({ accountId: funnels.accountId, projectCode: funnels.projectCode, ownerMemberId: funnels.ownerMemberId }).from(funnels)
      .where(and(eq(funnels.id, funnelId), isNull(funnels.deletedAt), activeProjectCodeFunnel())).limit(1)
    if (!source || !ownsOrManages(visible, source.ownerMemberId)) return []
    return tx
      .select({
        id: projects.id,
        projectCode: projects.projectCode,
        name: projects.name,
        status: projects.status,
      })
      .from(projects)
      .where(
        and(
          or(eq(projects.funnelId, funnelId), source.projectCode ? eq(projects.projectCode, source.projectCode) : undefined),
          eq(projects.accountId, source.accountId),
          isNull(projects.deletedAt),
          ownerScope(projects.ownerMemberId, visible)
        )
      )
      .orderBy(desc(projects.createdAt))
  })
}

export type OpportunityProductRow = FunnelProductRow

/**
 * Reads the funnel's persistent Opportunity Products (`opportunity_products`).
 * Editable directly before a primary quotation is chosen, and synced ex-tax
 * from the primary quotation once one is selected.
 */
export async function listOpportunityProducts(
  funnelId: string
): Promise<OpportunityProductRow[]> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const [opp] = await tx
      .select({ ownerMemberId: funnels.ownerMemberId })
      .from(funnels)
      .where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
      .limit(1)
    if (!opp) return []
    const visible = await visibleMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, opp.ownerMemberId)) {
      return []
    }
    return listFunnelProducts(tx, ctx, funnelId)
  })
}

export async function saveFunnelProductsAction(
  funnelId: string,
  rows: FunnelProductInput[],
  opts?: { autoUnlock?: boolean }
): Promise<ActionResult<OpportunityProductRow[]>> {
  return runAction(async () => {
    const saved = await withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => {
      if (!ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE) && !ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)) {
        throw new Error("FORBIDDEN: not permitted to manage Deal Scope")
      }
      return saveFunnelProducts(tx, ctx, funnelId, rows, opts)
    })
    revalidatePath("/funnel")
    revalidatePath(`/funnel/${funnelId}`)
    revalidatePath("/quotations")
    if (opts?.autoUnlock) revalidatePath("/payment-milestones")
    return saved
  })
}

export async function setFunnelDealScopeModeAction(
  funnelId: string,
  mode: "synced" | "independent"
): Promise<ActionResult<{ dealScopeMode: "synced" | "independent" }>> {
  return runAction(async () => {
    const updated = await withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => {
      if (!ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE) && !ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)) {
        throw new Error("FORBIDDEN: not permitted to manage Deal Scope")
      }
      return setFunnelDealScopeMode(tx, ctx, funnelId, mode)
    })
    revalidatePath("/funnel")
    revalidatePath(`/funnel/${funnelId}`)
    revalidatePath("/payment-milestones")
    revalidatePath("/quotations")
    return updated
  })
}

export async function listFunnelAccountFamily(
  funnelId: string
): Promise<AccountFamilyMember[]> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const [opp] = await tx
      .select({ accountId: funnels.accountId })
      .from(funnels)
      .where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
      .limit(1)
    if (!opp) return []
    const family = await getAccountFamily(tx, ctx.tenantId, opp.accountId)
    return family?.allAccounts ?? []
  })
}

/** Advance an opportunity's stage. Routes through approval if gated. */
export async function advanceStageAction(input: {
  funnelId: string
  targetStageId: string
  reason?: string
  customFields?: Record<string, string>
  skipPpvvc?: boolean
  projectCodeChoice?: ProjectCodeChoice
  billingSchedule?: BillingScheduleInput[]
}): Promise<ActionResult<{ moved: boolean; approvalRequestId?: string }>> {
  return runAction(async () => {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.STAGE_ADVANCE)
  await runInTenant(ctx.tenantId, async (tx) => {
    const manageable = await manageableMemberIds(tx, ctx)
    const [opp] = await tx
      .select({ ownerMemberId: funnels.ownerMemberId, primaryQuotationId: funnels.primaryQuotationId })
      .from(funnels)
      .where(
        and(
          eq(funnels.id, input.funnelId),
          isNull(funnels.deletedAt)
        )
      )
      .limit(1)
    if (!opp) throw new Error("Funnel not found")
    if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, opp.ownerMemberId))
      throw new Error("FORBIDDEN: not permitted on this Funnel")
    // JIE-113: closing a Funnel that has a live Primary quotation goes through
    // Mark as Won (same checks; the quotation and the Funnel move together).
    if (opp.primaryQuotationId) {
      const [target] = await tx.select({ kind: pipelineStages.kind }).from(pipelineStages).where(eq(pipelineStages.id, input.targetStageId)).limit(1)
      if (target?.kind === "WON") {
        const [primary] = await tx
          .select({ quoteNumber: quotations.quoteNumber, status: quotations.status })
          .from(quotations)
          .where(and(eq(quotations.id, opp.primaryQuotationId), eq(quotations.funnelId, input.funnelId), isNull(quotations.deletedAt)))
          .limit(1)
        if (primary && closedWonRoute({ targetKind: "WON", primaryQuotationStatus: primary.status, hasQuotations: true }) === "mark_won")
          throw new Error(wonStageMoveBlockedMessage(primary.quoteNumber))
      }
    }
  })
  const result = await requestStageAdvance(ctx, input)
  revalidatePath("/funnel")
  revalidatePath(`/funnel/${input.funnelId}`)
  return result
  })
}

export type ManagerStageNotice = { id: string; funnelId: string; name: string; previous: string | null; current: string; changedBy: string | null; changedAt: string }

/** Forward moves that skipped approval but notify the reporting manager. */
export async function listManagerStageNotices(): Promise<ManagerStageNotice[]> {
  const ctx = await requireContext()
  if (!ctx.memberId || !ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE)) return []
  return runInTenant(ctx.tenantId, async tx => Array.from(await tx.execute<ManagerStageNotice>(sql`
    select h.id, f.id as "funnelId", f.name, a.name as previous, b.name as current, u.name as "changedBy",
      to_char(h.changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "changedAt"
    from funnel_stage_history h join funnels f on f.id=h.funnel_id and f.deleted_at is null
    left join pipeline_stages a on a.id=h.from_stage_id join pipeline_stages b on b.id=h.to_stage_id
    left join member m on m.id=h.changed_by_member_id left join "user" u on u.id=m.user_id
    where h.tenant_id=${ctx.tenantId} and h.notified_manager_id=${ctx.memberId}
      and h.changed_at > now() - interval '30 days'
    order by h.changed_at desc limit 50
  `)))
}

/** Whether the current member's gated stage moves apply directly (an approver with no superior). Read-only. */
export async function canMoveStageDirectly(): Promise<boolean> {
  const ctx = await requireContext()
  if (!ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE)) return false
  return runInTenant(ctx.tenantId, async tx => (await resolveApprovalRoute(tx, ctx, PERMISSIONS.STAGE_ADVANCE_APPROVE)).direct).catch(() => false)
}
