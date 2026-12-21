"use server"

import { getTableFields } from "@/lib/table-controls/registry"

import { revalidatePath } from "next/cache"
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm"
import { withTenant } from "@/lib/actions"
import { visibleMemberIds, ownerScope, ownsOrManages } from "@/lib/access-scope"
import { getAccountFamily, type AccountFamilyMember } from "@/server/services/account-family"
import { displayedFunnelProjectCode, visibleProjectCode } from "@/server/services/project-code-visibility"
import { recordFilter, recordSort } from "@/server/services/table-controls/record-filter"
import { PERMISSIONS } from "@/lib/permissions"
import { runAction, type ActionResult } from "@/lib/action-result"
import { opportunitiesList, opportunitiesGet, opportunitiesFilterOptions } from "@/lib/api-readers"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { funnels, opportunities, pipelineStages, quotations, quotationStatus } from "@/db/schema"
import { updateOpportunityContainerInTransaction, type OpportunityContainerUpdateInput } from "@/server/services/update-opportunity-container"
import {
  getOpportunityReassignImpact,
  reassignOpportunityAccount,
  type OpportunityReassignImpact,
  type ReassignOpportunityAccountResult,
} from "@/server/services/opportunity-account-reassign"

/** A resolved contact for display: name + derived "Designation" (persons.title). */
export type ContactRef = { id: string; name: string; designation: string | null }

export type OpportunityContainerRow = {
  projectCodes?: string[]
  crossDealProjectCodes?: string[]
  id: string
  code: string
  name: string
  accountId: string
  accountName: string
  accountCanView?: boolean
  accountCode: string | null
  accountOwnerMemberId: string | null
  accountOwnerName: string | null
  totalEstimatedFunnelAmount: string | null
  estimatedTotalsByCurrency: Array<{ currency: string; total: string }>
  funnelCount: number
  currency: string
  createdAt: Date
}

export async function listOpportunityPage(input: ServerTableQuery): Promise<{ rows: OpportunityContainerRow[]; total: number }> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => opportunitiesList(tx, ctx,
    normalizeRecordListQuery(input, ["name", "accountId", "funnelCount", "accountOwnerMemberId"], ["accountId", "accountOwnerMemberId"], getTableFields("opportunities"))))
}

export async function listOpportunityFilterOptions() {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => opportunitiesFilterOptions(tx, ctx))
}

export type OpportunityContainerDetail = {
  opportunity: typeof opportunities.$inferSelect
  accountId: string
  accountName: string
  accountCurrency: string
  ownerName: string | null
  accountOwnerName: string | null
  /** Opportunity Owner Contact, resolved with its derived Designation. */
  ownerContact: ContactRef | null
  /** Power Sponsor Contact, resolved with its derived Designation. */
  powerSponsorContact: ContactRef | null
  funnels: {
    projectCode?: string | null
    crossDealProjectCode?: string | null
    id: string
    name: string
    ownerMemberId?: string | null
    stageName: string | null
    stageKind: string | null
    status: string
    amount: string | null
    estimatedAmount: string | null
    currency: string
  }[]
  quotations: {
    id: string
    quoteNumber: string
    status: string
    netValue: string | null
    total: string | null
    currency: string
    funnelId: string
    funnelName: string
  }[]
  products: {
    id: string
    productId: string | null
    description: string | null
    quantity: string
    currency: string
    unitPrice: string
    productCategory: string | null
    funnelId: string
    funnelName: string
  }[]
}

/** One Opportunity container with its child funnels. */
export async function getOpportunity(
  id: string
): Promise<OpportunityContainerDetail | null> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => opportunitiesGet(tx, ctx, id))
}

export type OpportunityFunnelItem = OpportunityContainerDetail["funnels"][number]
export type OpportunityQuotationItem = OpportunityContainerDetail["quotations"][number]
export type OpportunityFunnelPageResult = { rows: OpportunityFunnelItem[]; total: number }
export type OpportunityQuotationPageResult = { rows: OpportunityQuotationItem[]; total: number }

const VALID_FUNNEL_STATUSES = ["open", "won", "lost", "on_hold"] as const
const VALID_QUOTATION_STATUSES = quotationStatus.enumValues

function escapeLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`
}

/** Server-paginated Funnels belonging to an Opportunity container. */
export async function listOpportunityFunnelPage(
  opportunityId: string,
  query: ServerTableQuery
): Promise<OpportunityFunnelPageResult> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [opp] = await tx
      .select({ id: opportunities.id, ownerMemberId: opportunities.ownerMemberId })
      .from(opportunities)
      .where(and(eq(opportunities.id, opportunityId), isNull(opportunities.deletedAt)))
      .limit(1)
    if (!opp || !ownsOrManages(visible, opp.ownerMemberId)) {
      return { rows: [], total: 0 }
    }
    const displayedCode = displayedFunnelProjectCode(visible)
    const crossDealCode = visibleProjectCode(funnels.crossDealProjectCode)
    const amountExpr = sql`coalesce(${funnels.amount}, ${funnels.estimatedAmount})`
    const tableFieldColumns = {
      name: funnels.name,
      projectCode: displayedCode,
      crossDealProjectCode: crossDealCode,
      stageName: pipelineStages.name,
      estimatedAmount: amountExpr,
    }
    const { limit, offset, query: normalized } = normalizeRecordListQuery(
      query,
      ["name", "projectCode", "crossDealProjectCode", "stageName", "estimatedAmount", "status", "updatedAt", "createdAt"],
      ["status"],
      getTableFields("opp-funnels", Object.keys(tableFieldColumns))
    )
    const pattern = normalized.search ? escapeLike(normalized.search) : null
    const statuses = normalized.selections.status?.filter(
      (v): v is (typeof VALID_FUNNEL_STATUSES)[number] =>
        (VALID_FUNNEL_STATUSES as readonly string[]).includes(v)
    )
    const where = and(
      recordFilter("opp-funnels", normalized.filterTree, tableFieldColumns, {
        currency: funnels.currency,
      }),
      eq(funnels.opportunityId, opportunityId),
      isNull(funnels.deletedAt),
      ownerScope(funnels.ownerMemberId, visible),
      pattern
        ? or(
            ilike(funnels.name, pattern),
            ilike(pipelineStages.name, pattern),
            ilike(sql`coalesce(${displayedCode}, '')`, pattern),
            ilike(sql`coalesce(${crossDealCode}, '')`, pattern)
          )
        : undefined,
      statuses?.length ? inArray(funnels.status, statuses) : undefined
    )
    const sortColumns = {
      ...tableFieldColumns,
      status: funnels.status,
      updatedAt: funnels.updatedAt,
      createdAt: funnels.createdAt,
    }
    const defaultOrder: SQL[] = [
      sql`${funnels.expectedCloseDate} DESC NULLS LAST`,
      desc(funnels.updatedAt),
      desc(funnels.createdAt),
    ]
    const explicitSorting = normalized.sorting ?? []
    const orderExprs: SQL[] = explicitSorting.length
      ? explicitSorting.map((s) =>
          s.id === "estimatedAmount"
            ? s.desc
              ? sql`${amountExpr} DESC NULLS LAST`
              : sql`${amountExpr} ASC NULLS LAST`
            : s.id === "projectCode"
              ? s.desc
                ? sql`${displayedCode} DESC NULLS LAST`
                : sql`${displayedCode} ASC NULLS LAST`
              : s.id === "crossDealProjectCode"
                ? s.desc
                  ? sql`${crossDealCode} DESC NULLS LAST`
                  : sql`${crossDealCode} ASC NULLS LAST`
                : recordSort([s], sortColumns, defaultOrder[0], "opp-funnels")[0]
        )
      : defaultOrder

    const [rows, totalRows] = await Promise.all([
      tx
        .select({
          id: funnels.id,
          name: funnels.name,
          ownerMemberId: funnels.ownerMemberId,
          projectCode: displayedCode,
          crossDealProjectCode: crossDealCode,
          stageName: pipelineStages.name,
          stageKind: pipelineStages.kind,
          status: funnels.status,
          amount: funnels.amount,
          estimatedAmount: funnels.estimatedAmount,
          currency: funnels.currency,
        })
        .from(funnels)
        .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
        .leftJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
        .where(where)
        .orderBy(...orderExprs, desc(funnels.id))
        .limit(limit)
        .offset(offset),
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(funnels)
        .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
        .leftJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
        .where(where),
    ])
    return {
      rows,
      total: Number(totalRows[0]?.count ?? 0),
    }
  })
}

/** Server-paginated Quotations rolled up from an Opportunity's visible funnels. */
export async function listOpportunityQuotationPage(
  opportunityId: string,
  query: ServerTableQuery
): Promise<OpportunityQuotationPageResult> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [opp] = await tx
      .select({ id: opportunities.id, ownerMemberId: opportunities.ownerMemberId })
      .from(opportunities)
      .where(and(eq(opportunities.id, opportunityId), isNull(opportunities.deletedAt)))
      .limit(1)
    if (!opp || !ownsOrManages(visible, opp.ownerMemberId)) {
      return { rows: [], total: 0 }
    }
    const netValueSql = sql<string>`${quotations.subtotal} - ${quotations.discountTotal}`
    const tableFieldColumns = {
      quoteNumber: quotations.quoteNumber,
      funnelName: funnels.name,
      status: quotations.status,
      subtotal: netValueSql,
      total: quotations.total,
    }
    const { limit, offset, query: normalized } = normalizeRecordListQuery(
      query,
      ["quoteNumber", "funnelName", "status", "subtotal", "total", "createdAt"],
      ["status"],
      getTableFields("opp-quotations", Object.keys(tableFieldColumns))
    )
    const pattern = normalized.search ? escapeLike(normalized.search) : null
    const statuses = normalized.selections.status?.filter(
      (v): v is (typeof VALID_QUOTATION_STATUSES)[number] =>
        (VALID_QUOTATION_STATUSES as readonly string[]).includes(v)
    )
    const where = and(
      recordFilter("opp-quotations", normalized.filterTree, tableFieldColumns, {
        currency: quotations.currency,
      }),
      eq(funnels.opportunityId, opportunityId),
      isNull(funnels.deletedAt),
      isNull(quotations.deletedAt),
      ownerScope(funnels.ownerMemberId, visible),
      pattern
        ? or(ilike(quotations.quoteNumber, pattern), ilike(funnels.name, pattern))
        : undefined,
      statuses?.length ? inArray(quotations.status, statuses) : undefined
    )
    const sortColumns = { ...tableFieldColumns, createdAt: quotations.createdAt }
    const orderExprs = recordSort(
      normalized.sorting,
      sortColumns,
      desc(quotations.createdAt),
      "opp-quotations"
    )
    const [rows, totalRows] = await Promise.all([
      tx
        .select({
          id: quotations.id,
          quoteNumber: quotations.quoteNumber,
          status: quotations.status,
          netValue: netValueSql,
          total: quotations.total,
          currency: quotations.currency,
          funnelId: quotations.funnelId,
          funnelName: funnels.name,
        })
        .from(quotations)
        .innerJoin(funnels, eq(quotations.funnelId, funnels.id))
        .where(where)
        .orderBy(...orderExprs, desc(quotations.id))
        .limit(limit)
        .offset(offset),
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(quotations)
        .innerJoin(funnels, eq(quotations.funnelId, funnels.id))
        .where(where),
    ])
    return {
      rows,
      total: Number(totalRows[0]?.count ?? 0),
    }
  })
}

export type { OpportunityContainerUpdateInput } from "@/server/services/update-opportunity-container"

/**
 * Update an Opportunity container. PPVVC + project nature cascade to every
 * non-deleted child funnel (they're the source of truth here, same as at
 * container-creation time) — everything else is container-only.
 */
export async function updateOpportunityContainer(
  id: string,
  input: OpportunityContainerUpdateInput
): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, async (tx, ctx) => {
      await updateOpportunityContainerInTransaction(tx, ctx, id, input)
    })
    revalidatePath(`/opportunities/${id}`)
  })
}

export async function listOpportunityAccountFamily(
  opportunityId: string
): Promise<AccountFamilyMember[]> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const [opp] = await tx
      .select({ accountId: opportunities.accountId })
      .from(opportunities)
      .where(and(eq(opportunities.id, opportunityId), eq(opportunities.tenantId, ctx.tenantId), isNull(opportunities.deletedAt)))
      .limit(1)
    if (!opp) return []
    const family = await getAccountFamily(tx, ctx.tenantId, opp.accountId)
    return family?.allAccounts ?? []
  })
}

export async function getOpportunityReassignImpactAction(
  opportunityId: string
): Promise<ActionResult<OpportunityReassignImpact>> {
  return runAction(async () => {
    return withTenant(PERMISSIONS.RECORDS_MANAGE_ALL, async (tx, ctx) =>
      getOpportunityReassignImpact(tx, ctx, opportunityId)
    )
  })
}

export async function reassignOpportunityAccountAction(input: {
  opportunityId: string
  targetAccountId: string
  reason: string
  preserveBillToOnQuotes?: boolean
  acknowledgeProjectCode?: boolean
}): Promise<ActionResult<ReassignOpportunityAccountResult>> {
  return runAction(async () => {
    const res = await withTenant(PERMISSIONS.RECORDS_MANAGE_ALL, async (tx, ctx) =>
      reassignOpportunityAccount(tx, ctx, input)
    )
    revalidatePath("/opportunities")
    revalidatePath(`/opportunities/${input.opportunityId}`)
    revalidatePath("/funnel")
    revalidatePath("/accounts")
    revalidatePath(`/accounts/${res.oldAccountId}`)
    revalidatePath(`/accounts/${res.newAccountId}`)
    revalidatePath("/quotations")
    return res
  })
}
