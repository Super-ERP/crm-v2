"use server"

import { getTableFields } from "@/lib/table-controls/registry"

import { revalidatePath } from "next/cache"
import { and, eq, isNull } from "drizzle-orm"
import { withTenant } from "@/lib/actions"
import { getAccountFamily, type AccountFamilyMember } from "@/server/services/account-family"
import { PERMISSIONS } from "@/lib/permissions"
import { runAction, type ActionResult } from "@/lib/action-result"
import { opportunitiesList, opportunitiesGet, opportunitiesFilterOptions } from "@/lib/api-readers"
import { normalizeRecordListQuery } from "@/lib/record-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { opportunities } from "@/db/schema"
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

/** One Opportunity container with its child funnels. */
export async function getOpportunity(
  id: string
): Promise<OpportunityContainerDetail | null> {
  return withTenant(PERMISSIONS.OPPORTUNITY_VIEW, (tx, ctx) => opportunitiesGet(tx, ctx, id))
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
