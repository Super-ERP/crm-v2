import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import { visibleProjectCode, displayedFunnelProjectCode } from "@/server/services/project-code-visibility"
import { isProjectCodeActive } from "@/lib/project-code-policy"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { expectedCloseYearFilter } from "@/server/services/funnel-filters"
import type { RecordListQuery } from "@/lib/record-list-query"
import type { Tx, ServerContext } from "@/lib/actions"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { PERMISSIONS } from "@/lib/permissions"
import { visibleMemberIds, ownerScope, accountReadScope, ownsOrManages } from "@/lib/access-scope"
import { findManagerApprover } from "@/server/services/approval-routing"
import {
  accounts,
  persons,
  pipelines,
  pipelineStages,
  funnels,
  opportunities,
  quotations,
  member,
  user,
  organization,
  funnelStageHistory,
  stageApprovalRequests,
  intercompanyDeals,
  intercompanyDealParties,
  intercompanyDealResponses,
} from "@/db/schema"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import type { PagingOpts, ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// funnels — funnel/staged-deal rows (apps/web/app/(app)/funnel/actions.ts)
// ---------------------------------------------------------------------------

export type PartyInput = {
  partnerEntityId: string
  shareType: "percent" | "amount"
  shareValue: string
  currency?: string | null
  manualFxRate?: string | null
}

export type PartyRow = PartyInput & { partnerName: string }

/**
 * Live-resolved party rows for a set of funnels, grouped by funnelId. Entity
 * names resolve LIVE (`organization` is deliberately RLS-excluded, so this
 * sibling-entity join is allowed) so a rename in Settings propagates to every
 * deal that references it. Shared with funnel/actions.ts's mutation actions
 * (createOpportunity/updateOpportunity), which import it from here.
 */
export async function loadPartiesByOpportunity(
  tx: Tx,
  opportunityIds: string[]
): Promise<Map<string, PartyRow[]>> {
  const byOpp = new Map<string, PartyRow[]>()
  if (opportunityIds.length === 0) return byOpp
  const rows = await tx
    .select({
      funnelId: intercompanyDealParties.funnelId,
      partnerEntityId: intercompanyDealParties.partnerEntityId,
      partnerName: organization.name,
      shareType: intercompanyDealParties.shareType,
      shareValue: intercompanyDealParties.shareValue,
      currency: intercompanyDealParties.currency,
      manualFxRate: intercompanyDealParties.manualFxRate,
    })
    .from(intercompanyDealParties)
    .innerJoin(organization, eq(intercompanyDealParties.partnerEntityId, organization.id))
    .where(inArray(intercompanyDealParties.funnelId, opportunityIds))
    .orderBy(asc(intercompanyDealParties.sortOrder))
  for (const r of rows) {
    const list = byOpp.get(r.funnelId) ?? []
    list.push({
      partnerEntityId: r.partnerEntityId,
      partnerName: r.partnerName,
      shareType: r.shareType,
      shareValue: r.shareValue,
      currency: r.currency,
      manualFxRate: r.manualFxRate,
    })
    byOpp.set(r.funnelId, list)
  }
  return byOpp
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
  amount: string | null
  estimatedAmount: string | null
  recognizedPercent: string | null
  description: string | null
  projectYear: number | null
  isIntercompany: boolean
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
  projectNatureCode: string | null
  projectNatures: string[] | null
  pain: string | null
  power: string | null
  vision: string | null
  value: string | null
  control: string | null
  customFields: Record<string, string> | null
  hasPendingStageApproval?: boolean
  createdAt?: Date
  updatedAt?: Date
}

export async function funnelsList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query, stageId }: PagingOpts & { query?: RecordListQuery; stageId?: string }
): Promise<ReadResult<OpportunityListRow> & { valueTotalsByCurrency: Array<{ currency: string; total: string }> }> {
  const financeEnabled = (await getEntitledModuleMap()).finance
  const accountOwnerMember = alias(member, "funnel_account_owner_member")
  const accountOwnerUser = alias(user, "funnel_account_owner_user")
  const visible = await visibleMemberIds(tx, ctx)
  const displayedCode = displayedFunnelProjectCode(visible)
  const crossDealCode = visibleProjectCode(funnels.crossDealProjectCode)
  const search = query?.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
  const validStatuses = ["open", "won", "lost", "on_hold"] as const
  const statuses = query?.selections.status?.filter((value): value is (typeof validStatuses)[number] => validStatuses.includes(value as (typeof validStatuses)[number]))
  const relatedFields = await relatedQueryRegistry(tx, ctx, "funnel", query?.filterTree, query?.sorting)
  const tableFieldColumns = {
    id: funnels.name,
    accountId: funnels.accountId,
    projectCode: displayedCode,
    crossDealProjectCode: crossDealCode,
    opportunityId: funnels.opportunityId,
    accountOwnerMemberId: accounts.ownerMemberId,
    ownerMemberId: funnels.ownerMemberId,
    amount: sql`coalesce(${funnels.amount},${funnels.estimatedAmount})`,
    awardDate: funnels.awardDate,
    expectedCloseDate: funnels.expectedCloseDate,
    stageId: funnels.currentStageId,
    status: funnels.status,
  }
  const where = and(
    recordFilterRelated("funnel", query?.filterTree, tableFieldColumns, relatedFields, {
      currency: funnels.currency,
      dateOnly: ["expectedCloseDate", "awardDate"],
      relationNames: {
        accountId: accounts.name,
        opportunityId: opportunities.name,
        accountOwnerMemberId: accountOwnerUser.name,
        ownerMemberId: user.name,
      },
    }),
    isNull(funnels.deletedAt), ownerScope(funnels.ownerMemberId, visible),
    isNull(opportunities.deletedAt),
    search
      ? or(
          ilike(funnels.name, search),
          ilike(accounts.name, search),
          ilike(opportunities.name, search),
          ilike(opportunities.code, search),
          ilike(sql`coalesce(${displayedCode}, '')`, search),
          ilike(sql`coalesce(${crossDealCode}, '')`, search),
          ilike(funnels.purchaseOrderNumber, search),
          ilike(user.name, search),
          ilike(accountOwnerUser.name, search)
        )
      : undefined,
    query?.selections.accountId?.length ? inArray(funnels.accountId, query.selections.accountId) : undefined,
    query?.selections.opportunityId?.length ? inArray(funnels.opportunityId, query.selections.opportunityId) : undefined,
    query?.selections.id?.length ? inArray(funnels.id, query.selections.id) : undefined,
    query?.selections.accountOwnerMemberId?.length ? inArray(accounts.ownerMemberId, query.selections.accountOwnerMemberId) : undefined,
    query?.selections.ownerMemberId?.length ? inArray(funnels.ownerMemberId, query.selections.ownerMemberId) : undefined,
    query?.selections.stageId?.length ? inArray(funnels.currentStageId, query.selections.stageId) : undefined,
    expectedCloseYearFilter(funnels.expectedCloseDate, query?.selections.expectedCloseDate),
    expectedCloseYearFilter(funnels.awardDate, query?.selections.awardDate),
    statuses?.length ? inArray(funnels.status, statuses) : undefined,
    stageId ? eq(funnels.currentStageId, stageId) : undefined
  )
  const sortColumns = {
    ...relationshipSortColumns(relatedFields),
    ...tableFieldColumns,
    id: funnels.name,
    accountId: accounts.name,
    projectCode: displayedCode,
    opportunityId: opportunities.name,
    accountOwnerMemberId: accountOwnerUser.name,
    stageId: pipelineStages.name,
    amount: sql`coalesce(${funnels.amount}, ${funnels.estimatedAmount})`,
    awardDate: funnels.awardDate,
    expectedCloseDate: funnels.expectedCloseDate,
    ownerMemberId: user.name,
    status: funnels.status,
    createdAt: funnels.createdAt,
    updatedAt: funnels.updatedAt,
  }
  const effectiveTimelineDate = sql`coalesce(${funnels.awardDate}, ${funnels.expectedCloseDate}, ${funnels.actualCloseDate})`
  const defaultTimelineOrder: SQL[] = [
    sql`${effectiveTimelineDate} DESC NULLS LAST`,
    desc(funnels.updatedAt),
    desc(funnels.createdAt),
  ]
  const explicitSorting = query?.sorting?.length ? query.sorting : query?.sort ? [query.sort] : []
  if (explicitSorting.length > 5) throw new Error("Use at most five sort fields.")
  const orderExprs: SQL[] = explicitSorting.length
    ? explicitSorting.map((s) => {
        if (s.id === "awardDate") {
          return s.desc
            ? sql`${funnels.awardDate} DESC NULLS LAST`
            : sql`${funnels.awardDate} ASC NULLS LAST`
        }
        if (s.id === "expectedCloseDate") {
          return s.desc
            ? sql`${funnels.expectedCloseDate} DESC NULLS LAST`
            : sql`${funnels.expectedCloseDate} ASC NULLS LAST`
        }
        if (s.id === "projectCode") {
          return s.desc
            ? sql`${displayedCode} DESC NULLS LAST`
            : sql`${displayedCode} ASC NULLS LAST`
        }
        if (s.id === "amount") {
          return s.desc
            ? sql`coalesce(${funnels.amount}, ${funnels.estimatedAmount}) DESC NULLS LAST`
            : sql`coalesce(${funnels.amount}, ${funnels.estimatedAmount}) ASC NULLS LAST`
        }
        return recordSort([s], sortColumns, defaultTimelineOrder[0], "funnel")[0]
      })
    : defaultTimelineOrder
  const [rows, totalRows] = await Promise.all([
    tx
      .select({
        id: funnels.id,
        opportunityId: funnels.opportunityId,
        name: funnels.name,
        projectCode: displayedCode,
        crossDealProjectCode: crossDealCode,
        accountId: funnels.accountId,
        accountName: accounts.name,
        accountCanView: sql<boolean>`${ctx.can(PERMISSIONS.ACCOUNT_VIEW)} and ${accounts.deletedAt} is null and (${accountReadScope(visible) ?? sql`true`})`,
        opportunityCanView: sql<boolean>`${ctx.can(PERMISSIONS.OPPORTUNITY_VIEW)} and ${opportunities.deletedAt} is null and (${ownerScope(opportunities.ownerMemberId, visible) ?? sql`true`})`,
        accountOwnerMemberId: accounts.ownerMemberId,
        accountOwnerName: accountOwnerUser.name,
        opportunityName: opportunities.name,
        opportunityCode: opportunities.code,
        amount: funnels.amount,
        estimatedAmount: funnels.estimatedAmount,
        recognizedPercent: funnels.recognizedPercent,
        description: funnels.description,
        projectYear: funnels.projectYear,
        isIntercompany: funnels.isIntercompany,
        currency: funnels.currency,
        status: funnels.status,
        awardDate: funnels.awardDate,
        expectedCloseDate: funnels.expectedCloseDate,
        actualCloseDate: funnels.actualCloseDate,
        ownerMemberId: funnels.ownerMemberId,
        ownerName: user.name,
        stageId: pipelineStages.id,
        stageName: pipelineStages.name,
        stageKind: pipelineStages.kind,
        stageProbability: pipelineStages.probability,
        stageSortOrder: pipelineStages.sortOrder,
        pipelineId: funnels.pipelineId,
        pipelineIsDefault: pipelines.isDefault,
        projectNatureCode: funnels.projectNatureCode,
        projectNatures: funnels.projectNatures,
        pain: opportunities.pain,
        power: opportunities.power,
        vision: opportunities.vision,
        value: opportunities.value,
        control: opportunities.control,
        customFields: funnels.customFields,
        hasPendingStageApproval: sql<boolean>`exists(select 1 from ${stageApprovalRequests} where ${stageApprovalRequests.tenantId} = ${ctx.tenantId} and ${stageApprovalRequests.funnelId} = ${funnels.id} and ${stageApprovalRequests.status} = 'pending')`,
        createdAt: funnels.createdAt,
        updatedAt: funnels.updatedAt,
      })
      .from(funnels)
      .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
      .innerJoin(accounts, eq(funnels.accountId, accounts.id))
      .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
      .innerJoin(pipelines, eq(funnels.pipelineId, pipelines.id))
      .leftJoin(member, eq(funnels.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .where(where)
      .orderBy(...orderExprs, ...(explicitSorting.length ? [desc(funnels.updatedAt)] : []), desc(funnels.id))
      .limit(limit)
      .offset(offset),
    tx
      .select({ currency: funnels.currency, count: sql<number>`count(*)::int`, valueTotal: sql<string>`coalesce(sum(coalesce(${funnels.amount}, ${funnels.estimatedAmount}, 0)), 0)::text` })
      .from(funnels)
      .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
      .innerJoin(accounts, eq(funnels.accountId, accounts.id))
      .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
      .innerJoin(pipelines, eq(funnels.pipelineId, pipelines.id))
      .leftJoin(member, eq(funnels.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .where(where).groupBy(funnels.currency).orderBy(asc(funnels.currency)),
  ])

  const partiesByOpp = financeEnabled
    ? await loadPartiesByOpportunity(
        tx,
        rows.map((r) => r.id)
      )
    : new Map<string, PartyRow[]>()
  return {
    rows: await enrichTableRows(tx, "funnel", rows.map((r) => ({ ...r, parties: partiesByOpp.get(r.id) ?? [] })), ctx.tenantId),
    total: totalRows.reduce((sum, row) => sum + Number(row.count), 0),
    valueTotalsByCurrency: totalRows.filter(row => row.currency).map(row => ({ currency: row.currency, total: row.valueTotal })),
  }
}

export async function funnelsFilterOptions(tx: Tx, ctx: ServerContext) {
  const visible = await visibleMemberIds(tx, ctx)
  const accountOwnerMember = alias(member, "funnel_filter_account_owner_member")
  const accountOwnerUser = alias(user, "funnel_filter_account_owner_user")
  const [row] = await tx.select({
    expectedCloseYears: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', extract(year from ${funnels.expectedCloseDate})::int::text, 'label', extract(year from ${funnels.expectedCloseDate})::int::text)) filter (where ${funnels.expectedCloseDate} is not null), '[]'::jsonb)`,
    awardYears: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', extract(year from ${funnels.awardDate})::int::text, 'label', extract(year from ${funnels.awardDate})::int::text)) filter (where ${funnels.awardDate} is not null), '[]'::jsonb)`,
    accounts: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${accounts.id}, 'label', ${accounts.name})), '[]'::jsonb)`,
    opportunities: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${opportunities.id}, 'label', concat_ws(' — ', nullif(${opportunities.code}, ''), ${opportunities.name}))), '[]'::jsonb)`,
    funnels: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${funnels.id}, 'label', ${funnels.name})), '[]'::jsonb)`,
    accountOwners: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${accounts.ownerMemberId}, 'label', coalesce(${accountOwnerUser.name}, 'Unknown'))) filter (where ${accounts.ownerMemberId} is not null), '[]'::jsonb)`,
    owners: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${funnels.ownerMemberId}, 'label', coalesce(${user.name}, 'Unknown'))) filter (where ${funnels.ownerMemberId} is not null), '[]'::jsonb)`,
    stages: sql<Array<{ value: string; label: string; sortOrder?: number }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${pipelineStages.id}, 'label', ${pipelineStages.name}, 'sortOrder', ${pipelineStages.sortOrder})), '[]'::jsonb)`,
  }).from(funnels)
    .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
    .innerJoin(accounts, eq(funnels.accountId, accounts.id))
    .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
    .leftJoin(member, eq(funnels.ownerMemberId, member.id))
    .leftJoin(user, eq(member.userId, user.id))
    .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
    .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
    .where(and(isNull(funnels.deletedAt), isNull(opportunities.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
  const sort = (options: Array<{ value: string; label: string }>) => options.sort((a, b) => a.label.localeCompare(b.label))
  return {
    expectedCloseYears: (row?.expectedCloseYears ?? []).sort((a, b) => Number(b.value) - Number(a.value)),
    awardYears: (row?.awardYears ?? []).sort((a, b) => Number(b.value) - Number(a.value)),
    accounts: sort(row?.accounts ?? []), opportunities: sort(row?.opportunities ?? []),
    funnels: sort(row?.funnels ?? []), accountOwners: sort(row?.accountOwners ?? []),
    owners: sort(row?.owners ?? []),
    stages: (row?.stages ?? [])
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.label.localeCompare(b.label))
      .map(({ value, label }) => ({ value, label })),
  }
}

export type OpportunityDetail = {
  parties: PartyRow[]
  partnerResponses: {
    partnerEntityId: string
    response: "accepted" | "declined"
    reason: string | null
    respondedAt: Date
  }[]
  opportunity: typeof funnels.$inferSelect
  accountName: string
  accountCurrency: string
  container: typeof opportunities.$inferSelect | null
  personName: string | null
  ownerName: string | null
  stage: typeof pipelineStages.$inferSelect
  funnelStagesList: (typeof pipelineStages.$inferSelect)[]
  quoteNumber: string | null
  amountFromQuote: boolean
  pendingApproval: {
    id: string
    targetStageName: string
    requesterMemberId: string
    requesterName: string | null
    reason: string
    canDecide: boolean
  } | null
  quotations: {
    id: string
    quoteNumber: string
    status: QuotationStatus
    netValue: string
    total: string
    currency: string
    taxInclusive: boolean
    bomVersion: number | null
    bomSupersededAt: Date | null
    bomSupersededById: string | null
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

export async function funnelsGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<OpportunityDetail | null> {
  const financeEnabled = (await getEntitledModuleMap()).finance
  const visible = await visibleMemberIds(tx, ctx)
  const [opp] = await tx
    .select()
    .from(funnels)
    .where(and(eq(funnels.id, id), isNull(funnels.deletedAt)))
    .limit(1)
  if (!opp) return null
  if (!ownsOrManages(visible, opp.ownerMemberId)) return null

  const [acct] = await tx
    .select({ name: accounts.name, currency: accounts.currency })
    .from(accounts)
    .where(eq(accounts.id, opp.accountId))
    .limit(1)

  // Parent Opportunity container (Salesforce-style — funnel belongs to one).
  const [container] = await tx
    .select()
    .from(opportunities)
    .where(and(eq(opportunities.id, opp.opportunityId), isNull(opportunities.deletedAt)))
    .limit(1)

  // The handling partners, live-resolved (see loadPartiesByOpportunity).
  const parties = financeEnabled
    ? (await loadPartiesByOpportunity(tx, [id])).get(id) ?? []
    : []

  // Each party's accept/decline on their slice of the assignment (written by
  // the partner tenant; readable here via the origin-side RLS policy on
  // responses). One intercompanyDeals mirror row per party.
  let partnerResponses: OpportunityDetail["partnerResponses"] = []
  if (financeEnabled && opp.isIntercompany) {
    const rows = await tx
      .select({
        partnerEntityId: intercompanyDeals.partnerTenantId,
        response: intercompanyDealResponses.response,
        reason: intercompanyDealResponses.reason,
        respondedAt: intercompanyDealResponses.respondedAt,
      })
      .from(intercompanyDeals)
      .innerJoin(
        intercompanyDealResponses,
        eq(intercompanyDealResponses.dealId, intercompanyDeals.id)
      )
      .where(eq(intercompanyDeals.funnelId, id))
    partnerResponses = rows
  }

  let personName: string | null = null
  if (opp.primaryPersonId) {
    const [p] = await tx
      .select({ firstName: persons.firstName, lastName: persons.lastName })
      .from(persons)
      .where(eq(persons.id, opp.primaryPersonId))
      .limit(1)
    if (p) personName = [p.firstName, p.lastName].filter(Boolean).join(" ")
  }

  const [owner] = await tx
    .select({ name: user.name })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.id, opp.ownerMemberId))
    .limit(1)

  const [stage] = await tx
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.id, opp.currentStageId))
    .limit(1)

  const quoteNumber: string | null = null
  const amountFromQuote = false

  const funnelStagesList = await tx
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, opp.pipelineId))
    .orderBy(asc(pipelineStages.sortOrder))

  const rawQuotes = await tx
    .select({
      id: quotations.id,
      quoteNumber: quotations.quoteNumber,
      status: quotations.status,
      total: quotations.total,
      netValue: sql<string>`${quotations.subtotal} - ${quotations.discountTotal}`,
      currency: quotations.currency,
      taxInclusive: quotations.taxInclusive,
      bomVersion: quotations.bomVersion,
      bomSupersededAt: quotations.bomSupersededAt,
      bomSupersededById: quotations.bomSupersededById,
      realisationKind: quotations.realisationKind,
      validUntil: quotations.validUntil,
      deletedAt: quotations.deletedAt,
    })
    .from(quotations)
    .where(eq(quotations.funnelId, id))
    .orderBy(desc(quotations.version))
  const liveQuoteIds = new Set(rawQuotes.filter((q) => !q.deletedAt).map((q) => q.id))
  const quotes = rawQuotes.map((q) => ({
    ...q,
    bomSupersededById: q.bomSupersededById && liveQuoteIds.has(q.bomSupersededById) ? q.bomSupersededById : null,
  }))

  const toStage = alias(pipelineStages, "to_stage")
  const historyRows = await tx
    .select({
      id: funnelStageHistory.id,
      toStageName: toStage.name,
      source: funnelStageHistory.source,
      probabilityAtChange: funnelStageHistory.probabilityAtChange,
      valueAtChange: funnelStageHistory.valueAtChange,
      changedAt: funnelStageHistory.changedAt,
      fromStageId: funnelStageHistory.fromStageId,
      changedByName: user.name,
    })
    .from(funnelStageHistory)
    .innerJoin(toStage, eq(funnelStageHistory.toStageId, toStage.id))
    .leftJoin(member, eq(funnelStageHistory.changedByMemberId, member.id))
    .leftJoin(user, eq(member.userId, user.id))
    .where(eq(funnelStageHistory.funnelId, id))
    .orderBy(desc(funnelStageHistory.changedAt))

  // Resolve fromStage names with a single lookup map.
  const stageNameById = new Map(funnelStagesList.map((s) => [s.id, s.name]))

  // A pending approval freezes the funnel CTA on the detail page so the
  // requester sees the in-flight state instead of a still-active Advance.
  const [pending] = await tx
    .select({
      id: stageApprovalRequests.id,
      targetStageId: stageApprovalRequests.targetStageId,
      requesterMemberId: stageApprovalRequests.requesterMemberId,
      approverMemberId: stageApprovalRequests.approverMemberId,
      reason: stageApprovalRequests.reason,
      wonQuotationId: stageApprovalRequests.wonQuotationId,
      requesterName: user.name,
    })
    .from(stageApprovalRequests)
    .leftJoin(member, eq(member.id, stageApprovalRequests.requesterMemberId))
    .leftJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(stageApprovalRequests.funnelId, id),
        eq(stageApprovalRequests.status, "pending")
      )
    )
    .limit(1)
  let canDecidePending = false
  if (pending && ctx.memberId !== pending.requesterMemberId) {
    if (ctx.isSuperadmin) {
      canDecidePending = true
    } else if (ctx.memberId && ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE)) {
      let liveApprover = await findManagerApprover(
        tx,
        pending.requesterMemberId,
        PERMISSIONS.STAGE_ADVANCE_APPROVE
      )
      if (!liveApprover && pending.approverMemberId === ctx.memberId) {
        liveApprover = pending.approverMemberId
      }
      if (!liveApprover && opp.ownerMemberId && opp.ownerMemberId !== pending.requesterMemberId) {
        const ownerManager = await findManagerApprover(
          tx,
          opp.ownerMemberId,
          PERMISSIONS.STAGE_ADVANCE_APPROVE
        )
        liveApprover =
          (ownerManager && ownerManager !== pending.requesterMemberId ? ownerManager : null) ??
          (opp.ownerMemberId === ctx.memberId ? opp.ownerMemberId : null)
      }
      canDecidePending = liveApprover === ctx.memberId
    }
  }
  const pendingApproval = pending
    ? {
        id: pending.id,
        targetStageName: stageNameById.get(pending.targetStageId) ?? "—",
        requesterMemberId: pending.requesterMemberId,
        requesterName: pending.requesterName ?? null,
        reason: pending.reason,
        canDecide: canDecidePending,
      }
    : null

  const history = historyRows.map((h) => ({
    id: h.id,
    fromStageName: h.fromStageId ? (stageNameById.get(h.fromStageId) ?? null) : null,
    toStageName: h.toStageName,
    source: h.source,
    probabilityAtChange: h.probabilityAtChange,
    valueAtChange: h.valueAtChange,
    changedAt: h.changedAt,
    changedByName: h.changedByName,
  }))

  return {
    opportunity: { ...opp, ...(!isProjectCodeActive({ stageCode: stage?.code, stageKind: stage?.kind, status: opp.status }) ? { projectCode: null, crossDealProjectCode: null } : {}) },
    accountName: acct?.name ?? "—",
    accountCurrency: acct?.currency ?? "MYR",
    container: container ? { ...container, projectCode: ownsOrManages(visible, container.ownerMemberId) && isProjectCodeActive({ stageCode: stage?.code, stageKind: stage?.kind, status: opp.status }) ? container.projectCode : null } : null,
    parties,
    partnerResponses,
    personName,
    ownerName: owner?.name ?? null,
    stage,
    funnelStagesList,
    quoteNumber,
    amountFromQuote,
    pendingApproval,
    quotations: quotes.map((q) => ({
      ...q,
      status: (q.status === "sent" ? "approved" : q.status) as import("@/lib/quotation-transitions").QuotationStatus,
    })),
    history,
  }
}
