import { notFound, redirect } from "next/navigation"
import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { StatusBadge } from "@/components/status-badge"
import { Badge } from "@/components/ui/badge"
import { FINANCE_KINDS, type FinanceDocKind } from "@/lib/finance-kinds"
import { formatDate, formatMoney } from "@/lib/format"
import { requireContext } from "@/lib/server-context"
import { requireEntitledRoute } from "@/lib/module-guard"
import { PERMISSIONS } from "@/lib/permissions"
import { listActivities } from "@/app/(app)/_shared/activity-actions"
import { listEntityDocuments } from "@/app/(app)/_shared/attachment-actions"
import { getFinanceDoc } from "../actions"
import { DocDetailBody } from "./doc-detail-body"

export default async function FinanceDocPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireEntitledRoute("finance")
  const ctx = await requireContext()
  if (!ctx.can(PERMISSIONS.FINANCE_VIEW)) redirect("/dashboard")

  const { id } = await params
  const detail = await getFinanceDoc(id)
  if (!detail) notFound()

  const [activity, documents] = await Promise.all([
    listActivities("finance_doc", id),
    listEntityDocuments("finance_doc", id),
  ])

  const kindMeta = FINANCE_KINDS[detail.doc.kind as FinanceDocKind]

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Billing", href: "/billing" },
            ...(detail.doc.projectId && (detail.projectName || detail.doc.projectCode)
              ? [
                  {
                    label: detail.projectName ?? detail.doc.projectCode!,
                    href: detail.references?.project === true ? `/projects/${detail.doc.projectId}` : undefined,
                  },
                ]
              : []),
            { label: detail.doc.number },
          ]}
          title={detail.doc.number}
          badges={
            <>
              <Badge variant="outline">{kindMeta.label}</Badge>
              <StatusBadge status={detail.doc.status} />
            </>
          }
          meta={
            <>
              {detail.doc.partyName ? (
                <span className="font-medium text-foreground/80">{detail.doc.partyName}</span>
              ) : null}
              <span className="tabular-nums">{formatMoney(detail.doc.amount, detail.doc.currency)}</span>
              {detail.doc.docDate ? <span>{formatDate(detail.doc.docDate)}</span> : null}
            </>
          }
        />
        <DocDetailBody
          detail={detail}
          activity={activity}
          documents={documents}
          canManage={ctx.can(PERMISSIONS.FINANCE_MANAGE)}
        />
      </PageBody>
    </>
  )
}
