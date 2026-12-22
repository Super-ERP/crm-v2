"use client"

import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog"
import { decideFunnelCreation } from "@/app/(app)/funnel/actions"
import { showActionError } from "@/lib/show-action-error"
import { formatDate, formatMoney } from "@/lib/format"
import { ApprovalReviewFrame, ApprovalFact, ApprovalFacts, ApprovalSection, ApprovalOutcome, ApprovalRequestMetadata } from "./approval-review-parts"
import type { FunnelCreationApprovalRow } from "./funnel-creation-actions"

type Decision = "approved" | "rejected" | "cancelled"
const LABELS: Record<Decision, string> = { approved: "Approve Funnel", rejected: "Reject", cancelled: "Cancel request" }
const TITLES: Record<Decision, string> = { approved: "Approve new Funnel", rejected: "Reject new Funnel", cancelled: "Cancel this request?" }
const DONE: Record<Decision, string> = { approved: "Funnel created", rejected: "Funnel request rejected", cancelled: "Funnel request cancelled" }

function FunnelCreationDecision({ row, decision }: { row: FunnelCreationApprovalRow; decision: Decision }) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [reason, setReason] = React.useState("")
  const [pending, startTransition] = React.useTransition()
  const description = decision === "approved"
    ? `${row.funnelName} will be created${row.stageName ? ` at ${row.stageName}` : ""} and assigned to ${row.requesterName ?? "the requester"}.`
    : decision === "rejected" ? `${row.funnelName} will not be created. The requester sees your reason.`
    : `${row.funnelName} will not be created. You can submit it again later.`
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger render={<Button className="min-h-10 max-sm:min-h-11" variant={decision === "approved" ? "default" : "outline"}>{LABELS[decision]}</Button>} />
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{TITLES[decision]}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      {decision === "rejected" ? <div className="grid gap-2">
        <Label required htmlFor={`funnel-reject-${row.id}`}>Rejection reason</Label>
        <Textarea id={`funnel-reject-${row.id}`} value={reason} maxLength={1000} onChange={e => setReason(e.target.value)} rows={3} />
      </div> : null}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{decision === "cancelled" ? "Keep request" : "Back"}</AlertDialogCancel>
        <AlertDialogAction variant={decision === "approved" ? "default" : "destructive"} disabled={pending || (decision === "rejected" && !reason.trim())} onClick={e => {
          e.preventDefault()
          startTransition(async () => {
            const result = await decideFunnelCreation(row.id, decision, reason)
            if (!result.ok) { showActionError(result); return }
            toast.success(DONE[decision])
            setOpen(false)
            router.refresh()
          })
        }}>{pending ? "Saving…" : LABELS[decision]}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function FunnelCreationReview({ row, incoming, links }: { row: FunnelCreationApprovalRow; incoming: boolean; links?: LinkAccess }) {
  const pending = row.status === "pending"
  const opensFunnel = canOpenRecord(links, "funnel", row.funnelId)
  const recordHref = opensFunnel ? `/funnel/${row.funnelId}` : canOpenRecord(links, "account", row.accountId) ? `/accounts/${row.accountId}` : undefined
  return <ApprovalReviewFrame kind="funnel_create" title={row.funnelName} subtitle={row.accountName} status={row.status} statusLabel={pending ? "Awaiting manager" : undefined}
    recordHref={recordHref} recordLabel={opensFunnel ? "View funnel" : "View account"}
    actions={incoming && pending ? <>{row.canCancel ? <FunnelCreationDecision row={row} decision="cancelled"/> : null}{row.canApprove ? <><FunnelCreationDecision row={row} decision="rejected"/><FunnelCreationDecision row={row} decision="approved"/></> : null}</> : row.canCancel ? <FunnelCreationDecision row={row} decision="cancelled"/> : null}>
    {pending ? <ApprovalSection title="What approval does">
      <p className="text-sm text-muted-foreground">Creates this Funnel{row.opportunityName ? ` under ${row.opportunityName}` : " with its own Opportunity"} using the submitted details. Nothing is created until the manager approves.</p>
    </ApprovalSection> : null}
    <ApprovalOutcome label={row.status === "cancelled" ? "Cancellation note" : "Rejection reason"} text={row.rejectionReason} tone="danger"/>
    <ApprovalSection title="Funnel">
      <ApprovalFacts>
        <ApprovalFact label="Estimated deal value (excl. tax)"><span className="text-2xl font-semibold tabular-nums">{row.estimatedAmount ? formatMoney(row.estimatedAmount, row.currency ?? undefined) : "—"}</span></ApprovalFact>
        <ApprovalFact label="Account">{row.accountId ? <RecordReference href={`/accounts/${row.accountId}`} label={row.accountName ?? "Account"} available={canOpenRecord(links, "account", row.accountId)} /> : "—"}</ApprovalFact>
        <ApprovalFact label="Opportunity">{row.opportunityId ? <RecordReference href={`/opportunities/${row.opportunityId}`} label={row.opportunityName} available={canOpenRecord(links, "opportunity", row.opportunityId)} /> : row.opportunityName ?? "New Opportunity"}</ApprovalFact>
        <ApprovalFact label="Starting stage">{row.stageName ?? "—"}</ApprovalFact>
        <ApprovalFact label="Project Nature">{row.projectNatureCode || "—"}</ApprovalFact>
        <ApprovalFact label="Expected close date">{row.expectedCloseDate ? formatDate(row.expectedCloseDate) : "—"}</ApprovalFact>
      </ApprovalFacts>
    </ApprovalSection>
    {row.description ? <ApprovalSection title="Description"><p className="whitespace-pre-wrap text-sm text-muted-foreground">{row.description}</p></ApprovalSection> : null}
    <ApprovalRequestMetadata row={row} incoming={incoming}/>
    {pending && row.canCancel ? <p className="text-xs text-muted-foreground">These are the submitted Funnel details. To change them, cancel and submit a new Funnel.</p> : null}
  </ApprovalReviewFrame>
}
