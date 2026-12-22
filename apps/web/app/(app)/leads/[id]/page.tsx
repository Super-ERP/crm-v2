
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import Link from "next/link"
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { InlineTitle } from "@/components/inline-field"
import { StatusBadge } from "@/components/status-badge"
import { Badge } from "@/components/ui/badge"
import { buildFunnelSteps, buildLeadSteps } from "@/components/stage-progress"
import { listActivities } from "@/app/(app)/_shared/activity-actions"
import { listEntityAttachments } from "@/app/(app)/_shared/attachment-actions"
import { listFunnelsWithStages } from "@/lib/lookups"
import { formatDate } from "@/lib/format"
import { approvalLinkRequest } from "@/lib/approval-links"
import { canOpenRecord } from "@/lib/record-link-access"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { getLead, updateLead } from "../actions"
import { getLatestLeadConversionForLead, listLeadConversionApprovals } from "../../approvals/lead-conversion-actions"
import { LeadConversionStatus } from "../../approvals/lead-conversion-cards"
import { LeadDetailActions } from "./lead-detail-actions"
import { LeadDetailBody, type LeadDetailSection } from "./lead-detail-body"

const STATUS_LABEL: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  disqualified: "Disqualified",
  converted: "Converted",
}

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const ctx = await requireContext()
  const [data, pipelines] = await Promise.all([
    getLead(id),
    listFunnelsWithStages(),
  ])
  if (!data) notFound()

  const { lead, stageName, funnelName, convertedOpportunityLabel, accountName, personName } = data
  const [activity, files] = await Promise.all([
    listActivities("lead", id),
    listEntityAttachments("lead", id),
  ])

  // Salesforce-named field sections (SPEC §2). Company Information groups the
  // company/contact-channel fields; Lead Information groups the lead's own
  // status/source/funnel data. Only fields already fetched are included.
  const companyInformation: LeadDetailSection["fields"] = [
    { label: "Company", value: lead.companyName ?? "—", editKey: "companyName" },
    { label: "Phone", value: lead.phone ?? "—", editKey: "phone" },
  ]

  const leadInformation: LeadDetailSection["fields"] = [
    {
      label: "Email",
      editKey: "email",
      value: lead.email ? (
        <a
          key="email"
          href={`mailto:${lead.email}`}
          className="link"
        >
          {lead.email}
        </a>
      ) : (
        "—"
      ),
    },
    { label: "Source", value: lead.source ?? "—", editKey: "source" },
    ...(funnelName ? [{ label: "Pipeline", value: funnelName }] : []),
    ...(lead.convertedOpportunityId ? [{label: "Converted Opportunity", value: convertedOpportunityLabel ?
      <Link key="converted-opportunity" href={`/opportunities/${lead.convertedOpportunityId}`} className="link">{convertedOpportunityLabel}</Link> : "Unavailable"}] : []),
    { label: "Created", value: formatDate(lead.createdAt) },
  ]

  // Remarks section: only when a disqualify reason is actually present.
  const remarks: { label: string; value: React.ReactNode }[] =
    lead.status === "disqualified" && lead.disqualifyReason
      ? [{ label: "Disqualify reason", value: lead.disqualifyReason }]
      : []

  const sections: LeadDetailSection[] = [
    { title: "Company Information", fields: companyInformation },
    { title: "Lead Information", fields: leadInformation },
    ...(remarks.length ? [{ title: "Remarks", fields: remarks }] : []),
  ]

  // Raw snapshot for the inline editors — updateLead is full-replace, so the
  // client merges the one edited field into this.
  const record = {
    name: lead.name,
    companyName: lead.companyName,
    email: lead.email,
    phone: lead.phone,
    source: lead.source,
    status: lead.status,
    pipelineId: lead.pipelineId,
    currentStageId: lead.currentStageId,
  }

  const isConverted =
    !!lead.convertedAccountId ||
    !!lead.convertedPersonId ||
    !!lead.convertedOpportunityId
  const canInlineRename =
    ctx.can(PERMISSIONS.LEAD_UPDATE) &&
    lead.status !== "converted" &&
    lead.status !== "disqualified"

  async function renameLead(next: string) {
    "use server"
    return updateLead(id, { ...record, name: next })
  }

  // When the lead has its own pipeline stage, render a funnel progress below
  // the lead-status progress. Stages come from the already-loaded pipelines
  // lookup (id/name/kind/sortOrder, ordered) — no extra fetch needed.
  const leadFunnelStages =
    lead.pipelineId && lead.currentStageId
      ? pipelines.find((f) => f.id === lead.pipelineId)?.stages ?? null
      : null
  const funnelProgress =
    leadFunnelStages && lead.currentStageId
      ? buildFunnelSteps(leadFunnelStages, lead.currentStageId)
      : null
  const leadProgress = buildLeadSteps(lead.status)
  const [myConversions, incomingConversions, latestConversion] = await Promise.all([
    listLeadConversionApprovals("mine", 0, id),
    listLeadConversionApprovals("incoming", 0, id),
    getLatestLeadConversionForLead(id),
  ])
  const conversion = incomingConversions.rows[0] ?? myConversions.rows[0] ?? latestConversion ?? undefined

  const request = approvalLinkRequest(conversion ? [{ kind: "lead", row: conversion }] : [])
  const links = await pageLinkAccess({
    ...request,
    account: [...(request.account ?? []), lead.convertedAccountId],
    person: [lead.convertedPersonId],
  })

  const hasLeadWorkflowActions =
    (!isConverted && conversion?.status !== "pending") || !!stageName || !!conversion

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Leads", href: "/leads" },
            { label: lead.name },
          ]}
          title={lead.name}
          titleSlot={
            <InlineTitle
              value={lead.name}
              editable={canInlineRename}
              label="lead name"
              onSave={renameLead}
            />
          }
          badges={
            <>
              <StatusBadge
                status={lead.status}
                label={STATUS_LABEL[lead.status] ?? lead.status}
              />
              {stageName ? (
                <Badge variant="outline" className="font-normal">
                  {stageName}
                </Badge>
              ) : null}
            </>
          }
        />
        <LeadDetailBody
          leadId={id}
          workflowActions={
            hasLeadWorkflowActions ? (
              <div key="lead-workflow-actions" className="grid min-w-0 gap-3">
                {!isConverted && conversion?.status !== "pending" ? <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">{conversion?.status === "rejected"
                    ? "The last conversion request was rejected. Update the Lead if needed, then convert again."
                    : "Convert sends this Lead to Sales Admin for account review, then to your Sales Manager."}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {stageName ? <Badge variant="outline" className="font-normal">{stageName}</Badge> : null}
                    <LeadDetailActions lead={lead} />
                  </div>
                </div> : stageName ? <Badge variant="outline" className="justify-self-start font-normal">{stageName}</Badge> : null}
                {conversion ? <div className={!isConverted && conversion.status !== "pending" ? "border-t pt-4" : undefined}>
                  <LeadConversionStatus row={conversion} links={links} incoming={incomingConversions.rows.length > 0} />
                </div> : null}
              </div>
            ) : undefined
          }
          canVoid={ctx.can(PERMISSIONS.LEAD_UPDATE)}
          status={lead.status}
          sections={sections}
          record={record}
          leadSteps={leadProgress.steps}
          leadNote={leadProgress.note}
          funnelSteps={funnelProgress?.steps ?? null}
          funnelNote={funnelProgress?.note ?? null}
          converted={
            isConverted
              ? {
                  accountId: canOpenRecord(links, "account", lead.convertedAccountId) ? lead.convertedAccountId : null,
                  accountName,
                  personId: canOpenRecord(links, "person", lead.convertedPersonId) ? lead.convertedPersonId : null,
                  personName,
                  funnelId: convertedOpportunityLabel ? lead.convertedOpportunityId : null,
                  funnelName: convertedOpportunityLabel,
                }
              : null
          }
          activity={activity}
          files={files.map((f) => ({ ...f, source: "Lead", ownedHere: true }))}
        />
      </PageBody>
    </>
  )
}
