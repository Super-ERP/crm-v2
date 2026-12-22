
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { StatusBadge } from "@/components/status-badge"
import { formatMoney } from "@/lib/format"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { getPaymentMilestone } from "../actions"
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
    project: [milestone.projectId],
    account: [milestone.accountId, ...accountFamily.map((account) => account.id)],
    product: funnelProducts.map((product) => product.productId),
  })

  // Inline editing goes through updateFunnelMilestone, which only handles
  // funnel-attached milestones — project-only rows stay read-only here.
  const canManage =
    ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE) && !!milestone.funnelId

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Payment Milestones", href: "/payment-milestones" },
            ...(milestone.funnelId && milestone.funnelName && canLoadFunnelRefs
              ? [{ label: milestone.funnelName, href: `/funnel/${milestone.funnelId}?tab=milestones` }]
              : []),
            { label: milestone.title },
          ]}
          title={milestone.title}
          badges={<StatusBadge status={milestone.status} />}
          meta={
            <>
              <span className="font-medium text-foreground/80 tabular-nums">
                {milestone.currency ? formatMoney(milestone.amount, milestone.currency) : milestone.amount}
              </span>
              {milestone.expectedInvoiceMonth || milestone.expectedInvoiceYear ? (
                <span>
                  Expected invoice: {[milestone.expectedInvoiceMonth, milestone.expectedInvoiceYear].filter(Boolean).join(" ")}
                </span>
              ) : null}
              {milestone.quoteNumber ? <span className="font-mono">{milestone.quoteNumber}</span> : null}
            </>
          }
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
