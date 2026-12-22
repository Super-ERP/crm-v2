"use server"

import { normalizeCustomerStatus } from "@/lib/account-kind"
import { normalizeRegistrationNumber } from "@/lib/lead-conversion-approval"
import { normalizeAccountCode as normalizeCode, authorizeAccountCode } from "@/lib/account-code"

import { getTableFields } from "@/lib/table-controls/registry"

import { validateLocationAddress } from "@/server/services/locations"
import { revalidatePath } from "next/cache"
import { and, or, asc, desc, eq, ilike, inArray, isNull, ne, sql, type SQL } from "drizzle-orm"
import { withTenant } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { canOpenRecord } from "@/lib/record-link-access"
import { recordLinkAccess } from "@/server/services/record-link-access"
import { accountsList, accountsGet, accountsFilterOptions } from "@/lib/api-readers"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import {
  visibleMemberIds,
  ownerScope,
  accountReadScope,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { writeAudit } from "@/server/audit"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { logActivity } from "@/server/services/activity"
import { recordChanges } from "@/server/services/changes/record"
import { getAccountFamily } from "@/server/services/account-family"
import { cascadeAccountOwner } from "@/server/services/owner-cascade"
import { resolveConfiguredCurrency } from "@/server/services/tenant-currency"
import { runAction, type ActionResult } from "@/lib/action-result"
import type { Tx, ServerContext } from "@/lib/actions"
import { recordFilter, recordSort } from "@/server/services/table-controls/record-filter"
import {
  accounts,
  persons,
  funnels,
  opportunities,
  pipelineStages,
  projects,
  quotations,
  quotationLineItems,
  quotationStatus,
  tenantSettings,
} from "@/db/schema"
import {
  normalizePhoneInput,
  normalizeTextInput,
  normalizeUrlInput,
} from "@/lib/input-validation"

/** Largest page we ever return from a list endpoint (defense against unbounded scans). */
const LIST_LIMIT = 1000

export type AccountRow = typeof accounts.$inferSelect
export type PersonRow = typeof persons.$inferSelect

export type AccountListItem = AccountRow & {
  parentCanView?: boolean
  parentAccountName: string | null
  ownerName: string | null
}

/** Structured billing address persisted into the billingAddress jsonb column. */
export type BillingAddress = {
  line1?: string | null
  line2?: string | null
  locationCityId?: string | null
  city?: string | null
  state?: string | null
  postcode?: string | null
  country?: string | null
}

/** One opportunity related to an account, with its current stage resolved. */
export type AccountFunnelItem = {
  funnelId: string
  name: string
  status: string
  amount: string | null
  estimatedAmount: string | null
  currency: string
  pipelineId: string
  stageId: string
  stageName: string
  stageCode: string
  stageKind: string
}

export type AccountInput = {
  name: string
  currency: string
  code?: string | null
  parentAccountId?: string | null
  /** "client" (end user) or "reseller" (channel); defaults to "client". */
  accountType?: string | null
  /** Required for resellers: the end-user client account. */
  endUserAccountId?: string | null
  /** Client (true) or Prospect (false); a reseller may have neither (null). Omit to keep. */
  isCustomer?: boolean | null
  /**
   * Account owner (Salesforce "Account Owner"). When changed
   * on update, the new owner cascades to its contacts, opportunities, funnels,
   * projects and contracts. Omit to leave the current owner unchanged.
   */
  ownerMemberId?: string | null
  industry?: string | null
  website?: string | null
  /** Main office / switchboard phone. */
  phone?: string | null
  registrationNumber?: string | null
  billingAddress?: BillingAddress | null
}

async function tenantAccountCurrency(
  tx: Tx,
  tenantId: string,
  requested: string | null | undefined
): Promise<string> {
  const [settings] = await tx
    .select({ currencies: tenantSettings.currencies, defaultCurrency: tenantSettings.defaultCurrency })
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, tenantId))
    .limit(1)
  return resolveConfiguredCurrency(
    requested,
    settings?.currencies,
    settings?.defaultCurrency
  )
}

/**
 * Preserve the optional legacy default end user. Actual billing relationships
 * are quote-specific and allow a reseller to serve multiple end users.
 */
function resolveAccountType(input: AccountInput, previousIsCustomer?: boolean | null): {
  accountType: "client" | "reseller"
  endUserAccountId: string | null
  isCustomer: boolean | null
} {
  const accountType = input.accountType === "reseller" ? "reseller" : "client"
  const isCustomer = normalizeCustomerStatus(accountType, input.isCustomer === undefined ? previousIsCustomer : input.isCustomer)
  if (accountType === "reseller") {
    return { accountType, endUserAccountId: input.endUserAccountId || null, isCustomer }
  }
  return { accountType, endUserAccountId: null, isCustomer }
}

function normalizeAccountInput(input: AccountInput): AccountInput {
  const name = normalizeTextInput(input.name, "Account name", 240)
  if (!name) throw new Error("Name is required.")
  return {
    ...input,
    currency: input.currency.trim().toUpperCase(),
    name,
    industry: normalizeTextInput(input.industry, "Industry", 160),
    website: normalizeUrlInput(input.website, "Website"),
    phone: normalizePhoneInput(input.phone, "Phone"),
    registrationNumber: normalizeTextInput(
      input.registrationNumber,
      "Registration number",
      120
    ),
  }
}

/**
 * All non-deleted accounts with their parent account name and owner (account
 * manager) name resolved — the owner name backs the Owner facet on the list.
 */
export async function listAccountPage(input: ServerTableQuery): Promise<{ rows: AccountListItem[]; total: number }> {
  return withTenant(PERMISSIONS.ACCOUNT_VIEW, async (tx, ctx) => {
    const page = await accountsList(tx, ctx,
      normalizeRecordListQuery(input, ["name", "code", "accountType", "industry", "ownerName", "createdAt"], ["accountType", "industry", "ownerName"], getTableFields("accounts")))
    const links = await recordLinkAccess(tx, ctx, { account: page.rows.map((row) => row.parentAccountId) })
    return { ...page, rows: page.rows.map((row) => ({ ...row, parentCanView: canOpenRecord(links, "account", row.parentAccountId) })) }
  })
}

export async function listAccountFilterOptions() {
  return withTenant(PERMISSIONS.ACCOUNT_VIEW, (tx, ctx) => accountsFilterOptions(tx, ctx))
}

/**
 * A single account with its persons, direct child accounts, and related
 * pipelines (funnels for this account + their current stage so each row
 * can link to /funnel/<oppId>).
 */
export async function getAccount(id: string) {
  return withTenant(PERMISSIONS.ACCOUNT_VIEW, async (tx, ctx) => {
    const data = await accountsGet(tx, ctx, id)
    if (!data) return null
    const manageable = await manageableMemberIds(tx, ctx)
    return { ...data, canEdit: ctx.can(PERMISSIONS.ACCOUNT_UPDATE) &&
      (canManageAllRecords(ctx) || ownsOrManages(manageable, data.account.ownerMemberId)) }
  })
}

/** One delivery project belonging to an account. */
export type AccountProjectItem = {
  id: string
  projectCode: string
  name: string
  status: typeof projects.$inferSelect.status
}

/** Non-deleted projects for an account, newest first, for the account page. */
export type AccountOpportunityItem = {
  id: string
  code: string
  name: string
  totalEstimatedFunnelAmount: string | null
  estimatedTotalsByCurrency: Array<{ currency: string; total: string }>
  currency: string
  funnelCount: number
}

/** Opportunity containers for an account, with their funnel counts. */
export async function listAccountOpportunities(
  accountId: string
): Promise<AccountOpportunityItem[]> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, accountId)
    const targetAccountIds =
      family && family.rootAccount.id !== accountId
        ? [accountId, family.rootAccount.id]
        : [accountId]
    const rows = await tx
      .select({
        id: opportunities.id,
        code: opportunities.code,
        name: opportunities.name,
        totalEstimatedFunnelAmount: opportunities.totalEstimatedFunnelAmount,
        estimatedTotalsByCurrency: opportunities.estimatedTotalsByCurrency,
        currency: opportunities.currency,
      })
      .from(opportunities)
      .where(
        and(
          inArray(opportunities.accountId, targetAccountIds),
          isNull(opportunities.deletedAt),
          ownerScope(opportunities.ownerMemberId, visible)
        )
      )
      .orderBy(desc(opportunities.createdAt))
    if (rows.length === 0) return []
    const counts = await tx
      .select({
        opportunityId: funnels.opportunityId,
        n: sql<number>`count(*)::int`,
      })
      .from(funnels)
      .where(
        and(
          inArray(funnels.opportunityId, rows.map((r) => r.id)),
          isNull(funnels.deletedAt),
          ownerScope(funnels.ownerMemberId, visible)
        )
      )
      .groupBy(funnels.opportunityId)
    const countByOpp = new Map(counts.map((c) => [c.opportunityId, Number(c.n)]))
    return rows.map((r) => ({ ...r, funnelCount: countByOpp.get(r.id) ?? 0 }))
  })
}

export async function listAccountProjects(
  accountId: string
): Promise<AccountProjectItem[]> {
  if (!(await getEntitledModuleMap()).projects) return []
  return withTenant(PERMISSIONS.PROJECT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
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
          eq(projects.accountId, accountId),
          isNull(projects.deletedAt),
          ownerScope(projects.ownerMemberId, visible)
        )
      )
      .orderBy(desc(projects.createdAt))
  })
}

/** One quotation across an account's funnels. */
export type AccountQuotationItem = {
  id: string
  quoteNumber: string
  status: typeof quotations.$inferSelect.status
  /** Before tax, after discounts. */
  netValue: string
  total: string
  currency: string
}

export type AccountOpportunityPageResult = {
  rows: AccountOpportunityItem[]
  total: number
}

export type AccountFunnelPageResult = {
  rows: AccountFunnelItem[]
  total: number
}

export type AccountQuotationPageResult = {
  rows: AccountQuotationItem[]
  total: number
}

const VALID_FUNNEL_STATUSES = ["open", "won", "lost", "on_hold"] as const
const VALID_QUOTATION_STATUSES = quotationStatus.enumValues

function escapeLike(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`
}

/** Server-paginated Opportunity containers for an account, with funnel counts. */
export async function listAccountOpportunityPage(
  accountId: string,
  query: ServerTableQuery
): Promise<AccountOpportunityPageResult> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, accountId)
    const targetAccountIds =
      family && family.rootAccount.id !== accountId
        ? [accountId, family.rootAccount.id]
        : [accountId]
    const funnelCountSql = sql<number>`(select count(*)::int from ${funnels} where ${funnels.opportunityId} = ${opportunities.id} and ${funnels.deletedAt} is null and ${ownerScope(funnels.ownerMemberId, visible) ?? sql`true`})`
    const tableFieldColumns = {
      name: opportunities.name,
      code: opportunities.code,
      funnelCount: funnelCountSql,
      totalEstimatedFunnelAmount: opportunities.totalEstimatedFunnelAmount,
    }
    const { limit, offset, query: normalized } = normalizeRecordListQuery(
      query,
      ["name", "code", "funnelCount", "totalEstimatedFunnelAmount", "createdAt"],
      [],
      getTableFields("account-opportunities", Object.keys(tableFieldColumns))
    )
    const pattern = normalized.search ? escapeLike(normalized.search) : null
    const where = and(
      recordFilter("account-opportunities", normalized.filterTree, tableFieldColumns, {
        currency: opportunities.currency,
        moneyBuckets: { totalEstimatedFunnelAmount: opportunities.estimatedTotalsByCurrency },
      }),
      inArray(opportunities.accountId, targetAccountIds),
      isNull(opportunities.deletedAt),
      ownerScope(opportunities.ownerMemberId, visible),
      pattern ? or(ilike(opportunities.name, pattern), ilike(opportunities.code, pattern)) : undefined
    )
    const sortColumns = { ...tableFieldColumns, createdAt: opportunities.createdAt }
    const explicitSorting = normalized.sorting ?? []
    const orderExprs: SQL[] = explicitSorting.length
      ? explicitSorting.map((s) =>
          s.id === "totalEstimatedFunnelAmount"
            ? s.desc
              ? sql`${opportunities.totalEstimatedFunnelAmount} DESC NULLS LAST`
              : sql`${opportunities.totalEstimatedFunnelAmount} ASC NULLS LAST`
            : recordSort([s], sortColumns, desc(opportunities.createdAt), "account-opportunities")[0]
        )
      : [desc(opportunities.createdAt)]

    const [rows, totalRows] = await Promise.all([
      tx
        .select({
          id: opportunities.id,
          code: opportunities.code,
          name: opportunities.name,
          totalEstimatedFunnelAmount: opportunities.totalEstimatedFunnelAmount,
          estimatedTotalsByCurrency: opportunities.estimatedTotalsByCurrency,
          currency: opportunities.currency,
          funnelCount: funnelCountSql,
        })
        .from(opportunities)
        .where(where)
        .orderBy(...orderExprs, desc(opportunities.id))
        .limit(limit)
        .offset(offset),
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(opportunities)
        .where(where),
    ])
    return {
      rows: rows.map((r) => ({ ...r, funnelCount: Number(r.funnelCount ?? 0) })),
      total: Number(totalRows[0]?.count ?? 0),
    }
  })
}

/** Server-paginated Funnels for an account (matches accountsGet scope). */
export async function listAccountFunnelPage(
  accountId: string,
  query: ServerTableQuery
): Promise<AccountFunnelPageResult> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, async (tx, ctx) => {
    const [account] = await tx
      .select({ parentAccountId: accounts.parentAccountId })
      .from(accounts)
      .where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)))
      .limit(1)
    if (!account) return { rows: [], total: 0 }
    const visible = await visibleMemberIds(tx, ctx)
    const family = await getAccountFamily(tx, ctx.tenantId, accountId)
    const targetAccountIds =
      account.parentAccountId && family && family.rootAccount.id !== accountId
        ? [accountId, family.rootAccount.id]
        : [accountId]
    const amountExpr = sql`coalesce(${funnels.amount}, ${funnels.estimatedAmount})`
    const tableFieldColumns = {
      name: funnels.name,
      stage: pipelineStages.name,
      amount: amountExpr,
      status: funnels.status,
    }
    const { limit, offset, query: normalized } = normalizeRecordListQuery(
      query,
      ["name", "stage", "amount", "status", "expectedCloseDate", "updatedAt"],
      ["status", "stage"],
      getTableFields("account-pipelines", Object.keys(tableFieldColumns))
    )
    const pattern = normalized.search ? escapeLike(normalized.search) : null
    const statuses = normalized.selections.status?.filter(
      (v): v is (typeof VALID_FUNNEL_STATUSES)[number] =>
        (VALID_FUNNEL_STATUSES as readonly string[]).includes(v)
    )
    const stages = normalized.selections.stage?.length ? normalized.selections.stage : undefined
    const where = and(
      recordFilter("account-pipelines", normalized.filterTree, tableFieldColumns, {
        currency: funnels.currency,
      }),
      inArray(funnels.accountId, targetAccountIds),
      isNull(funnels.deletedAt),
      ownerScope(funnels.ownerMemberId, visible),
      pattern
        ? or(
            ilike(funnels.name, pattern),
            ilike(pipelineStages.name, pattern),
            ilike(pipelineStages.code, pattern)
          )
        : undefined,
      statuses?.length ? inArray(funnels.status, statuses) : undefined,
      stages ? inArray(pipelineStages.name, stages) : undefined
    )
    const sortColumns = {
      ...tableFieldColumns,
      expectedCloseDate: funnels.expectedCloseDate,
      updatedAt: funnels.updatedAt,
    }
    const defaultOrder: SQL[] = [
      asc(pipelineStages.sortOrder),
      sql`${funnels.expectedCloseDate} DESC NULLS LAST`,
      desc(funnels.updatedAt),
      asc(funnels.name),
    ]
    const explicitSorting = normalized.sorting ?? []
    const orderExprs: SQL[] = explicitSorting.length
      ? explicitSorting.map((s) =>
          s.id === "amount"
            ? s.desc
              ? sql`${amountExpr} DESC NULLS LAST`
              : sql`${amountExpr} ASC NULLS LAST`
            : s.id === "expectedCloseDate"
              ? s.desc
                ? sql`${funnels.expectedCloseDate} DESC NULLS LAST`
                : sql`${funnels.expectedCloseDate} ASC NULLS LAST`
              : recordSort([s], sortColumns, defaultOrder[0], "account-pipelines")[0]
        )
      : defaultOrder

    const [rows, totalRows] = await Promise.all([
      tx
        .select({
          funnelId: funnels.id,
          name: funnels.name,
          status: funnels.status,
          amount: funnels.amount,
          estimatedAmount: funnels.estimatedAmount,
          currency: funnels.currency,
          pipelineId: funnels.pipelineId,
          stageId: pipelineStages.id,
          stageName: pipelineStages.name,
          stageCode: pipelineStages.code,
          stageKind: pipelineStages.kind,
        })
        .from(funnels)
        .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
        .where(where)
        .orderBy(...orderExprs, asc(funnels.id))
        .limit(limit)
        .offset(offset),
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(funnels)
        .innerJoin(pipelineStages, eq(funnels.currentStageId, pipelineStages.id))
        .where(where),
    ])
    return {
      rows,
      total: Number(totalRows[0]?.count ?? 0),
    }
  })
}

/** Server-paginated Quotations linked to an account (matches listAccountQuotations scope). */
export async function listAccountQuotationPage(
  accountId: string,
  query: ServerTableQuery
): Promise<AccountQuotationPageResult> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const netValueSql = sql<string>`${quotations.subtotal} - ${quotations.discountTotal}`
    const tableFieldColumns = {
      quoteNumber: quotations.quoteNumber,
      status: quotations.status,
      subtotal: netValueSql,
      total: quotations.total,
    }
    const { limit, offset, query: normalized } = normalizeRecordListQuery(
      query,
      ["quoteNumber", "status", "subtotal", "total", "createdAt"],
      ["status"],
      getTableFields("account-quotations", Object.keys(tableFieldColumns))
    )
    const pattern = normalized.search ? escapeLike(normalized.search) : null
    const statuses = normalized.selections.status?.filter(
      (v): v is (typeof VALID_QUOTATION_STATUSES)[number] =>
        (VALID_QUOTATION_STATUSES as readonly string[]).includes(v)
    )
    const where = and(
      recordFilter("account-quotations", normalized.filterTree, tableFieldColumns, {
        currency: quotations.currency,
      }),
      or(
        eq(funnels.accountId, accountId),
        eq(quotations.billToAccountId, accountId),
        sql`exists (select 1 from ${quotationLineItems} where ${quotationLineItems.quotationId} = ${quotations.id} and ${quotationLineItems.tenantId} = ${ctx.tenantId} and ${quotationLineItems.accountId} = ${accountId})`
      ),
      isNull(quotations.deletedAt),
      isNull(funnels.deletedAt),
      ownerScope(funnels.ownerMemberId, visible),
      pattern ? ilike(quotations.quoteNumber, pattern) : undefined,
      statuses?.length ? inArray(quotations.status, statuses) : undefined
    )
    const sortColumns = { ...tableFieldColumns, createdAt: quotations.createdAt }
    const orderExprs = recordSort(
      normalized.sorting,
      sortColumns,
      desc(quotations.createdAt),
      "account-quotations"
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

/**
 * Quotations for every opportunity under an account (quotations -> funnels
 * where funnels.accountId = accountId), newest first, for the account page.
 */
export async function listAccountQuotations(
  accountId: string
): Promise<AccountQuotationItem[]> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    return tx
      .select({
        id: quotations.id,
        quoteNumber: quotations.quoteNumber,
        status: quotations.status,
        netValue: sql<string>`${quotations.subtotal} - ${quotations.discountTotal}`,
        total: quotations.total,
        currency: quotations.currency,
      })
      .from(quotations)
      .innerJoin(funnels, eq(quotations.funnelId, funnels.id))
      .where(
        and(
          or(
            eq(funnels.accountId, accountId),
            eq(quotations.billToAccountId, accountId),
            sql`exists (select 1 from ${quotationLineItems} where ${quotationLineItems.quotationId} = ${quotations.id} and ${quotationLineItems.tenantId} = ${ctx.tenantId} and ${quotationLineItems.accountId} = ${accountId})`
          ),
          isNull(quotations.deletedAt),
          isNull(funnels.deletedAt),
          ownerScope(funnels.ownerMemberId, visible)
        )
      )
      .orderBy(desc(quotations.createdAt))
  })
}

function cleanAddress(a?: BillingAddress | null): BillingAddress | null {
  if (!a) return null
  const entries = Object.entries(a).filter(([, v]) => v != null && v !== "")
  return entries.length ? Object.fromEntries(entries) : null
}

async function assertRegistrationUnique(
  tx: Tx,
  tenantId: string,
  registrationNumber?: string | null,
  ignoreAccountIds?: string | readonly string[]
): Promise<void> {
  const registration = normalizeRegistrationNumber(registrationNumber)
  if (!registration) return
  const excludedIds =
    typeof ignoreAccountIds === "string"
      ? [ignoreAccountIds]
      : [...(ignoreAccountIds ?? [])].filter(Boolean)
  const excludeClause = excludedIds.length
    ? sql`id NOT IN (${sql.join(excludedIds.map((id) => sql`${id}`), sql`, `)})`
    : sql`true`
  const duplicate = await tx.execute(
    sql`SELECT id FROM accounts WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND regexp_replace(upper(coalesce(registration_number, '')), '[^A-Z0-9]', '', 'g') = ${registration} AND ${excludeClause} LIMIT 1`
  )
  if (duplicate.length) throw new Error("An account with this SSM registration number already exists")
}

/**
 * Ensure no other non-deleted account in this tenant already uses the given
 * (normalized) code, case-insensitively. On update pass selfId to exclude the
 * account being edited.
 */
async function assertCodeUnique(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  tenantId: string,
  code: string,
  selfId?: string
): Promise<void> {
  const [existing] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
        eq(accounts.tenantId, tenantId),
        eq(sql`upper(btrim(${accounts.code}))`, code),
        isNull(accounts.deletedAt),
        selfId ? ne(accounts.id, selfId) : undefined
      )
    )
    .limit(1)
  if (existing) {
    throw new Error("Account code already used by another customer")
  }
}

/**
 * Validate a prospective parent: it must exist (non-deleted) in this tenant, and
 * walking its ancestor chain must never reach `selfId` — otherwise assigning it
 * would create a multi-level cycle (A→B→A). `selfId` is omitted on create
 * (a brand-new account can't yet be anyone's ancestor).
 */
async function assertParentValid(
  tx: Tx,
  ctx: ServerContext,
  parentId: string,
  selfId?: string
): Promise<void> {
  const seen = new Set<string>(selfId ? [selfId] : [])
  let cursor: string | null = parentId
  let first = true
  while (cursor) {
    if (seen.has(cursor)) {
      throw new Error("This parent would create a circular account hierarchy.")
    }
    seen.add(cursor)
    const [row]: { parentAccountId: string | null; ownerMemberId: string | null }[] = await tx
      .select({ parentAccountId: accounts.parentAccountId, ownerMemberId: accounts.ownerMemberId })
      .from(accounts)
      .where(and(eq(accounts.id, cursor), isNull(accounts.deletedAt)))
      .limit(1)
    if (!row) throw new Error("Parent account not found")
    if (first) {
      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, row.ownerMemberId)) {
        throw new Error("FORBIDDEN: not permitted on the chosen parent account")
      }
      first = false
    }
    cursor = row.parentAccountId
  }
}

/**
 * Validate a reseller's end-user destination: it must exist (non-deleted) in
 * this tenant AND be a record the actor owns or manages — otherwise a reseller
 * could be linked to an account outside their visibility (cross-tenant/owner
 * write parity with the parent-account check). RLS already scopes the SELECT to
 * the tenant; this layer narrows within it.
 */
async function assertEndUserValid(
  tx: Tx,
  ctx: ServerContext,
  endUserAccountId: string
): Promise<void> {
  const [endUser] = await tx
    .select({ ownerMemberId: accounts.ownerMemberId })
    .from(accounts)
    .where(and(eq(accounts.id, endUserAccountId), isNull(accounts.deletedAt)))
    .limit(1)
  if (!endUser) throw new Error("End-user account not found")
  const manageable = await manageableMemberIds(tx, ctx)
  if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, endUser.ownerMemberId)) {
    throw new Error("FORBIDDEN: not permitted on the chosen end-user account")
  }
}

export type SimilarAccount = { id: string; name: string }

/**
 * Near-miss duplicate check for the create form (pg_trgm similarity): catches
 * "ACME Sdn. Bhd." vs "Acme Sdn Bhd" that the exact-match guard can't. Warn-
 * only — the caller renders a notice, never a block. Degrades to [] when the
 * extension isn't installed yet (pre-migration environments).
 */
export async function findSimilarAccounts(
  name: string
): Promise<SimilarAccount[]> {
  const q = name.trim()
  if (q.length < 3) return []
  try {
    return await withTenant(PERMISSIONS.ACCOUNT_CREATE, async (tx) => {
      const rows = await tx
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(
          and(
            isNull(accounts.deletedAt),
            sql`similarity(${accounts.name}, ${q}) > 0.4`,
            // The exact match is handled (blocked) by createAccount itself.
            sql`lower(${accounts.name}) <> lower(${q})`
          )
        )
        .orderBy(sql`similarity(${accounts.name}, ${q}) desc`)
        .limit(5)
      return rows
    })
  } catch {
    return []
  }
}

export async function createAccount(
  input: AccountInput | Pick<AccountInput, "name">
): Promise<ActionResult<AccountRow>> {
  return runAction(async () => {
    const inputWithCurrency = {
      ...input,
      currency: "currency" in input ? input.currency : "",
    }
    const accountInput = inputWithCurrency as AccountInput
    const normalized = normalizeAccountInput(inputWithCurrency)
    const row = await withTenant(PERMISSIONS.ACCOUNT_CREATE, async (tx, ctx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenantId + ":account-identities"}, 0))`)
      const parentAccountId = accountInput.parentAccountId || null
      if (parentAccountId) await assertParentValid(tx, ctx, parentAccountId)
      const parentFamily = parentAccountId
        ? await getAccountFamily(tx, ctx.tenantId, parentAccountId)
        : null
      const [parentRow] = parentAccountId
        ? await tx
            .select({ ownerMemberId: accounts.ownerMemberId })
            .from(accounts)
            .where(and(eq(accounts.id, parentAccountId), isNull(accounts.deletedAt)))
            .limit(1)
        : []
      await assertRegistrationUnique(
        tx,
        ctx.tenantId,
        normalized.registrationNumber,
        parentFamily?.allAccountIds
      )
      // Duplicate guard: an exact (case-insensitive) name match almost always
      // means the account already exists — block with a pointer instead of
      // silently forking the customer's history across two records.
      const [dup] = await tx
        .select({ name: accounts.name })
        .from(accounts)
        .where(
          and(
            sql`lower(${accounts.name}) = lower(${accountInput.name.trim()})`,
            isNull(accounts.deletedAt)
          )
        )
        .limit(1)
      if (dup) {
        throw new Error(
          `An account named "${dup.name}" already exists — open it instead, or use a distinct name (e.g. add the branch or region).`
        )
      }

      // Only authorized reviewers manually allocate customer identifiers.
      const code = normalizeCode(accountInput.code)
      authorizeAccountCode(code, undefined, ctx.can(PERMISSIONS.ACCOUNT_CODE_MANAGE))
      if (!code) throw new Error("Account code is required")
      await assertCodeUnique(tx, ctx.tenantId, code)
      const { accountType, endUserAccountId, isCustomer } = resolveAccountType(accountInput)
      if (endUserAccountId) await assertEndUserValid(tx, ctx, endUserAccountId)
      const currency = await tenantAccountCurrency(
        tx,
        ctx.tenantId,
        inputWithCurrency.currency
      )

      await validateLocationAddress(tx, ctx.tenantId, accountInput.billingAddress)
      const [created] = await tx
        .insert(accounts)
        .values({
          tenantId: ctx.tenantId,
          ownerMemberId: parentRow?.ownerMemberId ?? ctx.memberId,
          name: normalized.name,
          currency,
          code,
          parentAccountId,
          accountType,
          endUserAccountId,
          isCustomer,
          industry: normalized.industry ?? null,
          website: normalized.website ?? null,
          phone: normalized.phone ?? null,
          registrationNumber: normalized.registrationNumber ?? null,
          billingAddress: cleanAddress(accountInput.billingAddress),
        })
        .returning()
      await logActivity(tx, ctx, {
        entityType: "account",
        entityId: created.id,
        type: "system",
        subject: "Created",
      })
      await writeAudit(tx, ctx, {
        action: "account.create",
        entityType: "account",
        entityId: created.id,
        after: created,
      })
      return created
    })
    revalidatePath("/accounts")
    return row
  })
}

export async function updateAccount(
  id: string,
  input: AccountInput
): Promise<ActionResult<AccountRow>> {
  return runAction(async () => {
    const normalized = normalizeAccountInput(input)

    if (input.parentAccountId && input.parentAccountId === id) {
      throw new Error("An account cannot be its own parent.")
    }

    const row = await withTenant(PERMISSIONS.ACCOUNT_UPDATE, async (tx, ctx) => {
      const [before] = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, id), isNull(accounts.deletedAt)))
        .limit(1)
        .for("update")
      if (!before) throw new Error("Account not found.")

      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, before.ownerMemberId)) {
        throw new Error("FORBIDDEN: not permitted on this account")
      }

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.tenantId + ":account-identities"}, 0))`)
      const parentAccountId = input.parentAccountId || null
      // Reject multi-level cycles (A→B→A) before persisting the new parent.
      if (parentAccountId) await assertParentValid(tx, ctx, parentAccountId, id)
      const currentFamily = await getAccountFamily(tx, ctx.tenantId, id)
      const targetParentFamily = parentAccountId
        ? await getAccountFamily(tx, ctx.tenantId, parentAccountId)
        : null
      const familyIgnoreIds = [
        ...new Set([
          id,
          ...(currentFamily?.allAccountIds ?? []),
          ...(targetParentFamily?.allAccountIds ?? []),
        ]),
      ]
      if (
        normalized.registrationNumber !== before.registrationNumber ||
        parentAccountId !== before.parentAccountId
      ) {
        await assertRegistrationUnique(
          tx,
          ctx.tenantId,
          normalized.registrationNumber,
          familyIgnoreIds
        )
      }
      const code = input.code === undefined ? before.code : normalizeCode(input.code, before.code)
      authorizeAccountCode(code, before.code, ctx.can(PERMISSIONS.ACCOUNT_CODE_MANAGE))
      if (code) await assertCodeUnique(tx, ctx.tenantId, code, id)
      const { accountType, endUserAccountId, isCustomer } = resolveAccountType(input, before.isCustomer)
      if (accountType === "reseller" && isCustomer === null && before.accountType !== "reseller") {
        const [activeDeal] = await tx.execute<{ n: number }>(sql`
          select (
            (select count(*)::int from opportunities where tenant_id = ${ctx.tenantId} and account_id = ${id} and deleted_at is null) +
            (select count(*)::int from funnels where tenant_id = ${ctx.tenantId} and account_id = ${id} and deleted_at is null)
          )::int as n
        `)
        if (activeDeal?.n) {
          throw new Error("Cannot switch this account to Pure Reseller while it has active Opportunities or Funnels.")
        }
      }
      if (endUserAccountId === id) {
        throw new Error("An account cannot be its own end user.")
      }
      if (endUserAccountId) await assertEndUserValid(tx, ctx, endUserAccountId)
      const currency = await tenantAccountCurrency(
        tx,
        ctx.tenantId,
        input.currency
      )

      const [newParentRow] =
        parentAccountId && parentAccountId !== before.parentAccountId
          ? await tx
              .select({ ownerMemberId: accounts.ownerMemberId })
              .from(accounts)
              .where(and(eq(accounts.id, parentAccountId), isNull(accounts.deletedAt)))
              .limit(1)
          : []

      // Owner is full-replace like every other field: an omitted or unchanged
      // ownerMemberId inherits the new parent's owner when reparenting.
      const newOwnerMemberId =
        input.ownerMemberId !== undefined && input.ownerMemberId !== before.ownerMemberId
          ? input.ownerMemberId
          : (newParentRow?.ownerMemberId ?? before.ownerMemberId)
      if (input.ownerMemberId === null && before.ownerMemberId) {
        throw new Error("Assign another owner instead of clearing the account owner.")
      }
      if (newOwnerMemberId && newOwnerMemberId !== before.ownerMemberId) {
        const [targetOwner] = await tx.execute<{ id: string }>(sql`
          select m.id from member m
          left join membership_profiles mp on mp.member_id = m.id and mp.tenant_id = m.organization_id
          where m.id = ${newOwnerMemberId}
            and m.organization_id = ${ctx.tenantId}
            and coalesce(mp.status, 'active') = 'active'
          limit 1
        `)
        if (!targetOwner) throw new Error("Owner must be an active member of this organization.")
      }

      await validateLocationAddress(tx, ctx.tenantId, input.billingAddress, before.billingAddress as BillingAddress | null)
      const updated = {
        name: normalized.name,
        currency,
        code,
        parentAccountId,
        accountType,
        endUserAccountId,
        isCustomer,
        ownerMemberId: newOwnerMemberId,
        industry: normalized.industry ?? null,
        website: normalized.website ?? null,
        phone: normalized.phone ?? null,
        registrationNumber: normalized.registrationNumber ?? null,
        billingAddress: cleanAddress(input.billingAddress),
        updatedAt: new Date(),
      }

      await tx.update(accounts).set(updated).where(eq(accounts.id, id))

      // On an actual owner change, push the new owner through related records
      // so record-scoped access stays consistent. Legacy accounts without an
      // owner have no valid owner to propagate until one is assigned.
      if (
        newOwnerMemberId &&
        newOwnerMemberId !== before.ownerMemberId
      ) {
        const cascaded = await cascadeAccountOwner(
          tx,
          ctx.tenantId,
          id,
          newOwnerMemberId,
          { previousOwnerMemberId: before.ownerMemberId, accountType: before.accountType }
        )
        await writeAudit(tx, ctx, {
          action: "account.owner_cascaded",
          entityType: "account",
          entityId: id,
          before: { ownerMemberId: before.ownerMemberId },
          after: { newOwnerMemberId, ...cascaded },
        })
      }

      await recordChanges(tx, ctx, {
        entityType: "account",
        registryKey: "account",
        entityId: id,
        before,
        after: { ...before, ...updated },
        subject: "Account updated",
      })
      return { ...before, ...updated }
    }, { deadlockRetries: 2 })
    revalidatePath("/accounts")
    revalidatePath(`/accounts/${id}`)
    revalidatePath("/persons")
    revalidatePath("/opportunities")
    revalidatePath("/funnel")
    revalidatePath("/quotations")
    revalidatePath("/projects")
    revalidatePath("/approvals")
    revalidatePath("/payment-milestones")
    revalidatePath("/sales-orders")
    revalidatePath("/dashboard")
    return row
  })
}

export async function deleteAccount(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    void id
    await withTenant(PERMISSIONS.ACCOUNT_DELETE, async () => {
      throw new Error("Use Void to request reviewed cancellation")
    })
  })
}

/**
 * Parent-account options for a form. Excludes the given account itself and all
 * of its descendants, so a parent can never be picked that would form a cycle.
 */
export async function listParentOptions(
  excludeId?: string
): Promise<{ id: string; name: string }[]> {
  return withTenant(PERMISSIONS.ACCOUNT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const rows = await tx
      .select({
        id: accounts.id,
        name: accounts.name,
        parentAccountId: accounts.parentAccountId,
      })
      .from(accounts)
      .where(
        and(isNull(accounts.deletedAt), accountReadScope(visible))
      )
      .orderBy(asc(accounts.name))
      .limit(LIST_LIMIT)

    if (!excludeId) return rows.map(({ id, name }) => ({ id, name }))

    // Build the descendant set of excludeId (self + transitive children) and
    // drop it from the options — picking any of them would create a cycle.
    const childrenOf = new Map<string, string[]>()
    for (const r of rows) {
      if (!r.parentAccountId) continue
      const arr = childrenOf.get(r.parentAccountId)
      if (arr) arr.push(r.id)
      else childrenOf.set(r.parentAccountId, [r.id])
    }
    const excluded = new Set<string>([excludeId])
    const stack = [excludeId]
    while (stack.length) {
      const cur = stack.pop() as string
      for (const child of childrenOf.get(cur) ?? []) {
        if (!excluded.has(child)) {
          excluded.add(child)
          stack.push(child)
        }
      }
    }

    return rows
      .filter((r) => !excluded.has(r.id))
      .map(({ id, name }) => ({ id, name }))
  })
}
