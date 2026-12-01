import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import type { RecordListQuery } from "@/lib/record-list-query"
import type { Tx, ServerContext } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { visibleMemberIds, ownerScope, ownsOrManages } from "@/lib/access-scope"
import {
  leads,
  accounts,
  persons,
  pipelines,
  pipelineStages,
  opportunities,
  member,
  user,
} from "@/db/schema"
import { countOf, type PagingOpts, type ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// leads (apps/web/app/(app)/leads/actions.ts)
// ---------------------------------------------------------------------------

export type LeadRow = typeof leads.$inferSelect

export async function leadsList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query }: PagingOpts & { query?: RecordListQuery }
): Promise<ReadResult<LeadRow>> {
  const visible = await visibleMemberIds(tx, ctx)
  const search = query?.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
  const validStatuses = ["new", "contacted", "qualified", "disqualified", "converted"] as const
  const statuses = query?.selections.status?.filter((value): value is (typeof validStatuses)[number] => validStatuses.includes(value as (typeof validStatuses)[number]))
  const relatedFields = await relatedQueryRegistry(tx, ctx, "leads", query?.filterTree, query?.sorting)
  const tableFieldColumns = { name: leads.name, company: leads.companyName, companyName: leads.companyName, mobile: leads.mobile, phone: leads.phone, email: leads.email, status: leads.status, ownerName: user.name, source: leads.source, stage: sql`(select name from ${pipelineStages} where ${pipelineStages.id}=${leads.currentStageId})`, converted: sql`${leads.convertedAccountId} is not null`, createdAt: leads.createdAt }
  const where = and(
    recordFilterRelated("leads", query?.filterTree, tableFieldColumns, relatedFields, {}),
    isNull(leads.deletedAt), ownerScope(leads.ownerMemberId, visible),
    search ? or(ilike(leads.name, search), ilike(leads.companyName, search), ilike(leads.email, search), ilike(leads.phone, search), ilike(leads.mobile, search), ilike(leads.source, search), ilike(user.name, search)) : undefined,
    statuses?.length ? inArray(leads.status, statuses) : undefined,
    query?.selections.source?.length ? inArray(leads.source, query.selections.source) : undefined,
    query?.selections.ownerName?.length ? inArray(user.name, query.selections.ownerName) : undefined
  )
  const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns, name: leads.name, company: leads.companyName, status: leads.status, ownerName: user.name, source: leads.source, createdAt: leads.createdAt }
  const sortColumn = query?.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
  const ordering = sortColumn ? query?.sort?.desc ? desc(sortColumn) : asc(sortColumn) : desc(leads.createdAt)
  const [rows, totalRows] = await Promise.all([
    tx
      .select()
      .from(leads)
      .leftJoin(member, eq(leads.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .where(where)
      .orderBy(...recordSort(query?.sorting, sortColumns, ordering, "leads"), desc(leads.id))
      .limit(limit)
      .offset(offset),
    tx.select({ count: sql<number>`count(*)::int` }).from(leads)
      .leftJoin(member, eq(leads.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id)).where(where),
  ])
  return { rows: await enrichTableRows(tx, "leads", rows.map((row) => row.leads), ctx.tenantId), total: countOf(totalRows) }
}

export async function leadsFilterSources(tx: Tx, ctx: ServerContext): Promise<string[]> {
  const visible = await visibleMemberIds(tx, ctx)
  const rows = await tx.selectDistinct({ value: leads.source }).from(leads)
    .where(and(isNull(leads.deletedAt), ownerScope(leads.ownerMemberId, visible), sql`${leads.source} is not null`))
    .orderBy(asc(leads.source))
  return rows.flatMap((row) => row.value ? [row.value] : [])
}

export type LeadDetail = {
  lead: LeadRow
  stageName: string | null
  funnelName: string | null
  convertedOpportunityLabel: string | null
  accountName: string | null
  personName: string | null
}

export async function leadsGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<LeadDetail | null> {
  const visible = await visibleMemberIds(tx, ctx)
  const [lead] = await tx
    .select()
    .from(leads)
    .where(and(eq(leads.id, id), isNull(leads.deletedAt)))
    .limit(1)
  if (!lead) return null
  if (!ownsOrManages(visible, lead.ownerMemberId)) return null

  let stageName: string | null = null
  if (lead.currentStageId) {
    const [stage] = await tx
      .select({ name: pipelineStages.name })
      .from(pipelineStages)
      .where(eq(pipelineStages.id, lead.currentStageId))
      .limit(1)
    stageName = stage?.name ?? null
  }

  let funnelName: string | null = null
  if (lead.pipelineId) {
    const [funnel] = await tx
      .select({ name: pipelines.name })
      .from(pipelines)
      .where(eq(pipelines.id, lead.pipelineId))
      .limit(1)
    funnelName = funnel?.name ?? null
  }

  let accountName: string | null = null
  if (lead.convertedAccountId) {
    const [acct] = await tx
      .select({ name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, lead.convertedAccountId))
      .limit(1)
    accountName = acct?.name ?? null
  }

  let personName: string | null = null
  if (lead.convertedPersonId) {
    const [p] = await tx
      .select({ firstName: persons.firstName, lastName: persons.lastName })
      .from(persons)
      .where(eq(persons.id, lead.convertedPersonId))
      .limit(1)
    if (p) personName = [p.firstName, p.lastName].filter(Boolean).join(" ")
  }

  let convertedOpportunityLabel: string | null = null
  if (lead.convertedOpportunityId && ctx.can(PERMISSIONS.OPPORTUNITY_VIEW)) {
    const [converted] = await tx.select({ name: opportunities.name, code: opportunities.code })
      .from(opportunities).where(and(eq(opportunities.id, lead.convertedOpportunityId),
        isNull(opportunities.deletedAt), ownerScope(opportunities.ownerMemberId, visible))).limit(1)
    if (converted) convertedOpportunityLabel = [...new Set([converted.code, converted.name].filter(Boolean))].join(" — ")
  }
  return { lead, stageName, funnelName, convertedOpportunityLabel, accountName, personName }
}
