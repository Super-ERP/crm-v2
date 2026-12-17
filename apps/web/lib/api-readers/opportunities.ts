import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import { activeProjectCodeFunnel, visibleProjectCode, displayedFunnelProjectCode } from "@/server/services/project-code-visibility"
import { isProjectCodeActive } from "@/lib/project-code-policy"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { RecordListQuery } from "@/lib/record-list-query"
import type { Tx, ServerContext } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { visibleMemberIds, ownerScope, accountReadScope, ownsOrManages } from "@/lib/access-scope"
import {
  accounts,
  persons,
  pipelineStages,
  funnels,
  opportunities,
  opportunityProducts,
  quotations,
  member,
  user,
} from "@/db/schema"
import { countOf, type PagingOpts, type ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// opportunities — Opportunity containers (apps/web/app/(app)/opportunities/actions.ts)
// ---------------------------------------------------------------------------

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

export async function opportunitiesList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query }: PagingOpts & { query?: RecordListQuery }
): Promise<ReadResult<OpportunityContainerRow>> {
  const visible = await visibleMemberIds(tx, ctx)
  const accountOwnerMember = alias(member, "opportunity_account_owner_member")
  const accountOwnerUser = alias(user, "opportunity_account_owner_user")
  const relatedFields = await relatedQueryRegistry(tx, ctx, "opportunities", query?.filterTree, query?.sorting)
  const tableFieldColumns = { name: opportunities.name, accountId: opportunities.accountId, accountOwnerMemberId: accounts.ownerMemberId, totalEstimatedFunnelAmount: opportunities.totalEstimatedFunnelAmount, funnelCount: sql`(select count(*) from ${funnels} where ${funnels.opportunityId}=${opportunities.id} and ${funnels.deletedAt} is null and ${ownerScope(funnels.ownerMemberId, visible) ?? sql`true`})`, projectCodes: sql`ARRAY(select distinct ${displayedFunnelProjectCode(visible)} from ${funnels} where ${funnels.opportunityId}=${opportunities.id} and ${funnels.deletedAt} is null and ${ownerScope(funnels.ownerMemberId, visible) ?? sql`true`})`, crossDealProjectCodes: sql`ARRAY(select distinct ${visibleProjectCode(funnels.crossDealProjectCode)} from ${funnels} where ${funnels.opportunityId}=${opportunities.id} and ${funnels.deletedAt} is null and ${ownerScope(funnels.ownerMemberId, visible) ?? sql`true`})` }
  const where = and(
    recordFilterRelated("opportunities", query?.filterTree, tableFieldColumns, relatedFields, { currency: opportunities.currency, moneyBuckets: { totalEstimatedFunnelAmount: opportunities.estimatedTotalsByCurrency }, arrays: ['projectCodes', 'crossDealProjectCodes'], relationNames: { accountId: accounts.name, accountOwnerMemberId: accountOwnerUser.name } }),
    isNull(opportunities.deletedAt),
    ownerScope(opportunities.ownerMemberId, visible),
    query?.search ? or(
      ilike(opportunities.name, `%${query.search.replace(/[\\%_]/g, "\\$&")}%`),
      ilike(opportunities.code, `%${query.search.replace(/[\\%_]/g, "\\$&")}%`),
      ilike(accounts.name, `%${query.search.replace(/[\\%_]/g, "\\$&")}%`),
      ilike(accounts.code, `%${query.search.replace(/[\\%_]/g, "\\$&")}%`)
    ) : undefined,
    query?.selections.accountId?.length ? inArray(opportunities.accountId, query.selections.accountId) : undefined,
    query?.selections.accountOwnerMemberId?.length ? inArray(accounts.ownerMemberId, query.selections.accountOwnerMemberId) : undefined
  )
  const funnelCount = sql<number>`(select count(*) from ${funnels} where ${funnels.opportunityId} = ${opportunities.id} and ${funnels.deletedAt} is null and ${ownerScope(funnels.ownerMemberId, visible) ?? sql`true`})`
  const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns,
    name: opportunities.name,
    accountId: accounts.name,
    funnelCount,
    accountOwnerMemberId: accountOwnerUser.name,
  }
  const sortColumn = query?.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
  const ordering = sortColumn ? query?.sort?.desc ? desc(sortColumn) : asc(sortColumn) : desc(opportunities.createdAt)
  const [rows, totalRows] = await Promise.all([
    tx
      .select({
        id: opportunities.id,
        code: opportunities.code,
        name: opportunities.name,
        accountId: opportunities.accountId,
        accountName: accounts.name,
        accountCanView: sql<boolean>`${ctx.can(PERMISSIONS.ACCOUNT_VIEW)} and ${accounts.deletedAt} is null and (${accountReadScope(visible) ?? sql`true`})`,
        accountCode: accounts.code,
        accountOwnerMemberId: accounts.ownerMemberId,
        accountOwnerName: accountOwnerUser.name,
        totalEstimatedFunnelAmount: opportunities.totalEstimatedFunnelAmount,
        estimatedTotalsByCurrency: opportunities.estimatedTotalsByCurrency,
        currency: opportunities.currency,
        createdAt: opportunities.createdAt,
      })
      .from(opportunities)
      .innerJoin(accounts, eq(opportunities.accountId, accounts.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .where(where)
      .orderBy(...recordSort(query?.sorting, sortColumns, ordering, "opportunities"), desc(opportunities.id))
      .limit(limit)
      .offset(offset),
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(opportunities)
      .innerJoin(accounts, eq(opportunities.accountId, accounts.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .where(where),
  ])

  if (rows.length === 0) return { rows: await enrichTableRows(tx, "opportunities", [], ctx.tenantId), total: countOf(totalRows) }
  const counts = await tx
    .select({
      opportunityId: funnels.opportunityId,
      n: sql<number>`count(*)::int`,
      projectCodes: sql<string[]>`coalesce(array_agg(distinct ${displayedFunnelProjectCode(visible)}) filter (where ${displayedFunnelProjectCode(visible)} is not null), ARRAY[]::text[])`,
      crossDealProjectCodes: sql<string[]>`coalesce(array_agg(distinct ${funnels.crossDealProjectCode} order by ${funnels.crossDealProjectCode}) filter (where ${activeProjectCodeFunnel()} and ${funnels.crossDealProjectCode} is not null), ARRAY[]::text[])`,
    })
    .from(funnels)
    .innerJoin(opportunities, and(eq(opportunities.id, funnels.opportunityId), eq(opportunities.tenantId, funnels.tenantId), isNull(opportunities.deletedAt)))
    .where(
      and(isNull(funnels.deletedAt), ownerScope(funnels.ownerMemberId, visible), inArray(funnels.opportunityId, rows.map((r) => r.id)))
    )
    .groupBy(funnels.opportunityId)
  const countBy = new Map(counts.map((c) => [c.opportunityId, c]))
  return {
    rows: await enrichTableRows(tx, "opportunities", rows.map((r) => ({ ...r, funnelCount: countBy.get(r.id)?.n ?? 0, projectCodes: [...(countBy.get(r.id)?.projectCodes ?? [])].sort(), crossDealProjectCodes: countBy.get(r.id)?.crossDealProjectCodes ?? [] })), ctx.tenantId),
    total: countOf(totalRows),
  }
}

export async function opportunitiesFilterOptions(tx: Tx, ctx: ServerContext) {
  const visible = await visibleMemberIds(tx, ctx)
  const accountOwnerMember = alias(member, "opportunity_filter_owner_member")
  const accountOwnerUser = alias(user, "opportunity_filter_owner_user")
  const [row] = await tx.select({
    accounts: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${accounts.id}, 'label', concat_ws(' — ', nullif(${accounts.code}, ''), ${accounts.name}))), '[]'::jsonb)`,
    owners: sql<Array<{ value: string; label: string }>>`coalesce(jsonb_agg(distinct jsonb_build_object('value', ${accounts.ownerMemberId}, 'label', coalesce(${accountOwnerUser.name}, 'Unknown'))) filter (where ${accounts.ownerMemberId} is not null), '[]'::jsonb)`,
  }).from(opportunities)
    .innerJoin(accounts, eq(opportunities.accountId, accounts.id))
    .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
    .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
    .where(and(isNull(opportunities.deletedAt), ownerScope(opportunities.ownerMemberId, visible)))
  const sort = (options: Array<{ value: string; label: string }>) => options.sort((a, b) => a.label.localeCompare(b.label))
  return { accounts: sort(row?.accounts ?? []), owners: sort(row?.owners ?? []) }
}

export type OpportunityContainerDetail = {
  opportunity: typeof opportunities.$inferSelect
  accountId: string
  accountName: string
  accountCurrency: string
  ownerName: string | null
  accountOwnerName: string | null
  ownerContact: ContactRef | null
  powerSponsorContact: ContactRef | null
  funnels: {
    id: string
    name: string
    ownerMemberId?: string | null
    projectCode?: string | null
    crossDealProjectCode?: string | null
    stageName: string | null
    stageKind: string | null
    status: string
    amount: string | null
    estimatedAmount: string | null
    primaryQuotationId?: string | null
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

export async function opportunitiesGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<OpportunityContainerDetail | null> {
  const visible = await visibleMemberIds(tx, ctx)
  const [opp] = await tx
    .select()
    .from(opportunities)
    .where(and(eq(opportunities.id, id), isNull(opportunities.deletedAt)))
    .limit(1)
  if (!opp) return null
  if (!ownsOrManages(visible, opp.ownerMemberId)) return null

  const [acct] = await tx
    .select({ name: accounts.name, currency: accounts.currency, ownerMemberId: accounts.ownerMemberId })
    .from(accounts)
    .where(eq(accounts.id, opp.accountId))
    .limit(1)
  const [owner] = await tx
    .select({ name: user.name })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.id, opp.ownerMemberId))
    .limit(1)

  const [accountOwner] = acct?.ownerMemberId ? await tx.select({ name: user.name })
    .from(member).innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.id, acct.ownerMemberId)).limit(1) : []

  // Owner/Power Sponsor Contact — resolved with "Designation" (a Salesforce
  // formula field derived live from persons.title, never stored).
  async function resolveContact(personId: string | null): Promise<ContactRef | null> {
    if (!personId) return null
    const [p] = await tx
      .select({
        firstName: persons.firstName,
        lastName: persons.lastName,
        title: persons.title,
      })
      .from(persons)
      .where(eq(persons.id, personId))
      .limit(1)
    if (!p) return null
    return {
      id: personId,
      name: [p.firstName, p.lastName].filter(Boolean).join(" "),
      designation: p.title,
    }
  }
  const [ownerContact, powerSponsorContact] = await Promise.all([
    resolveContact(opp.ownerContactId),
    resolveContact(opp.powerSponsorContactId),
  ])

  const children = await tx
    .select({
      id: funnels.id,
      name: funnels.name,
      ownerMemberId: funnels.ownerMemberId,
      projectCode: displayedFunnelProjectCode(visible),
      crossDealProjectCode: visibleProjectCode(funnels.crossDealProjectCode),
      status: funnels.status,
      amount: funnels.amount,
      estimatedAmount: funnels.estimatedAmount,
      primaryQuotationId: funnels.primaryQuotationId,
      currency: funnels.currency,
      stageName: pipelineStages.name,
      stageKind: pipelineStages.kind,
      stageCode: pipelineStages.code,
    })
    .from(funnels)
    .innerJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
    .leftJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
    .where(and(eq(funnels.opportunityId, id), isNull(funnels.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
    .orderBy(sql`${funnels.expectedCloseDate} DESC NULLS LAST`, desc(funnels.updatedAt), desc(funnels.createdAt))

  const funnelIds = children.map((c) => c.id)
  const funnelName = new Map(children.map((c) => [c.id, c.name]))

  // Quotations + products roll up from ALL funnels under this opportunity.
  const quotes = funnelIds.length
    ? await tx
        .select({
          id: quotations.id,
          quoteNumber: quotations.quoteNumber,
          status: quotations.status,
          netValue: sql<string>`${quotations.subtotal} - ${quotations.discountTotal}`,
          total: quotations.total,
          currency: quotations.currency,
          funnelId: quotations.funnelId,
        })
        .from(quotations)
        .where(and(inArray(quotations.funnelId, funnelIds), isNull(quotations.deletedAt)))
        .orderBy(desc(quotations.createdAt))
    : []

  const prods = funnelIds.length
    ? await tx
        .select({
          id: opportunityProducts.id,
          productId: opportunityProducts.productId,
          description: opportunityProducts.description,
          quantity: opportunityProducts.quantity,
          unitPrice: opportunityProducts.unitPrice,
          currency: funnels.currency,
          productCategory: opportunityProducts.productCategory,
          funnelId: opportunityProducts.funnelId,
        })
        .from(opportunityProducts)
        .innerJoin(funnels, eq(opportunityProducts.funnelId, funnels.id))
        .where(inArray(opportunityProducts.funnelId, funnelIds))
        .orderBy(desc(opportunityProducts.createdAt))
    : []

  return {
    opportunity: { ...opp, projectCode: children.some(c => isProjectCodeActive({ stageCode: c.stageCode, stageKind: c.stageKind, status: c.status })) ? opp.projectCode : null },
    accountId: opp.accountId,
    accountName: acct?.name ?? "—",
    accountCurrency: acct?.currency ?? "MYR",
    ownerName: owner?.name ?? null,
    accountOwnerName: accountOwner?.name ?? null,
    ownerContact,
    powerSponsorContact,
    funnels: children,
    quotations: quotes.map((q) => ({
      ...q,
      funnelName: funnelName.get(q.funnelId) ?? "—",
    })),
    products: prods.map((p) => ({
      ...p,
      funnelName: funnelName.get(p.funnelId) ?? "—",
    })),
  }
}
