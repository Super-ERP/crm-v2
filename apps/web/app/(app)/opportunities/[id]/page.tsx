
import Link from "next/link"
import { notFound } from "next/navigation"
import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { Badge } from "@/components/ui/badge"
import { canOpenRecord } from "@/lib/record-link-access"
import { requireContext } from "@/lib/server-context"
import { withTenant } from "@/lib/actions"
import { canManageAllRecords, ownsOrManages } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { PERMISSIONS } from "@/lib/permissions"
import {
  listAccountOptions,
  listProjectNatures,
  listMembers,
  listFunnelsWithStages,
  listCurrencies,
} from "@/lib/lookups"
import { ReassignOpportunityAccountDialog } from "./reassign-account-dialog"
import { getOpportunity, listOpportunityAccountFamily } from "../actions"
import { listPersonsWithAccount } from "@/app/(app)/funnel/actions"
import { OpportunityForm } from "@/app/(app)/funnel/opportunity-form"
import { listEntityAttachments } from "@/app/(app)/_shared/attachment-actions"
import { listEntityTimeline } from "@/app/(app)/_shared/activity-actions"
import { listSourceLeads } from "@/app/(app)/leads/actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { OpportunityDetailBody } from "./opportunity-detail-body"

export default async function OpportunityDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [
    ctx,
    detail,
    activity,
    attachments,
    projectNatures,
    members,
    pipelines,
    currencies,
  ] = await Promise.all([
    requireContext(),
    getOpportunity(id),
    listEntityTimeline("opportunity_container", id),
    listEntityAttachments("opportunity_container", id),
    listProjectNatures(),
    listMembers(),
    listFunnelsWithStages(),
    listCurrencies(),
  ])
  if (!detail) notFound()
  const o = detail.opportunity
  const [sourceLeads, links, accountFamily, persons] = await Promise.all([
    listSourceLeads({ opportunityId: id }),
    pageLinkAccess({
      account: [detail.accountId],
      person: [detail.ownerContact?.id, detail.powerSponsorContact?.id],
      product: detail.products.map((product) => product.productId),
    }),
    listOpportunityAccountFamily(id),
    listPersonsWithAccount(detail.accountId),
  ])
  const canUpdate =
    ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE) &&
    (canManageAllRecords(ctx) ||
      o.ownerMemberId === ctx.memberId ||
      ownsOrManages(
        await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE, (tx, tctx) => manageableMemberIds(tx, tctx)),
        o.ownerMemberId ?? null
      ))
  const canCreateFunnel = ctx.can(PERMISSIONS.OPPORTUNITY_CREATE)
  const canCloneAnyOrForOwner =
    canManageAllRecords(ctx) || ctx.can(PERMISSIONS.FUNNEL_CREATE_FOR_OWNER)
  const manageableForClone =
    canCreateFunnel &&
    !canCloneAnyOrForOwner &&
    detail.funnels.some((f) => f.ownerMemberId !== ctx.memberId)
      ? await withTenant(PERMISSIONS.OPPORTUNITY_CREATE, (tx, tctx) => manageableMemberIds(tx, tctx))
      : null
  const cloneableFunnelIds = !canCreateFunnel
    ? []
    : detail.funnels
        .filter(
          (f) =>
            canCloneAnyOrForOwner ||
            f.ownerMemberId === ctx.memberId ||
            ownsOrManages(manageableForClone, f.ownerMemberId ?? null)
        )
        .map((f) => f.id)
  const canReassignAccount = ctx.can(PERMISSIONS.OPPORTUNITY_VIEW) && canManageAllRecords(ctx)
  const accountOptions = canReassignAccount ? await listAccountOptions() : []
  const reassignAccountButton = canReassignAccount ? (
    <ReassignOpportunityAccountDialog
      key="reassign-account"
      opportunityId={o.id}
      currentAccountId={detail.accountId}
      accounts={accountOptions}
    />
  ) : undefined
  const newFunnelButton = canCreateFunnel ? (
    <OpportunityForm
      key="new-funnel"
      opportunityId={o.id}
      accounts={[{ id: detail.accountId, name: detail.accountName, currency: detail.accountCurrency, ownerMemberId: o.ownerMemberId }]}
      persons={persons}
      members={members}
      pipelines={pipelines}
      currencies={currencies}
    />
  ) : undefined
  // The container has no rollup sources (unlike the funnel's Documents tab,
  // which also pulls in quotation/approval files) — every attachment here is
  // owned directly by the opportunity.
  const documents = attachments.map((a) => ({
    ...a,
    source: "Opportunity",
    ownedHere: true,
  }))

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Opportunities", href: "/opportunities" },
            {
              label: detail.accountName,
              href: canOpenRecord(links, "account", detail.accountId)
                ? `/accounts/${detail.accountId}`
                : undefined,
            },
            { label: o.name },
          ]}
          title={o.name}
          badges={
            o.code && o.code !== o.name ? (
              <Badge variant="outline" className="font-mono text-xs font-normal">
                {o.code}
              </Badge>
            ) : null
          }
          meta={
            <>
              {canOpenRecord(links, "account", detail.accountId) ? (
                <Link
                  href={`/accounts/${detail.accountId}`}
                  className="font-medium text-foreground/80 hover:underline"
                >
                  {detail.accountName}
                </Link>
              ) : (
                <span className="font-medium text-foreground/80">{detail.accountName}</span>
              )}
              {detail.ownerName ? <span>Owner: {detail.ownerName}</span> : null}
              <span>
                {detail.funnels.length} {detail.funnels.length === 1 ? "funnel" : "funnels"}
              </span>
            </>
          }
        />
        <OpportunityDetailBody
          detail={detail}
          sourceLeads={sourceLeads}
          links={links}
          activity={activity}
          documents={documents}
          projectNatures={projectNatures}
          newFunnelButton={newFunnelButton}
          reassignAccountButton={reassignAccountButton}
          canCreateFunnel={canCreateFunnel}
          cloneableFunnelIds={cloneableFunnelIds}
          persons={persons}
          accountFamily={accountFamily.map((m) => ({
            id: m.id,
            name: m.name,
            label: m.code ? `${m.name} (${m.code})` : m.name,
          }))}
          canEdit={canUpdate}
        />
      </PageBody>
    </>
  )
}
