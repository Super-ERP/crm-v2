import "server-only"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { accounts, persons, funnels, opportunities, projects, contracts, quotations, stageApprovalRequests } from "@/db/schema"

/**
 * When an account's owner changes, its active subaccounts and owned records
 * follow so record-scoped access stays consistent across the account family.
 */
export async function cascadeAccountOwner(
  tx: Tx,
  tenantId: string,
  accountId: string,
  newOwnerMemberId: string
): Promise<{ childAccounts: number; persons: number; opportunities: number; funnels: number; projects: number; contracts: number; stageApprovals: number; quotationApprovals: number }> {
  const childIds: string[] = []
  const seen = new Set<string>([accountId])
  let frontier: string[] = [accountId]
  while (frontier.length > 0) {
    const updatedChildren = await tx
      .update(accounts)
      .set({ ownerMemberId: newOwnerMemberId })
      .where(
        and(
          eq(accounts.tenantId, tenantId),
          inArray(accounts.parentAccountId, frontier),
          isNull(accounts.deletedAt)
        )
      )
      .returning({ id: accounts.id })
    frontier = updatedChildren
      .map((row) => row.id)
      .filter((id) => !seen.has(id))
    for (const id of frontier) {
      seen.add(id)
      childIds.push(id)
    }
  }
  const targetAccountIds = [accountId, ...childIds]

  const updatedPersons = await tx
    .update(persons)
    .set({ ownerMemberId: newOwnerMemberId })
    .where(
      and(
        eq(persons.tenantId, tenantId),
        inArray(persons.accountId, targetAccountIds),
        isNull(persons.deletedAt)
      )
    )
    .returning({ id: persons.id })

  const updatedOpportunities = await tx
    .update(opportunities)
    .set({ ownerMemberId: newOwnerMemberId })
    .where(
      and(
        eq(opportunities.tenantId, tenantId),
        inArray(opportunities.accountId, targetAccountIds),
        isNull(opportunities.deletedAt)
      )
    )
    .returning({ id: opportunities.id })

  const updatedFunnels = await tx
    .update(funnels)
    .set({ ownerMemberId: newOwnerMemberId })
    .where(
      and(
        eq(funnels.tenantId, tenantId),
        inArray(funnels.accountId, targetAccountIds),
        isNull(funnels.deletedAt)
      )
    )
    .returning({ id: funnels.id })

  const updatedProjects = await tx
    .update(projects)
    .set({ ownerMemberId: newOwnerMemberId })
    .where(
      and(
        eq(projects.tenantId, tenantId),
        inArray(projects.accountId, targetAccountIds),
        isNull(projects.deletedAt)
      )
    )
    .returning({ id: projects.id })

  const updatedContracts = await tx
    .update(contracts)
    .set({ ownerMemberId: newOwnerMemberId })
    .where(
      and(
        eq(contracts.tenantId, tenantId),
        inArray(contracts.accountId, targetAccountIds),
        isNull(contracts.deletedAt)
      )
    )
    .returning({ id: contracts.id })

  const accountFunnels = sql`(select ${funnels.id} from ${funnels}
    where ${funnels.tenantId} = ${tenantId} and ${inArray(funnels.accountId, targetAccountIds)})`

  const cancelledStageApprovals = await tx
    .update(stageApprovalRequests)
    .set({
      status: "cancelled",
      decidedAt: new Date(),
      decisionNote: "Account owner changed. The new owner must resubmit this stage request.",
    })
    .where(and(
      eq(stageApprovalRequests.tenantId, tenantId),
      eq(stageApprovalRequests.status, "pending"),
      inArray(stageApprovalRequests.funnelId, accountFunnels)
    ))
    .returning({ id: stageApprovalRequests.id })

  const resetQuotations = await tx
    .update(quotations)
    .set({
      status: "draft",
      approverMemberId: null,
      approvedAt: null,
      rejectionReason: "Account owner changed. Resubmit for approval under the new owner.",
      updatedAt: new Date(),
    })
    .where(and(
      eq(quotations.tenantId, tenantId),
      eq(quotations.status, "pending_approval"),
      isNull(quotations.deletedAt),
      inArray(quotations.funnelId, accountFunnels)
    ))
    .returning({ id: quotations.id })

  return {
    childAccounts: childIds.length,
    persons: updatedPersons.length,
    opportunities: updatedOpportunities.length,
    funnels: updatedFunnels.length,
    projects: updatedProjects.length,
    contracts: updatedContracts.length,
    stageApprovals: cancelledStageApprovals.length,
    quotationApprovals: resetQuotations.length,
  }
}
