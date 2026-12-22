import { APPROVAL_KINDS, approvalQueueInputSchema, type ApprovalKind, type LinkedApproval } from "@/lib/approval-queue"
import { SiteHeader } from "@/components/site-header"
import { PageBody } from "@/components/page-header"
import { Forbidden } from "@/components/forbidden"
import { getServerContext } from "@/lib/server-context"
import { VOID_ENTITY_TYPES } from "@/lib/record-void"
import { canRequestRecordVoid } from "@/server/services/record-void-registry"
import { PERMISSIONS } from "@/lib/permissions"
import { listApprovalQueue } from "./queue-actions"
import { listManagerStageNotices } from "../funnel/actions"
import { StageChangeNotices } from "./stage-change-notices"
import { ApprovalsClient } from "./approvals-client"

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; kind?: string; id?: string }>
}) {
  // All workflows share the inbox; each read and mutation enforces its own permissions.
  const ctx = await getServerContext()
  const canParticipate =
    !!ctx &&
    (VOID_ENTITY_TYPES.some(type=>canRequestRecordVoid(ctx,type)) ||
      ctx.can(PERMISSIONS.RECORD_VOID_APPROVE) ||
      ctx.can(PERMISSIONS.OPPORTUNITY_CREATE) ||
      ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE) ||
      ctx.can(PERMISSIONS.FUNNEL_VOID_APPROVE) ||
      ctx.can(PERMISSIONS.STAGE_ADVANCE_APPROVE) ||
      ctx.can(PERMISSIONS.STAGE_ADVANCE) ||
      ctx.can(PERMISSIONS.QUOTATION_APPROVE) ||
      ctx.can(PERMISSIONS.QUOTATION_UPDATE) ||
      ctx.can(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO) ||
      ctx.can(PERMISSIONS.SALES_ORDER_SUBMIT) ||
      ctx.can(PERMISSIONS.SALES_ORDER_APPROVE) ||
      ctx.can(PERMISSIONS.FINANCE_REVERSE) ||
      ctx.can(PERMISSIONS.LEAD_CONVERT) ||
      ctx.can(PERMISSIONS.LEAD_CONVERT_APPROVE) ||
      ctx.can(PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE))

  if (!canParticipate) {
    return (
      <>
        <SiteHeader title="Approvals" />
        <PageBody>
          <Forbidden description="Approvals are handled by people who request or approve funnel-stage changes, quotations and lead conversions. Your role doesn't take part in this workflow." />
        </PageBody>
      </>
    )
  }

  const params = await searchParams
  const tab = params.tab === "mine" || params.tab === "outgoing" ? "mine" : "incoming"
  const rawKind = params.kind ?? ""
  const initialType: "all" | ApprovalKind = (APPROVAL_KINDS as readonly string[]).includes(rawKind)
    ? (rawKind as ApprovalKind)
    : "all"
  const rawId = params.id?.trim() ?? ""
  const initialSelectedKey = initialType !== "all" && rawId ? `${initialType}:${rawId}` : null

  const [queue, notices] = await Promise.all([
    listApprovalQueue({ tab, type: initialType, order: "newest" }),
    tab === "incoming" ? listManagerStageNotices() : [],
  ])

  // A linked request can be beyond the first page, so read it by ID through the
  // same scoped queue. An unknown or decided request stays null.
  let linked: LinkedApproval | null = null
  if (initialSelectedKey) {
    const linkInput = approvalQueueInputSchema.safeParse({ tab, type: initialType, id: rawId })
    const found = linkInput.success && !queue.items.some((entry) => entry.id === linkInput.data.id)
      ? await listApprovalQueue(linkInput.data)
      : queue
    linked = {
      key: initialSelectedKey,
      item: found.items.find((entry) => `${entry.kind}:${entry.id}` === initialSelectedKey) ?? null,
      links: found.links,
    }
  }

  return (
    <>
      <SiteHeader title="Approvals" />
      <PageBody>
        <ApprovalsClient
          key={`${tab}:${initialType}:${initialSelectedKey ?? ""}`}
          tab={tab}
          initialPage={queue}
          initialType={initialType}
          linked={linked}
        />
        <StageChangeNotices rows={notices} />
      </PageBody>
    </>
  )
}
