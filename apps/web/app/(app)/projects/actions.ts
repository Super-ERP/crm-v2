"use server"
import { validateBillingSchedule } from "@/lib/billing-schedule"

import { lockRecordVoidGraph } from "@/server/services/record-void-lock"
import {relatedQueryRegistry,relationshipSortColumns} from "@/server/services/table-controls/relationships"

import { enrichTableRows } from "@/server/services/table-controls/dataset-fields"

import { getTableFields } from "@/lib/table-controls/registry"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"

import { activeProjectCodeFunnel } from "@/server/services/project-code-visibility"
import { resolveDeliveryCode, validateDeliverySource, reusableDeliveryProject } from "@/lib/project-delivery-code"
import { getAccountFamily } from "@/server/services/account-family"
import { milestoneReadScope } from "@/server/services/milestone-access"
import { milestoneStatusForFunnel } from "@/server/services/milestone-status"

import { getTableColumns, and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { revalidateMilestoneViews } from "@/lib/revalidate-milestone-views"
import { revalidatePath } from "next/cache"
import { withModule, type Tx } from "@/lib/actions"
import { requireEntitledModule } from "@/lib/modules.server"
import { PERMISSIONS } from "@/lib/permissions"
import {
  projects,
  projectStatus,
  accounts,
  funnels,
  quotations,
  member,
  user,
  paymentMilestones,
  paymentMilestoneStatus,
  tenantSettings,
  intercompanyDeals,
} from "@/db/schema"
import { toDateString } from "@/lib/dates"
import { nextProjectCode, isDuplicateNumberError } from "@/server/services/numbering"
import { tenantDefaultCurrency } from "@/server/services/tenant-currency"
import { logActivity } from "@/server/services/activity"
import { opportunityNetValue } from "@/server/services/value"
import { canTransitionPaymentMilestone } from "@/lib/payment-milestone-lifecycle"
import { writeAudit } from "@/server/audit"
import { recordChanges } from "@/server/services/changes/record"
import { runAction, type ActionResult } from "@/lib/action-result"
import {
  visibleMemberIds,
  ownerScope,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"

export type ProjectRow = typeof projects.$inferSelect
export type ProjectStatus = (typeof projectStatus.enumValues)[number]

export type ProjectListItem = {
  id: string
  projectCode: string
  name: string
  accountId: string
  accountName: string | null
  funnelId: string | null
  opportunityName: string | null
  status: ProjectStatus
  value: string | null
  currency: string
  startDate: string | null
}

export type ProjectDetail = {
  project: ProjectRow
  accountName: string | null
  opportunityName: string | null
  quotationNumber: string | null
  ownerName: string | null
  /** Whether the caller may edit this project — mirrors updateProject's own
   *  ownership check, so the Edit button never appears only to be denied. */
  canEdit: boolean
  relatedFunnels: { id: string; name: string }[]
}

export type ProjectCodeNature = "auto" | "manual"

export type ProjectCreateInput = {
  name: string
  accountId: string
  funnelId?: string
  quotationId?: string
  value?: string
  /** ISO-4217 currency carried from the source opportunity/quotation; MYR if absent. */
  currency?: string
  startDate?: string
  status?: string
  /** "auto" (system-generated) or "manual" (user-entered). Defaults to "auto". */
  codeNature?: ProjectCodeNature
  /** Required when codeNature is "manual"; ignored otherwise. */
  projectCode?: string
  /**
   * Project-nature code chosen from the tenant's product_types picklist. Used as
   * the PROJECTNATURE segment of an auto-generated code and snapshotted onto the
   * project so its code stays stable if the picklist later changes.
   */
  projectNatureCode?: string
  /**
   * Set when this project delivers an INBOUND intercompany deal (the current
   * tenant is the handling partner). Validated to be a deal actually assigned
   * to this tenant.
   */
  intercompanyDealId?: string | null
}

export type ProjectUpdateInput = {
  name?: string
  accountId?: string
  funnelId?: string | null
  quotationId?: string | null
  value?: string | null
  startDate?: string | null
  status?: string
  notes?: string | null
}

/** All non-deleted projects with denormalized account + funnel names, newest first. */
export async function listProjectPage(input: ServerTableQuery): Promise<{ rows: ProjectListItem[]; total: number }> {
  return withModule("projects", PERMISSIONS.PROJECT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const { limit, offset, query } = normalizeRecordListQuery(input,
      ["projectCode", "name", "accountName", "status", "value", "opportunityName"], ["status"],getTableFields("projects"))
    const search = query.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
    const statuses = query.selections.status?.filter((value): value is (typeof projectStatus.enumValues)[number] => projectStatus.enumValues.includes(value as (typeof projectStatus.enumValues)[number]))
    const relatedFields=await relatedQueryRegistry(tx,ctx,"projects",query.filterTree,query.sorting)
  const tableFieldColumns = {projectCode:projects.projectCode,name:projects.name,accountName:accounts.name,status:projects.status,value:projects.value,opportunityName:funnels.name}
    const where = and(recordFilterRelated("projects",query.filterTree,tableFieldColumns,relatedFields,{currency:projects.currency}),isNull(projects.deletedAt), ownerScope(projects.ownerMemberId, visible),
      search ? or(ilike(projects.projectCode, search), ilike(projects.name, search), ilike(accounts.name, search), ilike(funnels.name, search)) : undefined,
      statuses?.length ? inArray(projects.status, statuses) : undefined)
    const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns,  projectCode: projects.projectCode, name: projects.name, accountName: accounts.name, status: projects.status, value: projects.value, opportunityName: funnels.name }
    const sortColumn = query.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
    const ordering = sortColumn ? query.sort?.desc ? desc(sortColumn) : asc(sortColumn) : desc(projects.createdAt)
    const [rows, totalRows] = await Promise.all([tx
      .select({
        id: projects.id,
        projectCode: projects.projectCode,
        name: projects.name,
        accountId: projects.accountId,
        accountName: accounts.name,
        funnelId: projects.funnelId,
        opportunityName: funnels.name,
        status: projects.status,
        value: projects.value,
        currency: projects.currency,
        startDate: projects.startDate,
      })
      .from(projects)
      .leftJoin(accounts, eq(projects.accountId, accounts.id))
      .leftJoin(funnels, eq(projects.funnelId, funnels.id))
      .where(where)
      .orderBy(...recordSort(query.sorting,sortColumns,ordering, "projects"), desc(projects.id))
      .limit(limit).offset(offset),
      tx.select({ count: sql<number>`count(*)::int` }).from(projects)
        .leftJoin(accounts, eq(projects.accountId, accounts.id))
        .leftJoin(funnels, eq(projects.funnelId, funnels.id)).where(where),
    ])
    return { rows: await enrichTableRows(tx, "projects", rows, ctx.tenantId), total: totalRows[0]?.count ?? 0 }
  })
}

/** Full detail for one project with linked account / funnel / quotation / owner. */
export async function getProject(id: string): Promise<ProjectDetail | null> {
  return withModule("projects", PERMISSIONS.PROJECT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [row] = await tx
      .select({
        project: projects,
        accountName: accounts.name,
        opportunityName: funnels.name,
        quotationNumber: quotations.quoteNumber,
        ownerName: user.name,
      })
      .from(projects)
      .leftJoin(accounts, eq(projects.accountId, accounts.id))
      .leftJoin(funnels, eq(projects.funnelId, funnels.id))
      .leftJoin(quotations, eq(projects.quotationId, quotations.id))
      .leftJoin(member, eq(projects.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .where(and(eq(projects.id, id), isNull(projects.deletedAt)))
      .limit(1)
    if (!row) return null
    if (!ownsOrManages(visible, row.project.ownerMemberId)) return null
    const family = await getAccountFamily(tx, ctx.tenantId, row.project.accountId)
    return {
      relatedFunnels: await tx.select({ id: funnels.id, name: funnels.name }).from(funnels)
        .where(and(isNull(funnels.deletedAt), inArray(funnels.accountId, family?.allAccountIds ?? [row.project.accountId]),
          ownerScope(funnels.ownerMemberId, visible),
          or(row.project.funnelId ? eq(funnels.id, row.project.funnelId) : undefined, eq(funnels.projectCode, row.project.projectCode))))
        .orderBy(asc(funnels.name)),
      project: row.project,
      accountName: row.accountName,
      opportunityName: row.opportunityName,
      quotationNumber: row.quotationNumber,
      ownerName: row.ownerName,
      canEdit:
        canManageAllRecords(ctx) ||
        ownsOrManages(visible, row.project.ownerMemberId),
    }
  })
}

function isStatus(v: string | undefined): v is ProjectStatus {
  return !!v && (projectStatus.enumValues as readonly string[]).includes(v)
}

export async function createProject(
  input: ProjectCreateInput
): Promise<ActionResult<{ id: string; projectCode: string }>> {
  return runAction(async () => {
  if (input.intercompanyDealId) await requireEntitledModule("finance")
  const created = await withModule(
    "projects",
    PERMISSIONS.PROJECT_CREATE,
    async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
      const [acct] = await tx
        .select({ code: accounts.code, ownerMemberId: accounts.ownerMemberId })
        .from(accounts)
        .where(and(eq(accounts.id, input.accountId), isNull(accounts.deletedAt)))
        .limit(1)
        .for("share")
      if (!acct) throw new Error("Account not found")
      if (!acct.ownerMemberId) throw new Error("Assign an account owner before creating a project.")
      const visible = await visibleMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(visible, acct.ownerMemberId)) {
        throw new Error("FORBIDDEN: not permitted on this account")
      }

      // Lock the source before resolving its identity or allocating any counter.
      const [source] = input.funnelId ? await tx.select({ ...getTableColumns(funnels), projectCodeActive: activeProjectCodeFunnel() }).from(funnels)
        .where(and(eq(funnels.id, input.funnelId), isNull(funnels.deletedAt)))
        .limit(1).for("update") : []
      if (input.funnelId && !source) throw new Error("Source funnel not found")
      if (source && !ownsOrManages(visible, source.ownerMemberId)) throw new Error("FORBIDDEN: source funnel")
      if (source && !source.projectCodeActive) throw new Error("Source funnel must be at Commit (4A) or Closed Won before assigning a project code")
      let cachedFamilyIds: string[] | null | undefined
      const allowedFamilyAccounts = async () => {
        if (cachedFamilyIds === undefined) {
          cachedFamilyIds = (await getAccountFamily(tx, ctx.tenantId, input.accountId))?.allAccountIds ?? null
        }
        return cachedFamilyIds ?? undefined
      }
      const [quote] = input.quotationId ? await tx.select({ funnelId: quotations.funnelId }).from(quotations)
        .where(and(eq(quotations.id, input.quotationId), isNull(quotations.deletedAt))).limit(1) : []
      if (input.quotationId && !quote) throw new Error("Selected quotation not found")
      validateDeliverySource(
        input.accountId,
        source ?? null,
        quote ?? null,
        source && source.accountId !== input.accountId ? await allowedFamilyAccounts() : undefined
      )

      // An intercompany-delivery project must reference a deal actually
      // assigned to THIS tenant as handling partner (the two-sided RLS lets
      // us read it; the partner predicate pins the direction).
      if (input.intercompanyDealId) {
        const [deal] = await tx
          .select({ id: intercompanyDeals.id })
          .from(intercompanyDeals)
          .where(
            and(
              eq(intercompanyDeals.id, input.intercompanyDealId),
              eq(intercompanyDeals.partnerTenantId, ctx.tenantId)
            )
          )
          .limit(1)
        if (!deal)
          throw new Error(
            "The intercompany deal was not found or is not assigned to this entity."
          )
      }

      if (source?.projectCode) {
        await resolveDeliveryCode(source.projectCode, input.codeNature === "manual" ? input.projectCode : undefined, async () => "")
        const existingProjects = await tx.select().from(projects)
          .where(and(eq(projects.tenantId, ctx.tenantId), isNull(projects.deletedAt),
            or(eq(projects.projectCode, source.projectCode), eq(projects.funnelId, source.id)))).limit(2)
        if (existingProjects.some((project) => project.projectCode !== source.projectCode)) throw new Error("Project code conflict: the source funnel already has a delivery project with a different code")
        const existing = existingProjects[0]
        if (existing) {
          reusableDeliveryProject(
            existing,
            input.accountId,
            ownsOrManages(visible, existing.ownerMemberId),
            existing.accountId !== input.accountId ? await allowedFamilyAccounts() : undefined
          )
          if (input.intercompanyDealId && existing.intercompanyDealId !== input.intercompanyDealId) throw new Error("Project code conflict: different intercompany deal")
          return { id: existing.id, projectCode: existing.projectCode }
        }
      }
      if (source && !source.projectCode) {
        const [existing] = await tx.select().from(projects)
          .where(and(eq(projects.tenantId, ctx.tenantId), eq(projects.funnelId, source.id), isNull(projects.deletedAt))).limit(1)
        if (existing) {
          reusableDeliveryProject(
            existing,
            input.accountId,
            ownsOrManages(visible, existing.ownerMemberId),
            existing.accountId !== input.accountId ? await allowedFamilyAccounts() : undefined
          )
          await resolveDeliveryCode(existing.projectCode, input.codeNature === "manual" ? input.projectCode : undefined, async () => "")
          if (input.intercompanyDealId && existing.intercompanyDealId !== input.intercompanyDealId) throw new Error("Project code conflict: different intercompany deal")
          await tx.update(funnels).set({ projectCode: existing.projectCode, updatedAt: new Date() })
            .where(and(isNull(funnels.deletedAt), and(eq(funnels.id, source.id), isNull(funnels.projectCode))))
          return { id: existing.id, projectCode: existing.projectCode }
        }
      }

      // Default to "auto" so the funnel "create project" path (and any caller
      // that omits codeNature) keeps auto-generating as before.
      const codeNature: ProjectCodeNature =
        input.codeNature === "manual" ? "manual" : "auto"

      // Snapshotted onto the project (both natures) so the resolved project-nature
      // code stays stable even if the tenant later edits its picklist. Derived
      // upstream from the source quotation/funnel; fall back to a safe "GEN"
      // rather than blocking when nothing resolved (matches nextProjectCode).
      const projectNatureCode = (input.projectNatureCode ?? "").trim() || "GEN"

      let projectCode: string
      if (source?.projectCode) {
        projectCode = source.projectCode
      } else if (codeNature === "manual") {
        projectCode = (input.projectCode ?? "").trim()
        if (!projectCode) throw new Error("Project code is required")
        // Enforce per-tenant uniqueness up front for a friendly message.
        const [clash] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.tenantId, ctx.tenantId),
              eq(projects.projectCode, projectCode)
            )
          )
          .limit(1)
        if (clash) throw new Error("Project code already exists")
      } else {
        // Foundation backfills account codes, but guard the gap: without a code
        // the ACCOUNTCODE segment would silently fall back, so block and tell
        // the user to set it rather than mint an ambiguous code.
        if (!acct.code) {
          throw new Error(
            "This account has no account code yet. Set the account's code before creating a project."
          )
        }
        // Key the code's year to the deal's contract/license year (the source
        // funnel's projectYear), then the project start date, else the current
        // year (nextProjectCode's fallback).
        let contractYear: number | null = null
        if (input.funnelId) {
          const [srcOpp] = await tx
            .select({ projectYear: funnels.projectYear })
            .from(funnels)
            .where(and(isNull(funnels.deletedAt), eq(funnels.id, input.funnelId)))
            .limit(1)
          contractYear = srcOpp?.projectYear ?? null
        }
        if (!contractYear && input.startDate) {
          const y = Number(input.startDate.slice(0, 4))
          if (Number.isFinite(y) && y > 0) contractYear = y
        }
        projectCode = await nextProjectCode(tx, ctx, {
          accountCode: acct.code,
          projectNatureCode,
          year: contractYear,
        })
      }

      let row: { id: string; projectCode: string }
      try {
        ;[row] = await tx
          .insert(projects)
          .values({
            tenantId: ctx.tenantId,
            projectCode,
            codeNature,
            projectNatureCode: projectNatureCode || null,
            name: input.name,
            accountId: input.accountId,
            funnelId: input.funnelId || null,
            quotationId: input.quotationId || null,
            intercompanyDealId: input.intercompanyDealId || null,
            ownerMemberId: acct.ownerMemberId,
            status: isStatus(input.status) ? input.status : "planning",
            value: input.value ? input.value : null,
            // Carry the source deal currency through; fall back to the tenant's
            // configured default currency (not a hardcoded MYR) when the caller
            // has none to propagate.
            currency:
              input.currency || (await tenantDefaultCurrency(tx, ctx.tenantId)),
            startDate: input.startDate || null,
          })
          .returning({ id: projects.id, projectCode: projects.projectCode })
      } catch (e) {
        // A minted/entered project code that collides with an existing one
        // (e.g. the tenant's "Next number" was set too low). Surface a friendly
        // retry instead of the raw unique-constraint error.
        if (isDuplicateNumberError(e)) {
          throw new Error(
            codeNature === "manual"
              ? "Project code already exists. Choose a different code."
              : "Could not assign a unique project code — please try again or raise the project Next number in Settings."
          )
        }
        throw e
      }

      if (source && !source.projectCode) {
        await tx.update(funnels).set({ projectCode, updatedAt: new Date() })
          .where(and(isNull(funnels.deletedAt), and(eq(funnels.id, source.id), isNull(funnels.projectCode))))
      }

      await logActivity(tx, ctx, {
        entityType: "project",
        entityId: row.id,
        type: "system",
        subject: "Project created",
      })

      await writeAudit(tx, ctx, {
        action: "project.created",
        entityType: "project",
        entityId: row.id,
        after: {
          projectCode: row.projectCode,
          value: input.value ?? null,
          currency: input.currency ?? "MYR",
        },
      })

      return row
    }
  )
  revalidatePath("/projects")
  return created
  })
}

export async function updateProject(
  id: string,
  input: ProjectUpdateInput
): Promise<ActionResult<void>> {
  return runAction(async () => {
  await withModule("projects", PERMISSIONS.PROJECT_UPDATE, async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
    // Lock the project row so this value edit serializes against concurrent
    // milestone writes (which also lock it) before reconciling allocation.
    const [before] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), isNull(projects.deletedAt)))
      .limit(1)
      .for("update")
    if (!before) throw new Error("Project not found")

    const visible = await manageableMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, before.ownerMemberId)) {
      throw new Error("FORBIDDEN: not permitted on this project")
    }

    const nextAccountId = input.accountId ?? before.accountId
    const [account] = await tx.select({ ownerMemberId: accounts.ownerMemberId }).from(accounts)
      .where(and(eq(accounts.id, nextAccountId), isNull(accounts.deletedAt))).limit(1)
    if (!account || !ownsOrManages(visible, account.ownerMemberId)) throw new Error("FORBIDDEN: account")
    const funnelId = input.funnelId === undefined ? before.funnelId : input.funnelId
    const quotationId = input.quotationId === undefined ? before.quotationId : input.quotationId
    const [source] = funnelId ? await tx.select({ ...getTableColumns(funnels), projectCodeActive: activeProjectCodeFunnel() }).from(funnels)
      .where(and(eq(funnels.id, funnelId), isNull(funnels.deletedAt))).limit(1).for("update") : []
    if (funnelId && (!source || !ownsOrManages(visible, source.ownerMemberId))) throw new Error("FORBIDDEN: source funnel")
    if (source && !source.projectCodeActive && (funnelId !== before.funnelId || quotationId !== before.quotationId || nextAccountId !== before.accountId)) throw new Error("Source funnel must be at Commit (4A) or Closed Won before assigning a project code")
    const [quote] = quotationId ? await tx.select({ funnelId: quotations.funnelId }).from(quotations)
      .where(and(eq(quotations.id, quotationId), isNull(quotations.deletedAt))).limit(1) : []
    if (quotationId && !quote) throw new Error("Selected quotation not found")
    const family =
      source && source.accountId !== nextAccountId
        ? await getAccountFamily(tx, ctx.tenantId, nextAccountId)
        : null
    validateDeliverySource(nextAccountId, source ?? null, quote ?? null, family?.allAccountIds)
    if (source?.projectCode && source.projectCode !== before.projectCode) throw new Error("Project code must match the source funnel code")
    if (source) {
      const [linkedProject] = await tx.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.tenantId, ctx.tenantId), eq(projects.funnelId, source.id),
          ne(projects.id, before.id), isNull(projects.deletedAt))).limit(1)
      if (linkedProject) throw new Error("Project code conflict: the source funnel already has another delivery project")
    }
    if (source?.projectCodeActive && !source.projectCode) await tx.update(funnels).set({ projectCode: before.projectCode, updatedAt: new Date() }).where(and(isNull(funnels.deletedAt), and(eq(funnels.id, source.id), isNull(funnels.projectCode))))

    const nextValue =
      input.value === undefined
        ? before.value
        : input.value
          ? input.value
          : null

    // Value can't be lowered below the total already allocated to milestones,
    // otherwise the project silently becomes over-allocated.
    if (nextValue != null) {
      const allocated = await allocatedTotal(tx, id)
      if (cents(allocated) > cents(Number(nextValue))) {
        throw new Error(
          "Project value cannot be lower than the total already allocated to milestones."
        )
      }
    }

    if (input.status === "cancelled" && before.status !== "cancelled") {
      throw new Error("Use Void to cancel a project so linked Sales Orders, milestones, and finance docs are checked safely.")
    }

    const updated = {
      name: input.name ?? before.name,
      accountId: input.accountId ?? before.accountId,
      funnelId:
        input.funnelId === undefined
          ? before.funnelId
          : input.funnelId || null,
      quotationId:
        input.quotationId === undefined
          ? before.quotationId
          : input.quotationId || null,
      status: isStatus(input.status) ? input.status : before.status,
      value: nextValue,
      startDate:
        input.startDate === undefined
          ? before.startDate
          : input.startDate || null,
      notes:
        input.notes === undefined ? before.notes : input.notes || null,
      updatedAt: new Date(),
    }

    await tx.update(projects).set(updated).where(and(isNull(projects.deletedAt), eq(projects.id, id)))

    await recordChanges(tx, ctx, {
      entityType: "project",
      registryKey: "project",
      entityId: id,
      before,
      after: { ...before, ...updated },
      subject: "Project updated",
    })
  })
  revalidatePath("/projects")
  revalidatePath(`/projects/${id}`)
  })
}

export async function deleteProject(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    void id
    await withModule("projects", PERMISSIONS.PROJECT_DELETE, async () => {
      throw new Error("Use Void to request reviewed cancellation")
    })
  })
}

export type QuotationLinkOption = {
  id: string
  quoteNumber: string
  status: string
  total: string
  currency: string
}

/** Quotations under a funnel, offered as link targets in the project
 *  edit dialog. A quotation belongs to one funnel, so the pickable set is
 *  the project's own funnel; RLS already scopes to this tenant. Won first,
 *  then live approved quotes. */
export async function listQuotationLinkOptions(
  funnelId: string
): Promise<QuotationLinkOption[]> {
  return withModule("projects", PERMISSIONS.PROJECT_UPDATE, async (tx) => {
    return tx
      .select({
        id: quotations.id,
        quoteNumber: quotations.quoteNumber,
        status: quotations.status,
        total: quotations.total,
        currency: quotations.currency,
      })
      .from(quotations)
      .where(
        and(
          eq(quotations.funnelId, funnelId),
          isNull(quotations.deletedAt)
        )
      )
      .orderBy(
        sql`case when ${quotations.status} = 'won' then 0 when ${quotations.status} = 'approved' and ${quotations.bomSupersededAt} is null then 1 else 2 end`,
        asc(quotations.quoteNumber)
      )
  })
}

/** Open funnels (pipelines) for the create-form picker, with their account. */
export async function listOpportunityOptions(): Promise<
  { id: string; name: string; accountId: string }[]
> {
  return withModule("projects", PERMISSIONS.PROJECT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    return tx
      .select({
        id: funnels.id,
        name: funnels.name,
        accountId: funnels.accountId,
      })
      .from(funnels)
      .where(
        and(
          isNull(funnels.deletedAt),
          activeProjectCodeFunnel(),
          ownerScope(funnels.ownerMemberId, visible)
        )
      )
      .orderBy(asc(funnels.name))
  })
}

export type ProjectNatureOption = { code: string; name: string }

export type ProjectCreateMeta = {
  /** Tenant-managed project-nature picklist for the required Project Nature field. */
  projectNatures: ProjectNatureOption[]
  /** ENTITY segment of the project code (tenant_settings.entityCode). */
  entityCode: string
  /** Current local calendar year — the YY segment of the live code preview. */
  year: number
  /** Visible accounts' short codes, keyed by account id, for the live preview. */
  accountCodes: Record<string, string>
}

/**
 * Bundle of tenant data the create form needs to render the Project Nature picker
 * and the live project-code preview ({YY}-{ENTITY}-{ACCOUNTCODE}-{TYPE}-###).
 */
export async function listProjectCreateMeta(): Promise<ProjectCreateMeta> {
  return withModule("projects", PERMISSIONS.PROJECT_CREATE, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [s] = await tx
      .select({
        projectNatures: tenantSettings.projectNatures,
        entityCode: tenantSettings.entityCode,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)

    const accts = await tx
      .select({ id: accounts.id, code: accounts.code })
      .from(accounts)
      .where(
        and(isNull(accounts.deletedAt), ownerScope(accounts.ownerMemberId, visible))
      )
    const accountCodes: Record<string, string> = {}
    for (const a of accts) if (a.code) accountCodes[a.id] = a.code

    return {
      projectNatures: s?.projectNatures ?? [],
      entityCode: s?.entityCode ?? "",
      year: Number(toDateString().slice(0, 4)),
      accountCodes,
    }
  })
}

export type ProjectPrefill = {
  projectCode: string | null
  accountId: string
  accountName: string | null
  value: string
  /** Source deal currency, propagated to the project so it isn't defaulted to MYR. */
  currency: string
  quotationId: string | null
  quoteNumber: string | null
  opportunityName: string
  /**
   * Project-nature code DERIVED for the project, snapshotted from the source
   * quotation when present, else the funnel's default, else the tenant's first
   * project nature. Empty string when nothing resolves (form treats it as a
   * prefilled-but-editable suggestion; createProject defaults to "GEN").
   */
  projectNatureCode: string
  /** Source deal's contract/license year — drives the project code's year segment. */
  projectYear: number | null
}

/**
 * Prefill a new project from a funnel (opportunity). Value, quotationId and
 * quoteNumber are derived from the opportunity's net (ex-tax) deal value via
 * the shared value service — i.e. the source quotation. The account is read
 * from the opportunity so the form can preselect it. The project-nature code is
 * derived from that source quotation (fallback: the funnel's product_type_code,
 * then the tenant's first project nature) so the form prefills it editable.
 */
export async function prefillFromOpportunity(
  funnelId: string
): Promise<ProjectPrefill | null> {
  return withModule("projects", PERMISSIONS.PROJECT_CREATE, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [opp] = await tx
      .select({
        id: funnels.id,
        name: funnels.name,
        accountId: funnels.accountId,
        accountName: accounts.name,
        currency: funnels.currency,
        projectNatureCode: funnels.projectNatureCode,
        projectYear: funnels.projectYear,
        projectCode: funnels.projectCode,
        ownerMemberId: funnels.ownerMemberId,
      })
      .from(funnels)
      .leftJoin(accounts, eq(funnels.accountId, accounts.id))
      .where(
        and(
          eq(funnels.id, funnelId),
          isNull(funnels.deletedAt),
          activeProjectCodeFunnel()
        )
      )
      .limit(1)
    if (!opp) return null
    if (!ownsOrManages(visible, opp.ownerMemberId)) throw new Error("FORBIDDEN")

    const { value, fromQuoteId, quoteNumber } = await opportunityNetValue(
      tx,
      funnelId
    )

    // Derive the project nature: the accepted/source quotation snapshot wins, then
    // the funnel's default, then the tenant's first configured project nature.
    let projectNatureCode: string | null = null
    if (fromQuoteId) {
      const [q] = await tx
        .select({ code: quotations.projectNatureCode })
        .from(quotations)
        .where(eq(quotations.id, fromQuoteId))
        .limit(1)
      projectNatureCode = q?.code ?? null
    }
    if (!projectNatureCode) projectNatureCode = opp.projectNatureCode ?? null
    if (!projectNatureCode) {
      const [s] = await tx
        .select({ projectNatures: tenantSettings.projectNatures })
        .from(tenantSettings)
        .where(eq(tenantSettings.organizationId, ctx.tenantId))
        .limit(1)
      projectNatureCode = s?.projectNatures?.[0]?.code ?? null
    }

    return {
      projectCode: opp.projectCode,
      accountId: opp.accountId,
      accountName: opp.accountName,
      value,
      currency: opp.currency,
      quotationId: fromQuoteId,
      quoteNumber,
      opportunityName: opp.name,
      projectNatureCode: projectNatureCode ?? "",
      projectYear: opp.projectYear ?? null,
    }
  })
}

// ── Payment milestones ──────────────────────────────────────────────────────

export type MilestoneRow = typeof paymentMilestones.$inferSelect
export type MilestoneStatus = (typeof paymentMilestoneStatus.enumValues)[number]

export type MilestoneItem = {
  id: string
  projectId: string | null
  quotationId: string | null
  title: string
  description?: string | null
  expectedInvoiceMonth?: string | null
  expectedInvoiceYear?: number | null
  amount: string
  dueDate: string | null
  status: MilestoneStatus
  sortOrder: number
}

export type MilestoneCreateInput = {
  projectId: string
  title: string
  description?: string | null
  expectedInvoiceMonth?: string | null
  expectedInvoiceYear?: number | null
  amount?: string | null
  dueDate?: string | null
}

export type MilestoneUpdateInput = {
  title?: string
  description?: string | null
  expectedInvoiceMonth?: string | null
  expectedInvoiceYear?: number | null
  amount?: string | null
  dueDate?: string | null
  status?: string
}

function isMilestoneStatus(v: string | undefined): v is MilestoneStatus {
  return (
    !!v && (paymentMilestoneStatus.enumValues as readonly string[]).includes(v)
  )
}

/** Sum of milestone amounts for a project, optionally excluding one milestone. */
async function allocatedTotal(
  tx: Tx,
  projectId: string,
  excludeId?: string
): Promise<number> {
  const [row] = await tx
    .select({
      total: sql<string>`coalesce(sum(${paymentMilestones.amount}), 0)`,
    })
    .from(paymentMilestones)
    .where(and(isNull(paymentMilestones.deletedAt),
      excludeId
        ? and(
            eq(paymentMilestones.projectId, projectId),
            ne(paymentMilestones.id, excludeId)
          )
        : eq(paymentMilestones.projectId, projectId)
    ))
  return Number(row?.total ?? 0)
}

/** Whole-cent comparison to avoid float drift when reconciling money. */
const cents = (n: number) => Math.round(n * 100)

/** All milestones for a project, ordered by sortOrder then creation. */
export async function listMilestones(
  projectId: string
): Promise<MilestoneItem[]> {
  return withModule("projects", PERMISSIONS.PROJECT_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [project] = await tx
      .select({ ownerMemberId: projects.ownerMemberId })
      .from(projects)
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1)
    if (!project) return []
    if (!ownsOrManages(visible, project.ownerMemberId)) return []

    const rows = await tx
      .select({
        id: paymentMilestones.id,
        projectId: paymentMilestones.projectId,
        quotationId: paymentMilestones.quotationId,
        title: paymentMilestones.title,
        description: paymentMilestones.description,
        expectedInvoiceMonth: paymentMilestones.expectedInvoiceMonth,
        expectedInvoiceYear: paymentMilestones.expectedInvoiceYear,
        amount: paymentMilestones.amount,
        dueDate: paymentMilestones.dueDate,
        status: paymentMilestones.status,
        sortOrder: paymentMilestones.sortOrder,
      })
      .from(paymentMilestones)
      .where(and(isNull(paymentMilestones.deletedAt), and(eq(paymentMilestones.projectId, projectId), await milestoneReadScope(tx, ctx))))
      .orderBy(asc(paymentMilestones.sortOrder), asc(paymentMilestones.createdAt))
    return rows
  })
}

export async function createMilestone(
  input: MilestoneCreateInput
): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
  const created = await withModule(
    "projects",
    PERMISSIONS.PROJECT_UPDATE,
    async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
      // Lock the project row so concurrent milestone writes on the same
      // project serialize — otherwise two racing inserts could each pass the
      // reconciliation check below and jointly over-allocate.
      const [project] = await tx
        .select({
          id: projects.id,
          value: projects.value,
          funnelId: projects.funnelId,
          quotationId: projects.quotationId,
          ownerMemberId: projects.ownerMemberId,
        })
        .from(projects)
        .where(
          and(eq(projects.id, input.projectId), isNull(projects.deletedAt))
        )
        .limit(1)
        .for("update")
      if (!project) throw new Error("Project not found")

      const visible = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ownsOrManages(visible, project.ownerMemberId)) {
        throw new Error("FORBIDDEN: not permitted on this project")
      }

      const title = input.title.trim()
      if (!title) throw new Error("Title is required")

      const projectValue = project.value ? Number(project.value) : 0
      // Milestones are split by exact amount.
      const amount = input.amount != null && input.amount !== "" ? input.amount : "0"

      validateBillingSchedule([{title,amount,expectedInvoiceMonth:input.expectedInvoiceMonth??'',expectedInvoiceYear:input.expectedInvoiceYear??0}])
      // Reconciliation: total milestone amounts may not exceed the project
      // value (the quotation-derived source of value). Skipped when no value.
      // Only block when this addition actually pushes the total higher (a $0
      // line on an already-over-allocated project is allowed), mirroring update.
      if (projectValue > 0) {
        const existingTotal = await allocatedTotal(tx, input.projectId)
        const newTotal = existingTotal + Number(amount)
        if (
          cents(newTotal) > cents(projectValue) &&
          cents(newTotal) > cents(existingTotal)
        ) {
          throw new Error(
            "Milestones would exceed the project value. Lower the amount or adjust other milestones."
          )
        }
      }

      const [{ maxSort }] = await tx
        .select({
          maxSort: sql<number>`coalesce(max(${paymentMilestones.sortOrder}), -1)`,
        })
        .from(paymentMilestones)
        .where(and(isNull(paymentMilestones.deletedAt), eq(paymentMilestones.projectId, input.projectId)))

      const status = await milestoneStatusForFunnel(tx, project.funnelId)
      const [row] = await tx
        .insert(paymentMilestones)
        .values({
          tenantId: ctx.tenantId,
          projectId: input.projectId,
          quotationId: project.quotationId,
          status,
          title,
          amount,
          description: input.description || null,
          expectedInvoiceMonth: input.expectedInvoiceMonth,
          expectedInvoiceYear: input.expectedInvoiceYear,
          dueDate: input.dueDate || null,
          sortOrder: Number(maxSort) + 1,
        })
        .returning({ id: paymentMilestones.id })

      await logActivity(tx, ctx, {
        entityType: "project",
        entityId: input.projectId,
        type: "system",
        subject: `Milestone added: ${title}`,
      })

      await writeAudit(tx, ctx, {
        action: "milestone.created",
        entityType: "project",
        entityId: input.projectId,
        after: { milestoneId: row.id, title, amount },
      })
      return row
    }
  )
  revalidatePath(`/projects/${input.projectId}`)
  revalidateMilestoneViews()
  return created
  })
}

export async function updateMilestone(
  id: string,
  input: MilestoneUpdateInput
): Promise<ActionResult<void>> {
  return runAction(async () => {
  const projectId = await withModule(
    "projects",
    PERMISSIONS.PROJECT_UPDATE,
    async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
      const [existing] = await tx
        .select()
        .from(paymentMilestones)
        .where(and(isNull(paymentMilestones.deletedAt), eq(paymentMilestones.id, id)))
        .limit(1)
      if (!existing || !existing.projectId) throw new Error("Milestone not found")

      // Lock the project row so concurrent milestone writes serialize against
      // the reconciliation check below (same guard as createMilestone).
      const [project] = await tx
        .select({ value: projects.value, ownerMemberId: projects.ownerMemberId, funnelId: projects.funnelId })
        .from(projects)
        .where(and(isNull(projects.deletedAt), eq(projects.id, (existing.projectId ?? ""))))
        .limit(1)
        .for("update")

      const visible = await manageableMemberIds(tx, ctx)
      if (
        !canManageAllRecords(ctx) &&
        !ownsOrManages(visible, project?.ownerMemberId ?? null)
      ) {
        throw new Error("FORBIDDEN: not permitted on this project")
      }

      if (!project) throw new Error("Project not found")
      const projectValue = project?.value ? Number(project.value) : 0

      // Milestones are split by exact amount; an untouched amount is preserved.
      const nextAmount =
        input.amount === undefined
          ? existing.amount
          : input.amount
            ? input.amount
            : "0"

      if(input.expectedInvoiceMonth!==undefined || input.expectedInvoiceYear!==undefined) validateBillingSchedule([{title:input.title??existing.title,amount:nextAmount,expectedInvoiceMonth:input.expectedInvoiceMonth??existing.expectedInvoiceMonth??'',expectedInvoiceYear:input.expectedInvoiceYear??existing.expectedInvoiceYear??0}])
      const linked=await tx.execute(sql`select 1 from finance_docs where milestone_id=${id} and tenant_id=${ctx.tenantId} and status<>'cancelled' limit 1`)
      const rowLocked = existing.status === 'invoiced' || linked.length > 0
      const rewritingDetails =
        (input.amount !== undefined && cents(Number(nextAmount)) !== cents(Number(existing.amount))) ||
        (input.title !== undefined && input.title.trim() !== existing.title) ||
        (input.description !== undefined && (input.description || null) !== (existing.description || null)) ||
        (input.dueDate !== undefined && (input.dueDate || null) !== (existing.dueDate || null))
      if (rowLocked && rewritingDetails) {
        throw new Error('Milestones with invoice or finance history only allow expected invoice month/year updates.')
      }
      // Reconciliation: block edits that push the milestone total over the
      // project value. Edits that don't raise the total (title/date/status, or
      // lowering an amount) are always allowed, even if already over-allocated.
      if (projectValue > 0) {
        const otherTotal = await allocatedTotal(tx, (existing.projectId ?? ""), id)
        const newTotal = otherTotal + Number(nextAmount)
        const oldTotal = otherTotal + Number(existing.amount)
        if (
          cents(newTotal) > cents(projectValue) &&
          cents(newTotal) > cents(oldTotal)
        ) {
          throw new Error(
            "Milestones would exceed the project value. Lower the amount or adjust other milestones."
          )
        }
      }

      const nextStatus = isMilestoneStatus(input.status)
        ? input.status
        : existing.status
      // Only Pending invoicing → Invoiced is a user-controlled transition.
      if (
        nextStatus !== existing.status &&
        !canTransitionPaymentMilestone(existing.status, nextStatus)
      ) {
        throw new Error("Milestone status cannot move backward.")
      }
      if (nextStatus === "invoiced" && existing.status !== "invoiced") {
        await milestoneStatusForFunnel(tx, project?.funnelId)
      }
      const nextTitle =
        input.title === undefined
          ? existing.title
          : input.title.trim() || existing.title

      await tx
        .update(paymentMilestones)
        .set({
          title: nextTitle,
          amount: nextAmount,
          description: input.description===undefined?existing.description:input.description||null,
          expectedInvoiceMonth: input.expectedInvoiceMonth===undefined?existing.expectedInvoiceMonth:input.expectedInvoiceMonth,
          expectedInvoiceYear: input.expectedInvoiceYear===undefined?existing.expectedInvoiceYear:input.expectedInvoiceYear,
          dueDate:
            input.dueDate === undefined
              ? existing.dueDate
              : input.dueDate || null,
          status: nextStatus,
          updatedAt: new Date(),
        })
        .where(and(isNull(paymentMilestones.deletedAt), eq(paymentMilestones.id, id)))

      await logActivity(tx, ctx, {
        entityType: "project",
        entityId: (existing.projectId ?? ""),
        type: "system",
        subject:
          nextStatus !== existing.status
            ? `Milestone ${nextTitle} marked ${nextStatus}`
            : `Milestone updated: ${nextTitle}`,
      })

      await writeAudit(tx, ctx, {
        action: "milestone.updated",
        entityType: "project",
        entityId: (existing.projectId ?? ""),
        before: { amount: existing.amount, status: existing.status },
        after: { milestoneId: id, amount: nextAmount, status: nextStatus },
      })

      return (existing.projectId ?? "")
    }
  )
  revalidatePath(`/projects/${projectId}`)
  revalidateMilestoneViews()
  })
}

export async function deleteMilestone(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withModule("projects", PERMISSIONS.PROJECT_UPDATE, async () => {
      void id
      throw new Error("Edit the payment plan to remove pending milestones.")
    })
  })
}

export async function reorderMilestones(
  projectId: string,
  order: string[]
): Promise<ActionResult<void>> {
  return runAction(async () => {
  await withModule("projects", PERMISSIONS.PROJECT_UPDATE, async (tx, ctx) => {
      await lockRecordVoidGraph(tx, ctx.tenantId)
    const [project] = await tx
      .select({ ownerMemberId: projects.ownerMemberId })
      .from(projects)
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1)
    if (!project) throw new Error("Project not found")

    const visible = await manageableMemberIds(tx, ctx)
    if (!canManageAllRecords(ctx) && !ownsOrManages(visible, project.ownerMemberId)) {
      throw new Error("FORBIDDEN: not permitted on this project")
    }

    if (new Set(order).size !== order.length) throw new Error("Duplicate milestone order entries")
    for (let i = 0; i < order.length; i++) {
      const [updated] = await tx
        .update(paymentMilestones)
        .set({ sortOrder: i, updatedAt: new Date() })
        .where(and(isNull(paymentMilestones.deletedAt),
          and(
            eq(paymentMilestones.id, order[i]),
            eq(paymentMilestones.projectId, projectId)
          )
        ))
        .returning({ id: paymentMilestones.id })
      if (!updated) throw new Error("Milestone not found or already voided")
    }

    await writeAudit(tx, ctx, {
      action: "milestone.reordered",
      entityType: "project",
      entityId: projectId,
      after: { order },
    })
  })
  revalidatePath(`/projects/${projectId}`)
  revalidateMilestoneViews()
  })
}
