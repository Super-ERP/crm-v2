import type { ApprovalQueueItem } from "@/lib/approval-queue"
import type { LinkRequest } from "@/lib/record-link-access"

/** Records each review card can link to, so the server can check them in one pass. */
export function approvalLinkRequest(items: readonly Pick<ApprovalQueueItem, "kind" | "row">[]): LinkRequest {
  const account: (string | null | undefined)[] = []
  const opportunity: (string | null | undefined)[] = []
  const funnel: (string | null | undefined)[] = []
  const quotation: (string | null | undefined)[] = []
  for (const item of items as readonly ApprovalQueueItem[]) {
    if (item.kind === "stage") {
      funnel.push(item.row.funnelId)
      quotation.push(item.row.won?.quotationId)
    } else if (item.kind === "quotation") {
      funnel.push(item.row.funnelId)
      account.push(item.row.customerId, item.row.billToId)
    } else if (item.kind === "funnel_create") {
      funnel.push(item.row.funnelId)
      account.push(item.row.accountId)
      opportunity.push(item.row.opportunityId)
    } else if (item.kind === "lead") {
      account.push(item.row.inputSnapshot?.existingAccountId, item.row.inputSnapshot?.parentAccountId)
      opportunity.push(item.row.inputSnapshot?.existingOpportunityId)
    }
  }
  return { account, opportunity, funnel, quotation }
}
