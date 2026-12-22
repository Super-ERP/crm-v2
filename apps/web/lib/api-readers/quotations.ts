import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import type { FilterGroup } from "@/lib/table-controls/types"
import { visibleProjectCode } from "@/server/services/project-code-visibility"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { Tx, ServerContext } from "@/lib/actions"
import { visibleMemberIds, ownerScope, ownsOrManages } from "@/lib/access-scope"
import { accounts, funnels, opportunities, quotations, quotationLineItems, member, user } from "@/db/schema"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import { countOf, type PagingOpts, type ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// quotations (apps/web/app/(app)/quotations/actions.ts)
// ---------------------------------------------------------------------------

export type QuotationRow = typeof quotations.$inferSelect
export type QuotationLineRow = typeof quotationLineItems.$inferSelect

export type QuotationListItem = QuotationRow & {
  projectCode?: string | null
  crossDealProjectCode?: string | null
  accountId: string | null
  accountName: string | null
  accountCode: string | null
  funnelAccountId?: string | null
  funnelAccountName?: string | null
  accountOwnerMemberId: string | null
  accountOwnerName: string | null
  funnelName: string | null
  opportunityId: string | null
  opportunityCode: string | null
  opportunityName: string | null
  lineItemCount: number
}

export type QuotationListQuery = {
  filterTree?: FilterGroup
  sorting?: { id: string; desc: boolean }[]
  search?: string
  accountIds?: string[]
  accountOwnerIds?: string[]
  opportunityIds?: string[]
  funnelIds?: string[]
  statuses?: QuotationStatus[]
  sort?: { id: string; desc: boolean }
}

export async function quotationsList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query }: PagingOpts & { query?: QuotationListQuery }
): Promise<ReadResult<QuotationListItem>> {
  const visible = await visibleMemberIds(tx, ctx)
  const accountOwnerMember = alias(member, "quotation_account_owner_member")
  const accountOwnerUser = alias(user, "quotation_account_owner_user")
  const funnelAccounts = alias(accounts, "quotation_funnel_account")
  const resolvedAccountIdSql = sql<string | null>`coalesce(${quotations.billToAccountId}, ${funnels.accountId})`
  const term = query?.search?.trim()
  const pattern = term ? `%${term.replace(/[\\%_]/g, "\\$&")}%` : null
  const relatedFields = await relatedQueryRegistry(tx, ctx, "quotations", query?.filterTree, query?.sorting)
  // The list shows net of header discount, so sort and filter on the same figure.
  const netTotal = sql<string>`(${quotations.subtotal} - ${quotations.discountTotal})`
  const tableFieldColumns = { quoteNumber: quotations.quoteNumber, accountId: resolvedAccountIdSql, projectCode: visibleProjectCode(funnels.projectCode), crossDealProjectCode: visibleProjectCode(funnels.crossDealProjectCode), opportunityId: opportunities.id, accountOwnerMemberId: accounts.ownerMemberId, funnelId: funnels.id, lineItemCount: sql`(select count(*) from ${quotationLineItems} where ${quotationLineItems.quotationId}=${quotations.id})`, subtotal: netTotal, taxTotal: quotations.taxTotal, total: quotations.total, status: quotations.status, validUntil: quotations.validUntil }
  const where = and(
    recordFilterRelated('quotations', query?.filterTree, tableFieldColumns, relatedFields, { currency: quotations.currency, dateOnly: ['validUntil'], relationNames: { accountId: accounts.name, opportunityId: opportunities.name, accountOwnerMemberId: accountOwnerUser.name, funnelId: funnels.name } }),
    isNull(quotations.deletedAt),
    ownerScope(funnels.ownerMemberId, visible),
    pattern ? or(
      ilike(quotations.quoteNumber, pattern),
      ilike(accounts.name, pattern),
      ilike(accounts.code, pattern),
      ilike(funnelAccounts.name, pattern),
      ilike(accountOwnerUser.name, pattern),
      ilike(funnels.name, pattern),
      ilike(opportunities.name, pattern),
      ilike(opportunities.code, pattern)
    ) : undefined,
    query?.accountIds?.length ? or(
      inArray(funnels.accountId, query.accountIds),
      inArray(quotations.billToAccountId, query.accountIds),
      sql`exists (select 1 from ${quotationLineItems} qli where qli.quotation_id = ${quotations.id} and qli.tenant_id = ${ctx.tenantId} and ${inArray(sql`qli.account_id`, query.accountIds)})`
    ) : undefined,
    query?.accountOwnerIds?.length ? inArray(accounts.ownerMemberId, query.accountOwnerIds) : undefined,
    query?.opportunityIds?.length ? inArray(opportunities.id, query.opportunityIds) : undefined,
    query?.funnelIds?.length ? inArray(funnels.id, query.funnelIds) : undefined,
    query?.statuses?.length
      ? (() => {
          const wantsExpired = query.statuses.includes("expired")
          const nonExpired = query.statuses.filter((s) => s !== "expired")
          if (!wantsExpired) return inArray(quotations.status, query.statuses)
          const expiredCond = or(
            eq(quotations.status, "expired"),
            sql`(${quotations.status} in ('draft','approved') and ${quotations.validUntil} < current_date)`
          )
          return nonExpired.length ? or(inArray(quotations.status, nonExpired), expiredCond) : expiredCond
        })()
      : undefined
  )
  const lineItemCount = sql<number>`(
    select count(*) from ${quotationLineItems}
    where ${quotationLineItems.quotationId} = ${quotations.id}
  )`.mapWith(Number)
  const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns,
    quoteNumber: quotations.quoteNumber,
    accountId: accounts.name,
    accountOwnerMemberId: accountOwnerUser.name,
    opportunityId: opportunities.name,
    funnelId: funnels.name,
    lineItemCount,
    subtotal: netTotal,
    taxTotal: quotations.taxTotal,
    total: quotations.total,
    status: quotations.status,
    validUntil: quotations.validUntil,
  }
  const sortColumn = query?.sort?.id
    ? sortColumns[query.sort.id as keyof typeof sortColumns]
    : undefined
  const order = sortColumn
    ? query?.sort?.desc ? desc(sortColumn) : asc(sortColumn)
    : desc(quotations.createdAt)
  const [rows, totalRows] = await Promise.all([
    tx
      .select({
        q: quotations,
        accountId: resolvedAccountIdSql,
        accountName: accounts.name,
        accountCode: accounts.code,
        funnelAccountId: funnels.accountId,
        funnelAccountName: funnelAccounts.name,
        accountOwnerMemberId: accounts.ownerMemberId,
        accountOwnerName: accountOwnerUser.name,
        funnelName: funnels.name,
        projectCode: visibleProjectCode(funnels.projectCode),
        crossDealProjectCode: visibleProjectCode(funnels.crossDealProjectCode),
        opportunityId: opportunities.id,
        opportunityCode: opportunities.code,
        opportunityName: opportunities.name,
        lineItemCount,
        liveSupersededById: sql<string | null>`case when ${quotations.bomSupersededById} is not null and exists(select 1 from quotations nq where nq.id = ${quotations.bomSupersededById} and nq.tenant_id = ${quotations.tenantId} and nq.deleted_at is null) then ${quotations.bomSupersededById} else null end`,
      })
      .from(quotations)
      .leftJoin(funnels, eq(quotations.funnelId, funnels.id))
      .leftJoin(accounts, sql`${accounts.id} = coalesce(${quotations.billToAccountId}, ${funnels.accountId})`)
      .leftJoin(funnelAccounts, eq(funnels.accountId, funnelAccounts.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .leftJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
      .where(where)
      .orderBy(...recordSort(query?.sorting, sortColumns, order, "quotations"), desc(quotations.id))
      .limit(limit)
      .offset(offset),
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(quotations)
      .leftJoin(funnels, eq(quotations.funnelId, funnels.id))
      .leftJoin(accounts, sql`${accounts.id} = coalesce(${quotations.billToAccountId}, ${funnels.accountId})`)
      .leftJoin(funnelAccounts, eq(funnels.accountId, funnelAccounts.id))
      .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
      .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
      .leftJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
      .where(where),
  ])
  return {
    rows: await enrichTableRows(tx, "quotations", rows.map((r) => ({
      ...r.q,
      bomSupersededById: r.liveSupersededById,
      accountId: r.accountId,
      accountName: r.accountName,
      accountCode: r.accountCode,
      funnelAccountId: r.funnelAccountId,
      funnelAccountName: r.funnelAccountName,
      accountOwnerMemberId: r.accountOwnerMemberId,
      accountOwnerName: r.accountOwnerName,
      funnelName: r.funnelName,
      projectCode: r.projectCode,
      crossDealProjectCode: r.crossDealProjectCode,
      opportunityId: r.opportunityId,
      opportunityCode: r.opportunityCode,
      opportunityName: r.opportunityName,
      lineItemCount: r.lineItemCount,
    })), ctx.tenantId),
    total: countOf(totalRows),
  }
}

export type QuotationFilterOptions = {
  accounts: Array<{ value: string; label: string }>
  accountOwners: Array<{ value: string; label: string }>
  opportunities: Array<{ value: string; label: string }>
  funnels: Array<{ value: string; label: string }>
}

/** Compact distinct filter choices across every visible quotation. */
export async function quotationsFilterOptions(
  tx: Tx,
  ctx: ServerContext
): Promise<QuotationFilterOptions> {
  const visible = await visibleMemberIds(tx, ctx)
  const accountOwnerMember = alias(member, "quotation_filter_owner_member")
  const accountOwnerUser = alias(user, "quotation_filter_owner_user")
  const [result] = await tx
    .select({
      accounts: sql<QuotationFilterOptions["accounts"]>`coalesce(
        jsonb_agg(distinct jsonb_build_object('value', ${accounts.id}, 'label',
          concat_ws(' — ', nullif(${accounts.code}, ''), ${accounts.name})))
        filter (where ${accounts.id} is not null), '[]'::jsonb)`,
      accountOwners: sql<QuotationFilterOptions["accountOwners"]>`coalesce(
        jsonb_agg(distinct jsonb_build_object('value', ${accounts.ownerMemberId}, 'label',
          coalesce(${accountOwnerUser.name}, 'Unknown')))
        filter (where ${accounts.ownerMemberId} is not null), '[]'::jsonb)`,
      opportunities: sql<QuotationFilterOptions["opportunities"]>`coalesce(
        jsonb_agg(distinct jsonb_build_object('value', ${opportunities.id}, 'label',
          concat_ws(' — ', nullif(${opportunities.code}, ''), ${opportunities.name})))
        filter (where ${opportunities.id} is not null), '[]'::jsonb)`,
      funnels: sql<QuotationFilterOptions["funnels"]>`coalesce(
        jsonb_agg(distinct jsonb_build_object('value', ${funnels.id}, 'label',
          ${funnels.name}))
        filter (where ${funnels.id} is not null), '[]'::jsonb)`,
    })
    .from(quotations)
    .leftJoin(funnels, eq(quotations.funnelId, funnels.id))
    .leftJoin(accounts, sql`${accounts.id} = coalesce(${quotations.billToAccountId}, ${funnels.accountId})`)
    .leftJoin(accountOwnerMember, eq(accounts.ownerMemberId, accountOwnerMember.id))
    .leftJoin(accountOwnerUser, eq(accountOwnerMember.userId, accountOwnerUser.id))
    .leftJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
    .where(and(isNull(quotations.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
  const sort = (options: QuotationFilterOptions["accounts"]) =>
    options.sort((a, b) => a.label.localeCompare(b.label))
  return {
    accounts: sort(result?.accounts ?? []),
    accountOwners: sort(result?.accountOwners ?? []),
    opportunities: sort(result?.opportunities ?? []),
    funnels: sort(result?.funnels ?? []),
  }
}

export type QuotationDetail = {
  projectCode?: string | null
  crossDealProjectCode?: string | null
  quotation: QuotationRow
  lines: QuotationLineRow[]
  opportunityName: string | null
  container: { id: string; name: string } | null
  accountId: string | null
  accountName: string | null
  funnelAccountId?: string | null
  funnelAccountName?: string | null
}

export async function quotationsGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<QuotationDetail | null> {
  const visible = await visibleMemberIds(tx, ctx)
  const funnelAccounts = alias(accounts, "quotation_detail_funnel_account")
  const [row] = await tx
    .select({
      q: quotations,
      opportunityName: funnels.name,
      projectCode: visibleProjectCode(funnels.projectCode),
      crossDealProjectCode: visibleProjectCode(funnels.crossDealProjectCode),
      oppOwner: funnels.ownerMemberId,
      accountId: sql<string | null>`coalesce(${quotations.billToAccountId}, ${funnels.accountId})`,
      accountName: accounts.name,
      funnelAccountId: funnels.accountId,
      funnelAccountName: funnelAccounts.name,
      containerId: opportunities.id,
      containerName: opportunities.name,
    })
    .from(quotations)
    .leftJoin(funnels, eq(quotations.funnelId, funnels.id))
    .leftJoin(accounts, sql`${accounts.id} = coalesce(${quotations.billToAccountId}, ${funnels.accountId})`)
    .leftJoin(funnelAccounts, eq(funnels.accountId, funnelAccounts.id))
    .leftJoin(opportunities, eq(funnels.opportunityId, opportunities.id))
    .where(and(eq(quotations.id, id), isNull(quotations.deletedAt)))
    .limit(1)
  if (!row) return null
  if (!ownsOrManages(visible, row.oppOwner)) return null
  const lines = await tx
    .select()
    .from(quotationLineItems)
    .where(eq(quotationLineItems.quotationId, id))
    .orderBy(asc(quotationLineItems.sortOrder))
  return {
    quotation: row.q,
    lines,
    opportunityName: row.opportunityName,
    projectCode: row.projectCode,
    crossDealProjectCode: row.crossDealProjectCode,
    container:
      row.containerId && row.containerName
        ? { id: row.containerId, name: row.containerName }
        : null,
    accountId: row.accountId ?? null,
    accountName: row.accountName ?? null,
    funnelAccountId: row.funnelAccountId ?? null,
    funnelAccountName: row.funnelAccountName ?? null,
  }
}
