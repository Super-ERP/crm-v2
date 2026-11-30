
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { getPaymentMilestone } from "../actions"
import { listFunnelAccountFamily, listOpportunityProducts } from "@/app/(app)/funnel/actions"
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
          rows.map((p) => ({ id: p.id, description: p.description, totalPrice: p.totalPrice }))
        )
      : Promise.resolve([]),
    canLoadFunnelRefs
      ? listFunnelAccountFamily(milestone.funnelId!).then((rows) =>
          rows.map((m) => ({ id: m.id, name: m.name, label: m.code ? `${m.name} (${m.code})` : m.name }))
        )
      : Promise.resolve([]),
  ])

  // Inline editing goes through updateFunnelMilestone, which only handles
  // funnel-attached milestones — project-only rows stay read-only here.
  const canManage =
    ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE) && !!milestone.funnelId

  return (
    <>
      <PageBody>
        <h1 className="text-xl font-semibold tracking-tight break-words">{milestone.title}</h1>

        <PaymentMilestoneDetailBody
          milestone={milestone}
          funnelProducts={funnelProducts}
          accountFamily={accountFamily}
          canManage={canManage}
          canVoid={ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE)}
        />
      </PageBody>
    </>
  )
}
