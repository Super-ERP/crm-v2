"use server"
import {relatedQueryRegistry,relationshipSortColumns} from "@/server/services/table-controls/relationships"

import { getTableFields } from "@/lib/table-controls/registry"
import { recordFilterRelated, recordSort } from "@/server/services/table-controls/record-filter"

import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { revalidatePath } from "next/cache"
import { withModule } from "@/lib/actions"
import { canManageAllRecords } from "@/lib/access-scope"
import { PERMISSIONS } from "@/lib/permissions"
import { runAction, type ActionResult } from "@/lib/action-result"
import { writeAudit } from "@/server/audit"
import {
  accounts,
  intercompanyDeals,
  intercompanyDealResponses,
  organization,
  projects,
} from "@/db/schema"

export type IntercompanyResponseValue = "accepted" | "declined"

/**
 * One INBOUND intercompany deal: a deal a sibling entity owns and has assigned
 * to the current entity for delivery. Snapshotted by the origin's sync service
 * (server/services/intercompany.ts); this side only responds (accept/decline)
 * and may spin up a local delivery project.
 */
export type InboundIntercompanyDeal = {
  id: string
  /** The sibling entity that owns the deal (live org name; snapshot-free). */
  originEntityName: string | null
  name: string
  accountName: string | null
  currency: string
  estimatedAmount: string | null
  quotedAmount: string | null
  /** This entity's own share of the deal (percent-of-invoice or a fixed leg). */
  shareType: "percent" | "amount"
  shareValue: string
  /** This entity's own invoicing currency + rate off the deal currency. */
  partnerCurrency: string
  manualFxRate: string | null
  status: string
  stageName: string | null
  expectedCloseDate: string | null
  projectYear: number | null
  updatedAt: Date
  /** This entity's handshake on the assignment, if any. */
  response: IntercompanyResponseValue | null
  responseReason: string | null
  respondedAt: Date | null
  /** Local delivery project created from this deal, if any. */
  projectId: string | null
  projectCode: string | null
}

/**
 * Deals other group entities have assigned to this entity for delivery.
 * RLS on intercompany_deals grants the partner side SELECT; the explicit
 * partner predicate keeps the intent readable (and excludes this entity's own
 * OUTBOUND mirrors, which the same policy would also let it read).
 */
export async function listInboundIntercompanyDealPage(input: ServerTableQuery): Promise<{ rows: InboundIntercompanyDeal[]; total: number }> {
  return withModule("finance", PERMISSIONS.INTERCOMPANY_VIEW, async (tx, ctx) => {
    const { limit, offset, query } = normalizeRecordListQuery(input,
      ["name", "originEntityName", "status", "dealValue", "yourShare", "expectedCloseDate", "updatedAt"], ["status", "response"],getTableFields("intercompany-inbound"))
    const search = query.search ? `%${query.search.replace(/[\\%_]/g, "\\$&")}%` : null
    const responses = query.selections.response?.filter((value): value is IntercompanyResponseValue => value === "accepted" || value === "declined")
    const relatedFields=await relatedQueryRegistry(tx,ctx,"intercompany-inbound",query.filterTree,query.sorting)
    const tableFieldColumns = {name:intercompanyDeals.name,originEntityName:organization.name,status:intercompanyDeals.status,response:intercompanyDealResponses.response,dealValue:sql`coalesce(${intercompanyDeals.quotedAmount},${intercompanyDeals.estimatedAmount},0)`,yourShare:sql`greatest(0,case when ${intercompanyDeals.shareType}='amount' then ${intercompanyDeals.shareValue} else coalesce(${intercompanyDeals.quotedAmount},${intercompanyDeals.estimatedAmount},0)*${intercompanyDeals.shareValue}/100 end)`,project:projects.projectCode,expectedCloseDate:intercompanyDeals.expectedCloseDate}
    const where = and(recordFilterRelated("intercompany-inbound",query.filterTree,tableFieldColumns,relatedFields,{currency:intercompanyDeals.currency,dateOnly:["expectedCloseDate"]}),eq(intercompanyDeals.partnerTenantId, ctx.tenantId),
      search ? or(ilike(intercompanyDeals.name, search), ilike(intercompanyDeals.accountName, search), ilike(organization.name, search)) : undefined,
      query.selections.status?.length ? inArray(intercompanyDeals.status, query.selections.status) : undefined,
      responses?.length ? inArray(intercompanyDealResponses.response, responses) : undefined)
    const dealValue = sql`coalesce(${intercompanyDeals.quotedAmount}, ${intercompanyDeals.estimatedAmount}, 0)`
    const yourShare = sql`greatest(0, case when ${intercompanyDeals.shareType} = 'amount' then ${intercompanyDeals.shareValue} else ${dealValue} * ${intercompanyDeals.shareValue} / 100 end)`
    const sortColumns = { ...relationshipSortColumns(relatedFields), ...tableFieldColumns,  name: intercompanyDeals.name, originEntityName: organization.name, status: intercompanyDeals.status, dealValue, yourShare, expectedCloseDate: intercompanyDeals.expectedCloseDate, updatedAt: intercompanyDeals.updatedAt }
    const sortColumn = query.sort?.id ? sortColumns[query.sort.id as keyof typeof sortColumns] : undefined
    const ordering = sortColumn ? query.sort?.desc ? desc(sortColumn) : asc(sortColumn) : desc(intercompanyDeals.updatedAt)
    const [rows, totalRows] = await Promise.all([tx
      .select({
        id: intercompanyDeals.id,
        originEntityName: organization.name,
        name: intercompanyDeals.name,
        accountName: intercompanyDeals.accountName,
        currency: intercompanyDeals.currency,
        estimatedAmount: intercompanyDeals.estimatedAmount,
        quotedAmount: intercompanyDeals.quotedAmount,
        shareType: intercompanyDeals.shareType,
        shareValue: intercompanyDeals.shareValue,
        partnerCurrency: intercompanyDeals.partnerCurrency,
        manualFxRate: intercompanyDeals.manualFxRate,
        status: intercompanyDeals.status,
        stageName: intercompanyDeals.stageName,
        expectedCloseDate: intercompanyDeals.expectedCloseDate,
        projectYear: intercompanyDeals.projectYear,
        updatedAt: intercompanyDeals.updatedAt,
        response: intercompanyDealResponses.response,
        responseReason: intercompanyDealResponses.reason,
        respondedAt: intercompanyDealResponses.respondedAt,
        projectId: projects.id,
        projectCode: projects.projectCode,
      })
      .from(intercompanyDeals)
      .leftJoin(organization, eq(intercompanyDeals.tenantId, organization.id))
      .leftJoin(
        intercompanyDealResponses,
        eq(intercompanyDealResponses.dealId, intercompanyDeals.id)
      )
      // Local delivery project (RLS scopes projects to this tenant, so only
      // OUR project can match).
      .leftJoin(
        projects,
        eq(projects.intercompanyDealId, intercompanyDeals.id)
      )
      .where(where)
      .orderBy(...recordSort(query.sorting,sortColumns,ordering), desc(intercompanyDeals.id))
      .limit(limit).offset(offset),
      tx.select({ count: sql<number>`count(*)::int` }).from(intercompanyDeals)
        .leftJoin(organization, eq(intercompanyDeals.tenantId, organization.id))
        .leftJoin(intercompanyDealResponses, eq(intercompanyDealResponses.dealId, intercompanyDeals.id))
        .leftJoin(projects, eq(projects.intercompanyDealId, intercompanyDeals.id))
        .where(where),
    ])
    return { rows, total: totalRows[0]?.count ?? 0 }
  })
}

export async function listInboundIntercompanyFilterOptions() {
  return withModule("finance", PERMISSIONS.INTERCOMPANY_VIEW, async (tx, ctx) => {
    const [row] = await tx.select({
      statuses: sql<string[]>`coalesce(jsonb_agg(distinct ${intercompanyDeals.status}), '[]'::jsonb)`,
      responses: sql<string[]>`coalesce(jsonb_agg(distinct ${intercompanyDealResponses.response}) filter (where ${intercompanyDealResponses.response} is not null), '[]'::jsonb)`,
    }).from(intercompanyDeals)
      .leftJoin(intercompanyDealResponses, eq(intercompanyDealResponses.dealId, intercompanyDeals.id))
      .where(eq(intercompanyDeals.partnerTenantId, ctx.tenantId))
    return { statuses: (row?.statuses ?? []).sort(), responses: (row?.responses ?? []).sort() }
  })
}

/**
 * Accept or decline an inbound intercompany assignment. One response per
 * deal; responding again overwrites (e.g. decline after a mistaken accept).
 * The origin entity sees the response on its funnel detail page.
 */
export async function respondToIntercompanyDeal(
  dealId: string,
  response: IntercompanyResponseValue,
  reason?: string
): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withModule("finance", PERMISSIONS.INTERCOMPANY_VIEW, async (tx, ctx) => {
      const [deal] = await tx
        .select({
          id: intercompanyDeals.id,
          originTenantId: intercompanyDeals.tenantId,
        })
        .from(intercompanyDeals)
        .where(
          and(
            eq(intercompanyDeals.id, dealId),
            eq(intercompanyDeals.partnerTenantId, ctx.tenantId)
          )
        )
        .limit(1)
      if (!deal)
        throw new Error("Deal not found or not assigned to this entity.")

      const trimmed = (reason ?? "").trim()
      if (response === "declined" && !trimmed) {
        throw new Error("A reason is required when declining.")
      }

      const values = {
        dealId: deal.id,
        tenantId: ctx.tenantId,
        originTenantId: deal.originTenantId,
        response,
        reason: trimmed || null,
        respondedByMemberId: ctx.memberId,
        respondedAt: new Date(),
        updatedAt: new Date(),
      }
      await tx
        .insert(intercompanyDealResponses)
        .values(values)
        .onConflictDoUpdate({
          target: intercompanyDealResponses.dealId,
          set: values,
        })

      await writeAudit(tx, ctx, {
        action: `intercompany.${response}`,
        entityType: "intercompany_deal",
        entityId: deal.id,
        after: { response, reason: trimmed || null },
      })
    })
    revalidatePath("/intercompany")
  })
}

/**
 * Ensure a local internal Account exists representing the ORIGIN sibling entity
 * of an inbound intercompany deal, and return it. Idempotent — reuses a live
 * account already named after the origin entity rather than creating a
 * duplicate. Used by the "create delivery project" flow so the partner doesn't
 * have to hand-create an account for the sibling entity first.
 */
export async function ensureOriginEntityAccount(
  dealId: string
): Promise<ActionResult<{ id: string; name: string }>> {
  return runAction(async () => {
    return withModule("finance", PERMISSIONS.ACCOUNT_CREATE, async (tx, ctx) => {
      const [deal] = await tx
        .select({
          id: intercompanyDeals.id,
          originEntityName: organization.name,
        })
        .from(intercompanyDeals)
        .leftJoin(organization, eq(intercompanyDeals.tenantId, organization.id))
        .where(
          and(
            eq(intercompanyDeals.id, dealId),
            eq(intercompanyDeals.partnerTenantId, ctx.tenantId)
          )
        )
        .limit(1)
      if (!deal)
        throw new Error("Deal not found or not assigned to this entity.")
      const entityName =
        (deal.originEntityName ?? "").trim() || "Origin entity"

      // Reuse an existing live account with this name (idempotent).
      const [existing] = await tx
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(
          and(
            eq(accounts.tenantId, ctx.tenantId),
            eq(accounts.name, entityName),
            isNull(accounts.deletedAt)
          )
        )
        .limit(1)
      if (existing) return existing

      throw new Error(`Ask Sales Admin to create the reseller account "${entityName}" with a unique Account Code first, then retry.`)
    })
  })
}

/**
 * Audited reconciliation / unlink for an intercompany Funnel so it, its Delivery
 * Project, and its Finance Docs are no longer permanently deadlocked from Void.
 * Requires `records.manage_all` + `finance.reverse` and zero active issued/settled
 * intercompany finance documents.
 */
export async function reconcileIntercompanyDeal(
  funnelId: string,
  reason: string
): Promise<ActionResult<{ unlinkedDeals: number; unlinkedParties: number }>> {
  return runAction(async () => {
    const trimmed = reason.trim()
    if (trimmed.length < 3) throw new Error("Enter a reason for reconciling this intercompany link.")
    const result = await withModule("finance", PERMISSIONS.FINANCE_REVERSE, async (tx, ctx) => {
      if (!canManageAllRecords(ctx)) {
        throw new Error("FORBIDDEN: records.manage_all permission required to reconcile intercompany deals.")
      }
      const [activeDoc] = await tx.execute<{ id: string; number: string }>(sql`
        select d.id, d.number
        from finance_docs d
        where d.tenant_id = ${ctx.tenantId}
          and d.status not in ('cancelled', 'draft')
          and (
            d.intercompany_deal_id in (select id from intercompany_deals where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId})
            or d.project_id in (select id from projects where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId})
          )
        limit 1
      `)
      if (activeDoc) {
        throw new Error(`Cancel or void intercompany finance document ${activeDoc.number} before reconciling.`)
      }
      await tx.execute(sql`
        update finance_docs
        set intercompany_deal_id = null, counterpart_doc_id = null, updated_at = now()
        where tenant_id = ${ctx.tenantId}
          and (
            intercompany_deal_id in (select id from intercompany_deals where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId})
            or project_id in (select id from projects where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId})
          )
      `)
      await tx.execute(sql`
        update projects
        set intercompany_deal_id = null, updated_at = now()
        where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}
      `)
      const deletedDeals = await tx.execute<{ id: string }>(sql`
        delete from intercompany_deals where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId} returning id
      `)
      const deletedParties = await tx.execute<{ id: string }>(sql`
        delete from intercompany_deal_parties where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId} returning id
      `)
      await tx.execute(sql`
        update funnels set is_intercompany = false, updated_at = now()
        where tenant_id = ${ctx.tenantId} and id = ${funnelId}
      `)
      await writeAudit(tx, ctx, {
        action: "intercompany.reconciled",
        entityType: "opportunity",
        entityId: funnelId,
        after: { unlinkedDeals: deletedDeals.length, unlinkedParties: deletedParties.length, reason: trimmed },
      })
      return { unlinkedDeals: deletedDeals.length, unlinkedParties: deletedParties.length }
    })
    revalidatePath("/intercompany")
    revalidatePath(`/funnel/${funnelId}`)
    return result
  })
}
