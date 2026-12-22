import "server-only"
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  accounts,
  contracts,
  financeDocs,
  funnels,
  opportunities,
  opportunityProducts,
  paymentMilestones,
  persons,
  projects,
  quotationLineItems,
  quotations,
  stageApprovalRequests,
} from "@/db/schema"
import { canManageAllRecords } from "@/lib/access-scope"
import { isPureResellerAccount, PURE_RESELLER_DEAL_ERROR } from "@/lib/account-kind"
import { PERMISSIONS } from "@/lib/permissions"
import type { ServerContext } from "@/lib/server-context"
import { writeAudit } from "@/server/audit"
import { getAccountFamily } from "@/server/services/account-family"

export type OpportunityReassignBlocker = {
  code: "linked_project" | "linked_contract" | "active_finance_doc" | "invoiced_milestone" | "project_code"
  message: string
}

export type OpportunityReassignImpact = {
  opportunityId: string
  opportunityCode: string
  opportunityName: string
  currentAccountId: string
  currentAccountName: string
  currentAccountIsReseller: boolean
  currentAccountInactive: boolean
  funnelCount: number
  quotationCount: number
  quotesMissingBillToCount: number
  projectCodes: string[]
  invoicedMilestoneCount: number
  blockers: OpportunityReassignBlocker[]
  requiresProjectCodeAck: boolean
}

export type ReassignOpportunityAccountResult = {
  opportunityId: string
  oldAccountId: string
  newAccountId: string
  newOwnerMemberId: string
  funnelsUpdated: number
  quotesPreservedBillTo: number
  staleSubaccountLinksCleared: number
}

function assertCanReassign(ctx: ServerContext): void {
  if (!canManageAllRecords(ctx) || !ctx.can(PERMISSIONS.OPPORTUNITY_VIEW)) {
    throw new Error("FORBIDDEN: Sales Admin or Admin access is required to reassign an Opportunity account.")
  }
}

async function loadReassignState(tx: Tx, ctx: ServerContext, opportunityId: string) {
  const [opp] = await tx
    .select({
      id: opportunities.id,
      code: opportunities.code,
      name: opportunities.name,
      accountId: opportunities.accountId,
      ownerMemberId: opportunities.ownerMemberId,
      primaryPersonId: opportunities.primaryPersonId,
      ownerContactId: opportunities.ownerContactId,
      powerSponsorContactId: opportunities.powerSponsorContactId,
    })
    .from(opportunities)
    .where(and(eq(opportunities.id, opportunityId), eq(opportunities.tenantId, ctx.tenantId), isNull(opportunities.deletedAt)))
    .limit(1)
  if (!opp) throw new Error("Opportunity not found")

  const [currentAccount] = await tx
    .select({
      id: accounts.id,
      name: accounts.name,
      accountType: accounts.accountType,
      deletedAt: accounts.deletedAt,
    })
    .from(accounts)
    .where(and(eq(accounts.id, opp.accountId), eq(accounts.tenantId, ctx.tenantId)))
    .limit(1)
  if (!currentAccount) throw new Error("Current account not found")

  const childFunnels = await tx
    .select({
      id: funnels.id,
      status: funnels.status,
      projectCode: funnels.projectCode,
      primaryPersonId: funnels.primaryPersonId,
    })
    .from(funnels)
    .where(and(eq(funnels.tenantId, ctx.tenantId), eq(funnels.opportunityId, opp.id), isNull(funnels.deletedAt)))

  const funnelIds = childFunnels.map((f) => f.id)
  const quoteRows = funnelIds.length
    ? await tx
        .select({ id: quotations.id, billToAccountId: quotations.billToAccountId })
        .from(quotations)
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            inArray(quotations.funnelId, funnelIds),
            isNull(quotations.deletedAt),
            ne(quotations.status, "void")
          )
        )
    : []

  const milestoneRows = funnelIds.length
    ? await tx
        .select({
          id: paymentMilestones.id,
          status: paymentMilestones.status,
          invoiceNumber: paymentMilestones.invoiceNumber,
          invoiceDate: paymentMilestones.invoiceDate,
          soNumber: paymentMilestones.soNumber,
        })
        .from(paymentMilestones)
        .where(
          and(
            eq(paymentMilestones.tenantId, ctx.tenantId),
            inArray(paymentMilestones.funnelId, funnelIds),
            isNull(paymentMilestones.deletedAt)
          )
        )
    : []

  const [projectCountRow] = funnelIds.length
    ? await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(
          and(
            eq(projects.tenantId, ctx.tenantId),
            inArray(projects.funnelId, funnelIds),
            isNull(projects.deletedAt)
          )
        )
    : [{ count: 0 }]

  const [contractCountRow] = funnelIds.length
    ? await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(contracts)
        .where(
          and(
            eq(contracts.tenantId, ctx.tenantId),
            inArray(contracts.funnelId, funnelIds),
            isNull(contracts.deletedAt)
          )
        )
    : [{ count: 0 }]

  const milestoneIds = milestoneRows.map((m) => m.id)
  const [financeCountRow] = milestoneIds.length
    ? await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(financeDocs)
        .where(
          and(
            eq(financeDocs.tenantId, ctx.tenantId),
            inArray(financeDocs.milestoneId, milestoneIds),
            ne(financeDocs.status, "cancelled")
          )
        )
    : [{ count: 0 }]

  const projectCodes = Array.from(
    new Set(childFunnels.map((f) => f.projectCode?.trim()).filter((code): code is string => Boolean(code)))
  )
  const invoicedMilestoneCount = milestoneRows.filter(
    (m) => m.status === "invoiced" || Boolean(m.invoiceNumber) || Boolean(m.invoiceDate) || Boolean(m.soNumber)
  ).length

  const blockers: OpportunityReassignBlocker[] = []
  if ((projectCountRow?.count ?? 0) > 0) {
    blockers.push({
      code: "linked_project",
      message: "Resolve linked delivery projects before reassigning this Opportunity's Account.",
    })
  }
  if ((contractCountRow?.count ?? 0) > 0) {
    blockers.push({
      code: "linked_contract",
      message: "Resolve linked contracts before reassigning this Opportunity's Account.",
    })
  }
  if ((financeCountRow?.count ?? 0) > 0) {
    blockers.push({
      code: "active_finance_doc",
      message: "Cancel active finance documents on linked milestones first.",
    })
  }
  if (invoicedMilestoneCount > 0 && !ctx.can(PERMISSIONS.FINANCE_REVERSE)) {
    blockers.push({
      code: "invoiced_milestone",
      message: "An authorised financial reviewer must reconcile invoiced milestones before reassigning this Opportunity's Account.",
    })
  }
  if (projectCodes.length > 0 && !ctx.can(PERMISSIONS.PROJECT_CODE_RENAME)) {
    blockers.push({
      code: "project_code",
      message: "This Opportunity already has a Project Code assigned. Ask an Admin with Project Code Rename permission to review and reassign it.",
    })
  }

  const impact: OpportunityReassignImpact = {
    opportunityId: opp.id,
    opportunityCode: opp.code,
    opportunityName: opp.name,
    currentAccountId: currentAccount.id,
    currentAccountName: currentAccount.name,
    currentAccountIsReseller: currentAccount.accountType === "reseller",
    currentAccountInactive: Boolean(currentAccount.deletedAt),
    funnelCount: childFunnels.length,
    quotationCount: quoteRows.length,
    quotesMissingBillToCount: quoteRows.filter((q) => !q.billToAccountId).length,
    projectCodes,
    invoicedMilestoneCount,
    blockers,
    requiresProjectCodeAck: projectCodes.length > 0,
  }

  return { opp, childFunnels, quoteRows, impact }
}

/** Inspect blockers and downstream counts before reassigning an Opportunity's End User Account. */
export async function getOpportunityReassignImpact(
  tx: Tx,
  ctx: ServerContext,
  opportunityId: string
): Promise<OpportunityReassignImpact> {
  assertCanReassign(ctx)
  const { impact } = await loadReassignState(tx, ctx, opportunityId)
  return impact
}

/** Atomically reassign an Opportunity and all child Funnels to the correct End User Account. */
export async function reassignOpportunityAccount(
  tx: Tx,
  ctx: ServerContext,
  input: {
    opportunityId: string
    targetAccountId: string
    reason: string
    preserveBillToOnQuotes?: boolean
    acknowledgeProjectCode?: boolean
  }
): Promise<ReassignOpportunityAccountResult> {
  assertCanReassign(ctx)
  const trimmedReason = input.reason.trim()
  if (!trimmedReason) {
    throw new Error("Provide a reason before reassigning this Opportunity's Account.")
  }

  const { opp, childFunnels, quoteRows, impact } = await loadReassignState(tx, ctx, input.opportunityId)
  if (impact.blockers.length > 0) {
    throw new Error(impact.blockers.map((b) => b.message).join(" "))
  }
  if (impact.requiresProjectCodeAck && !input.acknowledgeProjectCode) {
    throw new Error("Acknowledge the existing Project Code warning before reassigning this Opportunity's Account.")
  }
  if (input.targetAccountId === impact.currentAccountId) {
    throw new Error("Choose a different End User Account.")
  }

  const [target] = await tx
    .select({
      id: accounts.id,
      name: accounts.name,
      accountType: accounts.accountType,
      isCustomer: accounts.isCustomer,
      ownerMemberId: accounts.ownerMemberId,
    })
    .from(accounts)
    .where(and(eq(accounts.id, input.targetAccountId), eq(accounts.tenantId, ctx.tenantId), isNull(accounts.deletedAt)))
    .limit(1)
    .for("share")
  if (!target) throw new Error("Destination account not found")
  const newOwnerMemberId = target.ownerMemberId
  if (!newOwnerMemberId) {
    throw new Error("Assign an account owner on the destination End User Account first.")
  }
  if (isPureResellerAccount(target)) {
    throw new Error(PURE_RESELLER_DEAL_ERROR)
  }

  const family = await getAccountFamily(tx, ctx.tenantId, target.id)
  const targetFamilyList = family?.allAccountIds.length ? family.allAccountIds : [target.id]
  const targetFamilySet = new Set(targetFamilyList)
  const now = new Date()

  // Preserve Reseller Bill To before child funnels leave the previous account.
  // Never backfill Bill To onto a soft-deleted account (fails lifecycle_parent_bill_to_account_id).
  if (impact.currentAccountInactive && input.preserveBillToOnQuotes) {
    throw new Error("Cannot set Quotation Bill To to an archived or deleted account. Uncheck the Bill To option to reassign this Opportunity.")
  }
  const shouldPreserve = impact.currentAccountInactive
    ? false
    : (input.preserveBillToOnQuotes ?? impact.currentAccountIsReseller)
  const quoteIdsMissingBillTo = quoteRows.filter((q) => !q.billToAccountId).map((q) => q.id)
  let quotesPreservedBillTo = 0
  if (shouldPreserve && quoteIdsMissingBillTo.length > 0) {
    const updatedQuotes = await tx
      .update(quotations)
      .set({ billToAccountId: impact.currentAccountId, updatedAt: now })
      .where(
        and(
          eq(quotations.tenantId, ctx.tenantId),
          inArray(quotations.id, quoteIdsMissingBillTo),
          isNull(quotations.billToAccountId)
        )
      )
      .returning({ id: quotations.id })
    quotesPreservedBillTo = updatedQuotes.length
  } else if (!shouldPreserve) {
    const quoteIdsPointingOldAccount = quoteRows
      .filter((q) => q.billToAccountId === impact.currentAccountId)
      .map((q) => q.id)
    if (quoteIdsPointingOldAccount.length > 0) {
      await tx
        .update(quotations)
        .set({ billToAccountId: null, billingSnapshot: null, attentionContactId: null, updatedAt: now })
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            inArray(quotations.id, quoteIdsPointingOldAccount),
            eq(quotations.billToAccountId, impact.currentAccountId)
          )
        )
    }
  }

  // Clear Opportunity/Funnel contacts that do not belong to the destination account family.
  const referencedContactIds = Array.from(
    new Set(
      [
        opp.primaryPersonId,
        opp.ownerContactId,
        opp.powerSponsorContactId,
        ...childFunnels.map((f) => f.primaryPersonId),
      ].filter((id): id is string => Boolean(id))
    )
  )
  const contactAccountMap = new Map<string, string>()
  if (referencedContactIds.length > 0) {
    const personRows = await tx
      .select({ id: persons.id, accountId: persons.accountId })
      .from(persons)
      .where(and(eq(persons.tenantId, ctx.tenantId), inArray(persons.id, referencedContactIds), isNull(persons.deletedAt)))
    for (const p of personRows) {
      contactAccountMap.set(p.id, p.accountId)
    }
  }
  const keepContact = (personId: string | null) => {
    if (!personId) return null
    const acct = contactAccountMap.get(personId)
    return acct && targetFamilySet.has(acct) ? personId : null
  }

  await tx
    .update(opportunities)
    .set({
      accountId: target.id,
      ownerMemberId: newOwnerMemberId,
      primaryPersonId: keepContact(opp.primaryPersonId),
      ownerContactId: keepContact(opp.ownerContactId),
      powerSponsorContactId: keepContact(opp.powerSponsorContactId),
      updatedAt: now,
    })
    .where(and(eq(opportunities.id, opp.id), eq(opportunities.tenantId, ctx.tenantId)))

  const funnelIds = childFunnels.map((f) => f.id)
  if (funnelIds.length > 0) {
    for (const f of childFunnels) {
      await tx
        .update(funnels)
        .set({
          accountId: target.id,
          ownerMemberId: newOwnerMemberId,
          primaryPersonId: keepContact(f.primaryPersonId),
          updatedAt: now,
        })
        .where(and(eq(funnels.id, f.id), eq(funnels.tenantId, ctx.tenantId)))
    }

    await tx
      .update(stageApprovalRequests)
      .set({
        status: "cancelled",
        decidedAt: now,
        decisionNote: "Opportunity account reassigned. Resubmit this stage request if still needed.",
      })
      .where(
        and(
          eq(stageApprovalRequests.tenantId, ctx.tenantId),
          eq(stageApprovalRequests.status, "pending"),
          inArray(stageApprovalRequests.funnelId, funnelIds)
        )
      )
    if (newOwnerMemberId !== opp.ownerMemberId) {
      await tx
        .update(quotations)
        .set({
          status: "draft",
          approverMemberId: null,
          approvedAt: null,
          rejectionReason: "Opportunity owner changed after account reassignment. Resubmit for approval under the new owner.",
          updatedAt: now,
        })
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            eq(quotations.status, "pending_approval"),
            isNull(quotations.deletedAt),
            inArray(quotations.funnelId, funnelIds)
          )
        )
    }
  }

  let staleSubaccountLinksCleared = 0
  const allLiveQuoteIds = quoteRows.map((q) => q.id)
  if (allLiveQuoteIds.length > 0) {
    const clearedLines = await tx
      .update(quotationLineItems)
      .set({ accountId: null })
      .where(
        and(
          eq(quotationLineItems.tenantId, ctx.tenantId),
          inArray(quotationLineItems.quotationId, allLiveQuoteIds),
          isNotNull(quotationLineItems.accountId),
          notInArray(quotationLineItems.accountId, targetFamilyList)
        )
      )
      .returning({ id: quotationLineItems.id })
    staleSubaccountLinksCleared += clearedLines.length
  }
  if (funnelIds.length > 0) {
    const clearedScope = await tx
      .update(opportunityProducts)
      .set({ accountId: null, updatedAt: now })
      .where(
        and(
          eq(opportunityProducts.tenantId, ctx.tenantId),
          inArray(opportunityProducts.funnelId, funnelIds),
          isNotNull(opportunityProducts.accountId),
          notInArray(opportunityProducts.accountId, targetFamilyList)
        )
      )
      .returning({ id: opportunityProducts.id })
    staleSubaccountLinksCleared += clearedScope.length

    const clearedMilestones = await tx
      .update(paymentMilestones)
      .set({ accountId: null, updatedAt: now })
      .where(
        and(
          eq(paymentMilestones.tenantId, ctx.tenantId),
          inArray(paymentMilestones.funnelId, funnelIds),
          isNull(paymentMilestones.deletedAt),
          isNotNull(paymentMilestones.accountId),
          notInArray(paymentMilestones.accountId, targetFamilyList)
        )
      )
      .returning({ id: paymentMilestones.id })
    staleSubaccountLinksCleared += clearedMilestones.length
  }

  if (
    childFunnels.some((f) => f.status === "won") &&
    (target.isCustomer === false || (target.accountType !== "reseller" && target.isCustomer === null))
  ) {
    await tx
      .update(accounts)
      .set({ isCustomer: true, updatedAt: now })
      .where(and(eq(accounts.id, target.id), eq(accounts.tenantId, ctx.tenantId)))
  }

  await writeAudit(tx, ctx, {
    action: "opportunity.account_reassigned",
    entityType: "opportunity",
    entityId: opp.id,
    before: {
      accountId: impact.currentAccountId,
      ownerMemberId: opp.ownerMemberId,
    },
    after: {
      accountId: target.id,
      ownerMemberId: newOwnerMemberId,
    },
    metadata: {
      reason: trimmedReason,
      funnelsUpdated: childFunnels.length,
      quotesPreservedBillTo,
      staleSubaccountLinksCleared,
      projectCodes: impact.projectCodes,
    },
  })

  return {
    opportunityId: opp.id,
    oldAccountId: impact.currentAccountId,
    newAccountId: target.id,
    newOwnerMemberId,
    funnelsUpdated: childFunnels.length,
    quotesPreservedBillTo,
    staleSubaccountLinksCleared,
  }
}
