import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import type { RecordListQuery } from "@/lib/record-list-query"
import { getAccountFamily } from "@/server/services/account-family"
import type { Tx, ServerContext } from "@/lib/actions"
import { visibleMemberIds, ownerScope, accountReadScope, ownsOrManages } from "@/lib/access-scope"
import { accounts, persons, pipelineStages, funnels, member, user } from "@/db/schema"
import { countOf, type PagingOpts, type ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// accounts (apps/web/app/(app)/accounts/actions.ts)
// ---------------------------------------------------------------------------

export type AccountRow = typeof accounts.$inferSelect

export type AccountListItem = AccountRow & {
  parentAccountName: string | null
  ownerName: string | null
}

export async function accountsList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query }: PagingOpts & { query?: RecordListQuery }
): Promise<ReadResult<AccountListItem>> {
  const visible = await visibleMemberIds(tx, ctx)
  const parent = alias(accounts, "account_list_parent")
  const search = query?.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
  const relatedFields = await relatedQueryRegistry(tx, ctx, "accounts", query?.filterTree, query?.sorting)
  const tableFieldColumns = { name: accounts.name, ownerName: user.name, code: accounts.code, accountType: accounts.accountType, currency: accounts.currency, industry: accounts.industry, parentAccountName: parent.name, createdAt: accounts.createdAt }
  const where = and(
    recordFilterRelated("accounts", query?.filterTree, tableFieldColumns, relatedFields, {}),
    isNull(accounts.deletedAt), accountReadScope(visible),
    search ? or(ilike(accounts.name, search), ilike(accounts.code, search), ilike(accounts.registrationNumber, search), ilike(accounts.industry, search), ilike(user.name, search)) : undefined,
    query?.selections.accountType?.length ? inArray(accounts.accountType, query.selections.accountType) : undefined,
    query?.selections.industry?.length ? inArray(accounts.industry, query.selections.industry) : undefined,
    query?.selections.ownerName?.length ? inArray(user.name, query.selections.ownerName) : undefined
  )
  const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns, name: accounts.name, code: accounts.code, accountType: accounts.accountType, industry: accounts.industry, ownerName: user.name, createdAt: accounts.createdAt }
  const sortColumn = query?.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
  const ordering = sortColumn ? query?.sort?.desc ? desc(sortColumn) : asc(sortColumn) : asc(accounts.name)
  const [rows, totalRows] = await Promise.all([
    tx
      .select({ account: accounts, ownerName: user.name, parentName: parent.name })
      .from(accounts)
      .leftJoin(member, eq(accounts.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .leftJoin(parent, and(eq(accounts.parentAccountId, parent.id), isNull(parent.deletedAt)))
      .where(where)
      .orderBy(...recordSort(query?.sorting, sortColumns, ordering, "accounts"), asc(accounts.id))
      .limit(limit)
      .offset(offset),
    tx.select({ count: sql<number>`count(*)::int` }).from(accounts)
      .leftJoin(member, eq(accounts.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .leftJoin(parent, and(eq(accounts.parentAccountId, parent.id), isNull(parent.deletedAt))).where(where),
  ])
  const mapped: AccountListItem[] = rows.map((r) => ({
    ...r.account,
    parentAccountName: r.parentName,
    ownerName: r.ownerName ?? null,
  }))
  return { rows: await enrichTableRows(tx, "accounts", mapped, ctx.tenantId), total: countOf(totalRows) }
}

export async function accountsFilterOptions(tx: Tx, ctx: ServerContext) {
  const visible = await visibleMemberIds(tx, ctx)
  const [row] = await tx.select({
    types: sql<string[]>`coalesce(jsonb_agg(distinct ${accounts.accountType}) filter (where ${accounts.accountType} is not null), '[]'::jsonb)`,
    industries: sql<string[]>`coalesce(jsonb_agg(distinct ${accounts.industry}) filter (where ${accounts.industry} is not null), '[]'::jsonb)`,
    owners: sql<string[]>`coalesce(jsonb_agg(distinct ${user.name}) filter (where ${user.name} is not null), '[]'::jsonb)`,
  }).from(accounts)
    .leftJoin(member, eq(accounts.ownerMemberId, member.id))
    .leftJoin(user, eq(member.userId, user.id))
    .where(and(isNull(accounts.deletedAt), accountReadScope(visible)))
  return {
    types: (row?.types ?? []).sort(),
    industries: (row?.industries ?? []).sort(),
    owners: (row?.owners ?? []).sort(),
  }
}

export type AccountFunnelItem = {
  funnelId: string
  name: string
  status: string
  amount: string | null
  estimatedAmount: string | null
  primaryQuotationId?: string | null
  currency: string
  pipelineId: string
  stageId: string
  stageName: string
  stageCode: string
  stageKind: string
}

export type AccountDetail = {
  account: AccountRow
  parent: AccountRow | null
  endUserAccount: { id: string; name: string } | null
  children: AccountRow[]
  contacts: (typeof persons.$inferSelect)[]
  pipelines: AccountFunnelItem[]
  ownerName: string | null
}

export async function accountsGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<AccountDetail | null> {
  const visible = await visibleMemberIds(tx, ctx)
  const [account] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, id), isNull(accounts.deletedAt)))
    .limit(1)
  if (!account) return null

  const family = await getAccountFamily(tx, ctx.tenantId, id)
  const parent = account.parentAccountId
    ? ((
        await tx
          .select()
          .from(accounts)
          .where(
            and(eq(accounts.id, account.parentAccountId), isNull(accounts.deletedAt))
          )
          .limit(1)
      )[0] ?? null)
    : null

  const canReadViaParent = Boolean(
    parent && ownsOrManages(visible, parent.ownerMemberId)
  )
  const canReadViaRoot = Boolean(
    family && family.rootAccount.id !== id && ownsOrManages(visible, family.rootAccount.ownerMemberId)
  )
  if (
    account.accountType !== "reseller" &&
    !ownsOrManages(visible, account.ownerMemberId) &&
    !canReadViaParent &&
    !canReadViaRoot
  ) {
    return null
  }
  const visibleParent = parent && (parent.accountType === "reseller" || ownsOrManages(visible, parent.ownerMemberId) || canReadViaRoot)
    ? parent
    : null

  // For resellers, resolve the linked end-user client account (name + id).
  const endUserAccount = account.endUserAccountId
    ? ((
        await tx
          .select({ id: accounts.id, name: accounts.name })
          .from(accounts)
          .where(
            and(eq(accounts.id, account.endUserAccountId), isNull(accounts.deletedAt), ownerScope(accounts.ownerMemberId, visible))
          )
          .limit(1)
      )[0] ?? null)
    : null

  const children = await tx
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.parentAccountId, id),
        isNull(accounts.deletedAt),
        accountReadScope(visible)
      )
    )
    .orderBy(asc(accounts.name))

  const contacts = await tx
    .select()
    .from(persons)
    .where(and(eq(persons.accountId, id), isNull(persons.deletedAt)))
    .orderBy(asc(persons.firstName))

  const funnelAccountIds =
    account.parentAccountId && family && family.rootAccount.id !== id
      ? [id, family.rootAccount.id]
      : [id]

  const pipelinesForAccount = await tx
    .select({
      funnelId: funnels.id,
      name: funnels.name,
      status: funnels.status,
      amount: funnels.amount,
      estimatedAmount: funnels.estimatedAmount,
      primaryQuotationId: funnels.primaryQuotationId,
      currency: funnels.currency,
      pipelineId: funnels.pipelineId,
      stageId: pipelineStages.id,
      stageName: pipelineStages.name,
      stageCode: pipelineStages.code,
      stageKind: pipelineStages.kind,
    })
    .from(funnels)
    .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
    .where(
      and(
        inArray(funnels.accountId, funnelAccountIds),
        isNull(funnels.deletedAt),
        ownerScope(funnels.ownerMemberId, visible)
      )
    )
    .orderBy(asc(pipelineStages.sortOrder), sql`${funnels.expectedCloseDate} DESC NULLS LAST`, desc(funnels.updatedAt), asc(funnels.name))

  // Resolve the account owner (member -> user name).
  const ownerName = account.ownerMemberId
    ? ((
        await tx
          .select({ name: user.name })
          .from(member)
          .innerJoin(user, eq(member.userId, user.id))
          .where(eq(member.id, account.ownerMemberId))
          .limit(1)
      )[0]?.name ?? null)
    : null

  return {
    account,
    parent: visibleParent,
    endUserAccount,
    children,
    contacts,
    pipelines: pipelinesForAccount as AccountFunnelItem[],
    ownerName,
  }
}
