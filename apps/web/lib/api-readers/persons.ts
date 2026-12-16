import "server-only"
import { relatedQueryRegistry, relationshipSortColumns } from "@/server/services/table-controls/relationships"
import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import type { RecordListQuery } from "@/lib/record-list-query"
import type { Tx, ServerContext } from "@/lib/actions"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { visibleMemberIds, ownerScope, accountReadScope, ownsOrManages } from "@/lib/access-scope"
import { accounts, persons, pipelineStages, funnels, projects } from "@/db/schema"
import { countOf, type PagingOpts, type ReadResult } from "./shared"

// ---------------------------------------------------------------------------
// persons (apps/web/app/(app)/persons/actions.ts)
// ---------------------------------------------------------------------------

export type PersonRow = typeof persons.$inferSelect
export type PersonListItem = PersonRow & { accountName: string | null }

export async function personsList(
  tx: Tx,
  ctx: ServerContext,
  { limit, offset, query }: PagingOpts & { query?: RecordListQuery }
): Promise<ReadResult<PersonListItem>> {
  const visible = await visibleMemberIds(tx, ctx)
  const search = query?.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
  const primaryValues = query?.selections.primary ?? []
  const relatedFields = await relatedQueryRegistry(tx, ctx, "persons", query?.filterTree, query?.sorting)
  const tableFieldColumns = { name: sql`concat_ws(' ',${persons.firstName},${persons.lastName})`, accountName: accounts.name, email: persons.email, title: persons.title, department: persons.department, phone: persons.phone, primary: persons.isPrimary }
  const where = and(
    recordFilterRelated("persons", query?.filterTree, tableFieldColumns, relatedFields, {}),
    isNull(persons.deletedAt),
    isNull(accounts.deletedAt),
    accountReadScope(visible),
    search ? or(ilike(persons.firstName, search), ilike(persons.lastName, search), ilike(persons.email, search), ilike(persons.phone, search), ilike(persons.title, search), ilike(persons.department, search), ilike(accounts.name, search)) : undefined,
    query?.selections.accountName?.length ? inArray(accounts.name, query.selections.accountName) : undefined,
    primaryValues.length === 1 && primaryValues[0] === "Primary" ? eq(persons.isPrimary, true) : undefined,
    primaryValues.length === 1 && primaryValues[0] === "Other" ? eq(persons.isPrimary, false) : undefined
  )
  const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns, name: persons.firstName, accountName: accounts.name, title: persons.title, email: persons.email, primary: persons.isPrimary }
  const sortColumn = query?.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
  const ordering = sortColumn ? query?.sort?.desc ? desc(sortColumn) : asc(sortColumn) : asc(persons.firstName)
  const [rows, totalRows] = await Promise.all([
    tx
      .select({ person: persons, accountName: accounts.name })
      .from(persons)
      .innerJoin(accounts, eq(persons.accountId, accounts.id))
      .where(where)
      .orderBy(...recordSort(query?.sorting, sortColumns, ordering, "persons"), asc(persons.lastName), asc(persons.id))
      .limit(limit)
      .offset(offset),
    tx
      .select({ count: sql<number>`count(*)::int` })
      .from(persons)
      .innerJoin(accounts, eq(persons.accountId, accounts.id))
      .where(where),
  ])
  return {
    rows: await enrichTableRows(tx, "persons", rows.map((r) => ({ ...r.person, accountName: r.accountName })), ctx.tenantId),
    total: countOf(totalRows),
  }
}

export type PersonOpportunity = {
  id: string
  name: string
  amount: string | null
  estimatedAmount: string | null
  primaryQuotationId?: string | null
  currency: string
  status: string
  stageName: string | null
  stageKind: string | null
  stageProbability: string | null
}

export type PersonProject = {
  id: string
  name: string
  projectCode: string | null
  status: string
}

export type PersonDetail = {
  person: PersonRow
  accountName: string | null
  funnels: PersonOpportunity[]
  projects: PersonProject[]
}

export async function personsGet(
  tx: Tx,
  ctx: ServerContext,
  id: string
): Promise<PersonDetail | null> {
  const projectsEnabled = (await getEntitledModuleMap()).projects
  const visible = await visibleMemberIds(tx, ctx)
  const [row] = await tx
    .select({
      person: persons,
      accountName: accounts.name,
      accountOwner: accounts.ownerMemberId,
      accountType: accounts.accountType,
    })
    .from(persons)
    .innerJoin(accounts, eq(persons.accountId, accounts.id))
    .where(
      and(eq(persons.id, id), isNull(persons.deletedAt), isNull(accounts.deletedAt))
    )
    .limit(1)
  if (!row) return null
  if (row.accountType !== "reseller" && !ownsOrManages(visible, row.accountOwner)) return null

  const opps = await tx
    .select({
      id: funnels.id,
      name: funnels.name,
      amount: funnels.amount,
      estimatedAmount: funnels.estimatedAmount,
      primaryQuotationId: funnels.primaryQuotationId,
      currency: funnels.currency,
      status: funnels.status,
      stageName: pipelineStages.name,
      stageKind: pipelineStages.kind,
      stageProbability: pipelineStages.probability,
    })
    .from(funnels)
    .leftJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
    .where(and(eq(funnels.primaryPersonId, id), isNull(funnels.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
    .orderBy(desc(funnels.updatedAt))

  // Projects that belong to this contact's pipelines (the deals they're on).
  const oppIds = opps.map((o) => o.id)
  const projs = projectsEnabled && oppIds.length
    ? await tx
        .select({
          id: projects.id,
          name: projects.name,
          projectCode: projects.projectCode,
          status: projects.status,
        })
        .from(projects)
        .where(and(inArray(projects.funnelId, oppIds), isNull(projects.deletedAt), ownerScope(projects.ownerMemberId, visible)))
        .orderBy(desc(projects.updatedAt))
    : []

  return {
    person: row.person,
    accountName: row.accountName,
    funnels: opps,
    projects: projs,
  }
}
