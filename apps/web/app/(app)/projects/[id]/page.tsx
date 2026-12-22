
import Link from "next/link"
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { StatusBadge } from "@/components/status-badge"
import { requireContext } from "@/lib/server-context"
import { requireEntitledRoute } from "@/lib/module-guard"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { PERMISSIONS } from "@/lib/permissions"
import { listEntityTimeline } from "@/app/(app)/_shared/activity-actions"
import { listEntityDocuments } from "@/app/(app)/_shared/attachment-actions"
import { formatDate, formatMoney } from "@/lib/format"
import { getProject, listMilestones, listQuotationLinkOptions } from "../actions"
import { listProjectSalesOrders } from "@/app/(app)/sales-orders/actions"
import { getProjectBillingSummary } from "@/app/(app)/billing/actions"
import { ProjectDetailBody, type ProjectDetailData } from "./project-detail-body"

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireEntitledRoute("projects")
  const { id } = await params
  const detail = await getProject(id)
  if (!detail) notFound()
  const modules = await getEntitledModuleMap()

  const { project, accountName, quotationNumber, ownerName } =
    detail

  const [activity, documents, milestones, salesOrders, ctx, billing] =
    await Promise.all([
      listEntityTimeline("project", id),
      listEntityDocuments("project", id),
      listMilestones(id),
      // Empty when sales-orders entitlement is absent.
      modules.salesOrders
        ? listProjectSalesOrders(id)
        : Promise.resolve([]),
      requireContext(),
      modules.finance
        ? getProjectBillingSummary(id).catch(() => null)
        : Promise.resolve(null),
    ])

  const canUpdate = detail.canEdit && ctx.can(PERMISSIONS.PROJECT_UPDATE)
  const canSubmitSO = ctx.can(PERMISSIONS.SALES_ORDER_SUBMIT)
  const canApproveSO = ctx.can(PERMISSIONS.SALES_ORDER_APPROVE)

  // Quotations linkable to this project = those under its funnel. Empty when the
  // project has no funnel (nothing to link) or the user can't edit.
  const quotationOptions =
    canUpdate && project.funnelId
      ? await listQuotationLinkOptions(project.funnelId)
      : []

  const fields: ProjectDetailData["fields"] = [
    { label: "Name", value: project.name, editKey: "name" },
    {
      label: "Status",
      editKey: "status",
      value: <StatusBadge key="status" status={project.status} />,
    },
    {
      label: "Project value (excl. tax)",
      editKey: "value",
      value: (
        <span key="value" className="font-semibold tabular-nums">
          {project.value ? formatMoney(project.value, project.currency) : "—"}
        </span>
      ),
    },
    { label: "Start date", value: formatDate(project.startDate), editKey: "startDate" },
    {
      label: "Account",
      value: accountName ? (
        <Link
          key="account"
          href={`/accounts/${project.accountId}`}
          className="font-medium link"
        >
          {accountName}
        </Link>
      ) : (
        "—"
      ),
    },
    {
      label: "Related sales funnels",
      value: detail.relatedFunnels.length ? (
        <div key="related-funnels" className="flex flex-col gap-1">
          {detail.relatedFunnels.map((funnel) => (
            <Link key={funnel.id} href={`/funnel/${funnel.id}`} className="font-medium link">{funnel.name}</Link>
          ))}
        </div>
      ) : "—",
    },
    {
      label: "Quotation",
      editKey: "quotationId",
      value: project.quotationId ? (
        <Link
          key="quotation"
          href={`/quotations/${project.quotationId}`}
          className="font-medium link"
        >
          {quotationNumber ?? "View quotation"}
        </Link>
      ) : (
        "—"
      ),
    },
    { label: "Account owner", value: ownerName ?? "—" },
  ]

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Projects", href: "/projects" },
            ...(accountName
              ? [{ label: accountName, href: `/accounts/${project.accountId}` }]
              : []),
            { label: project.name },
          ]}
          title={project.name}
          badges={<StatusBadge status={project.status} />}
          meta={
            <>
              {project.projectCode ? <span className="font-mono">{project.projectCode}</span> : null}
              {ownerName ? <span>Owner: {ownerName}</span> : null}
              {project.value ? (
                <span className="tabular-nums">{formatMoney(project.value, project.currency)}</span>
              ) : null}
            </>
          }
        />
        <ProjectDetailBody
          projectId={id}
          fields={fields}
          record={{ name: project.name, startDate: project.startDate, value: project.value, status: project.status, quotationId: project.quotationId, notes: project.notes }}
          quotationOptions={quotationOptions}
          notes={project.notes}
          milestones={milestones}
          projectValue={project.value}
          currency={project.currency}
          canManage={canUpdate}
          salesOrders={salesOrders}
          salesOrdersEnabled={modules.salesOrders}
          canSubmit={canSubmitSO}
          canApprove={canApproveSO}
          activity={activity}
          documents={documents}
          billing={billing}
        />
      </PageBody>
    </>
  )
}
