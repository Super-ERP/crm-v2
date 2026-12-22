
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { InlineTitle } from "@/components/inline-field"
import { StatusBadge } from "@/components/status-badge"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { formatMilestoneTitle } from "@/lib/billing-schedule"
import { getPaymentMilestone, updateFunnelMilestone } from "../actions"
import { listFunnelAccountFamily, listOpportunityProducts } from "@/app/(app)/funnel/actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { PaymentMilestoneDetailBody } from "../payment-milestone-detail-body"

export default async function PaymentMilestoneDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [milestone, ctx] = await Promise.all([
    getPaymentMilestone(id),
    requireContext(),
  ])
  if (!milestone) notFound()

  const canLoadFunnelRefs = !!milestone.funnelId && ctx.can(PERMISSIONS.OPPORTUNITY_VIEW)
  const [funnelProducts, accountFamily] = await Promise.all([
    canLoadFunnelRefs
      ? listOpportunityProducts(milestone.funnelId!).then((rows) =>
          rows.map((p) => ({ id: p.id, productId: p.productId, description: p.description, totalPrice: p.totalPrice }))
        )
      : Promise.resolve([]),
    canLoadFunnelRefs
      ? listFunnelAccountFamily(milestone.funnelId!).then((rows) =>
          rows.map((m) => ({ id: m.id, name: m.name, label: m.code ? `${m.name} (${m.code})` : m.name }))
        )
      : Promise.resolve([]),
  ])

  const links = await pageLinkAccess({
    account: [milestone.accountId, ...accountFamily.map((account) => account.id)],
    product: funnelProducts.map((product) => product.productId),
  })

  const canManage = ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE) && !!milestone.funnelId
  const canRename = canManage && milestone.status !== "invoiced" && !milestone.hasFinanceHistory

  async function renameMilestone(next: string) {
    "use server"
    return updateFunnelMilestone(id, { title: next })
  }

  const displayTitle = formatMilestoneTitle(milestone.title)

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Payment Milestones", href: "/payment-milestones" },
            ...(milestone.funnelId && milestone.funnelName && canLoadFunnelRefs
              ? [{ label: milestone.funnelName, href: `/funnel/${milestone.funnelId}?tab=milestones` }]
              : []),
            { label: displayTitle },
          ]}
          title={displayTitle}
          titleSlot={
            <InlineTitle
              value={displayTitle}
              editable={canRename}
              label="milestone name"
              onSave={renameMilestone}
            />
          }
          badges={<StatusBadge status={milestone.status} />}
        />

        <PaymentMilestoneDetailBody
          milestone={milestone}
          links={links}
          funnelProducts={funnelProducts}
          accountFamily={accountFamily}
          canManage={canManage}
          canReverse={ctx.can(PERMISSIONS.FINANCE_REVERSE)}
        />
      </PageBody>
    </>
  )
}
