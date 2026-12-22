"use client"

import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { useConversionDuplicateCheck } from "@/hooks/use-conversion-duplicate-check"
import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import Link from "next/link"
import { LeadConversionSection } from "@/components/lead-conversion-section"
import { LocationFields } from "@/components/location-fields"
import { Combobox } from "@/components/ui/combobox"
import { Badge } from "@/components/ui/badge"
import { CheckCircle2Icon, TriangleAlertIcon, LoaderCircleIcon, ChevronDown, Paperclip } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogClose, DialogDescription } from "@/components/ui/dialog"
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog"
import { showActionError } from "@/lib/show-action-error"
import { ApprovalReviewFrame, ApprovalFact, ApprovalFacts, ApprovalSection, ApprovalOutcome, ApprovalProgress, ApprovalReviewStatus, ApprovalRequestMetadata, type ApprovalStep } from "./approval-review-parts"
import { formatDate } from "@/lib/format"
import {
  decideLeadConversionAction,
  leadConversionReadinessAction,
  listConversionParentOptionsAction,
  type LeadConversionApprovalRow,
} from "./lead-conversion-actions"

const STANDALONE_PARENT = "__standalone__"

function ConversionDecision({ row, decision, unavailable = false }: { row: LeadConversionApprovalRow; decision: "approved" | "rejected" | "cancelled"; unavailable?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [reason, setReason] = React.useState("")
  const [accountCode, setAccountCode] = React.useState("")
  const [pending, startTransition] = React.useTransition()
  const accountReview = !row.accountConfirmedBy
  const [existingAccountId, setExistingAccountId] = React.useState<string>(row.inputSnapshot.existingAccountId ?? "")
  const needsNewAccount = accountReview && !existingAccountId
  const [selectedParentId, setSelectedParentId] = React.useState<string>(row.inputSnapshot.parentAccountId ?? "")
  const [parentOptions, setParentOptions] = React.useState<{ id: string; name: string }[]>(() =>
    row.inputSnapshot.parentAccountId && row.parentAccountName
      ? [{ id: row.inputSnapshot.parentAccountId, name: row.parentAccountName }]
      : []
  )
  const parentAccountId = selectedParentId || null
  React.useEffect(() => {
    if (!open || !accountReview || typeof listConversionParentOptionsAction !== "function") return
    let active = true
    listConversionParentOptionsAction()
      .then((rows) => {
        if (active) setParentOptions(rows)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [open, accountReview])
  const [newType, setNewType] = React.useState<"client" | "reseller">(row.inputSnapshot.newAccount?.accountType ?? "client")
  const [registrationNumber, setRegistrationNumber] = React.useState(row.inputSnapshot.newAccount?.registrationNumber ?? "")
  const [newPhone, setNewPhone] = React.useState(row.inputSnapshot.newAccount?.phone ?? "")
  const [addr, setAddr] = React.useState({
    line1: row.inputSnapshot.newAccount?.address?.line1 ?? "",
    locationCityId: row.inputSnapshot.newAccount?.address?.locationCityId ?? "",
    city: row.inputSnapshot.newAccount?.address?.city ?? "",
    state: row.inputSnapshot.newAccount?.address?.state ?? "",
    postcode: row.inputSnapshot.newAccount?.address?.postcode ?? "",
    country: row.inputSnapshot.newAccount?.address?.country ?? "",
  })
  const validCode = /^[A-Z0-9]{2,6}$/.test(accountCode.trim())
  const duplicate = useConversionDuplicateCheck(
    row.leadId,
    registrationNumber,
    validCode ? accountCode : undefined,
    open && decision === "approved" && needsNewAccount,
    parentAccountId
  )
  const codeMessage = !accountCode ? "" : !validCode ? "Use 2–6 letters or digits." : duplicate.checking ? "Checking…" : duplicate.error ? duplicate.error : duplicate.codeDuplicate ? "Account code already exists." : "Account code is available."
  const label = decision === "approved" ? (accountReview ? "Confirm account" : "Approve conversion") : decision === "rejected" ? "Reject" : "Cancel request"
  const ssmSatisfied = !!parentAccountId || !!registrationNumber.trim()
  const blocked = pending || (decision === "rejected" && !reason.trim()) || (decision === "approved" && (duplicate.blocked || (needsNewAccount && (!ssmSatisfied || !addr.country || !/^[A-Z0-9]{2,6}$/.test(accountCode.trim())))))
  function submit() {
      startTransition(async () => {
        const result = await decideLeadConversionAction(
          row.id,
          decision === "approved" && accountReview ? "confirmed" : decision,
          reason,
          existingAccountId && !row.inputSnapshot.existingAccountId
            ? { existingAccountId }
            : { accountCode, parentAccountId, newAccount: { accountType: newType, registrationNumber, phone: newPhone, address: addr } }
        )
        if (!result.ok) { showActionError(result); return }
        toast.success(decision === "approved" ? (accountReview ? "Account confirmed. Sent to Sales Manager." : "Lead converted") : decision === "rejected" ? "Conversion rejected" : "Conversion request cancelled")
        setOpen(false)
        router.refresh()
      })
  }
  if (decision === "approved" && accountReview) {
    return <Dialog open={open} onOpenChange={next => { if (!pending) setOpen(next) }}>
      <DialogTrigger render={<Button className="min-h-10 max-sm:min-h-11" disabled={unavailable}>{label}</Button>} />
      <DialogContent size="wide" className="sm:max-w-3xl" showCloseButton={!pending}>
        <DialogHeader><DialogTitle>Review account</DialogTitle>
          <DialogDescription>Check for duplicates, complete the Account details, then send the request to the Sales Manager.</DialogDescription>
        </DialogHeader>
        <LeadConversionSection kind="account" description={`Contact: ${row.leadName}`}>
          <div className="grid gap-1"><span className="text-sm font-medium">Account</span>
            <p className="text-sm">
              {needsNewAccount
                ? parentAccountId
                  ? `New subaccount under ${parentOptions.find((p) => p.id === parentAccountId)?.name || row.parentAccountName || "parent"}`
                  : "New account"
                : "Existing account"} — {row.accountName || row.companyName || row.leadName}
            </p>
          </div>
          {accountReview && !row.inputSnapshot.existingAccountId && parentOptions.length > 0 ? (
            <div className="grid gap-2">
              <Label htmlFor={`review-existing-${row.id}`}>Use existing account instead (if duplicate SSM / company)</Label>
              <Combobox
                id={`review-existing-${row.id}`}
                value={existingAccountId || STANDALONE_PARENT}
                onChange={(v) => setExistingAccountId(v && v !== STANDALONE_PARENT ? v : "")}
                options={[
                  { value: STANDALONE_PARENT, label: "Create new account" },
                  ...parentOptions.map((p) => ({ value: p.id, label: p.name })),
                ]}
                placeholder="Create new account"
                searchPlaceholder="Search existing accounts…"
              />
            </div>
          ) : null}
          {needsNewAccount && parentOptions.length > 0 ? (
            <div className="grid gap-2">
              <Label htmlFor={`review-parent-${row.id}`}>Parent account (subaccount classification)</Label>
              <Combobox
                id={`review-parent-${row.id}`}
                value={selectedParentId || STANDALONE_PARENT}
                onChange={(v) => setSelectedParentId(v && v !== STANDALONE_PARENT ? v : "")}
                options={[
                  { value: STANDALONE_PARENT, label: "None — standalone individual account" },
                  ...parentOptions.map((p) => ({ value: p.id, label: p.name })),
                ]}
                placeholder="Standalone individual account"
                searchPlaceholder="Search parent accounts…"
              />
            </div>
          ) : null}
          <Link className="link inline-flex items-center gap-1.5 justify-self-start text-sm" href={`/leads/${row.leadId}?tab=documents`} target="_blank" rel="noreferrer"><Paperclip className="size-4" aria-hidden/>Open the Lead&apos;s documents</Link>
          {needsNewAccount ? (
            <div className="grid gap-4 border-t pt-4">
              <h3 className="text-sm font-medium">Account details</h3>
              <div className="grid items-start gap-4 sm:grid-cols-2">
                {!row.inputSnapshot.existingAccountId ? <div className="grid gap-2"><Label required htmlFor={`review-code-${row.id}`}>Account Code</Label><Input id={`review-code-${row.id}`} value={accountCode} onChange={e => setAccountCode(e.target.value.toUpperCase())} maxLength={6} aria-invalid={!!duplicate.codeDuplicate || (!!accountCode && !validCode)} aria-describedby={`review-code-status-${row.id}`} /><p id={`review-code-status-${row.id}`} role="status" className={`text-sm ${duplicate.codeDuplicate || duplicate.error || (!!accountCode && !validCode) ? "text-destructive" : "text-muted-foreground"}`}>{codeMessage}</p></div> : null}
                <div className="grid gap-2">
                  <Label htmlFor="new-acct-type">Type</Label>
                  <Combobox
                    id="new-acct-type"
                    value={newType}
                    onChange={(v) => setNewType(v === "reseller" ? "reseller" : "client")}
                    options={[
                      { value: "client", label: "Client (end user)" },
                      { value: "reseller", label: "Reseller (channel)" },
                    ]}
                    placeholder="Client (end user)"
                  />
                </div>
                <div className="grid gap-2">
                  <Label required={!parentAccountId} htmlFor="new-acct-ssm">SSM registration number</Label>
                  <Input
                    required={!parentAccountId}
                    id="new-acct-ssm"
                    placeholder={parentAccountId ? "Leave blank to inherit parent SSM" : undefined}
                    aria-invalid={!!duplicate.registrationDuplicate}
                    aria-describedby={registrationNumber.trim() ? "new-acct-ssm-status" : undefined}
                    value={registrationNumber}
                    onChange={e => setRegistrationNumber(e.target.value)}
                    maxLength={120}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="new-acct-phone">Office phone</Label>
                  <Input
                    id="new-acct-phone"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="03-2782 2100"
                  />
                </div>
              </div>

              {registrationNumber.trim() ? <div id="new-acct-ssm-status" role="status" className="flex flex-wrap items-center gap-2 text-xs">
                {duplicate.checking ? <span className="inline-flex items-center gap-1 text-muted-foreground"><LoaderCircleIcon className="size-3 animate-spin" aria-hidden="true"/>Checking existing accounts…</span> : duplicate.error ? <span className="text-destructive">{duplicate.error}</span> : <>
                  <Badge variant="outline" className={duplicate.registrationDuplicate ? "text-destructive" : "text-muted-foreground"}>{duplicate.registrationDuplicate ? <TriangleAlertIcon aria-hidden="true"/> : <CheckCircle2Icon aria-hidden="true"/>}{duplicate.registrationDuplicate ? "SSM already exists — select the existing account" : "No SSM match in CRM"}</Badge>
                  <Badge variant="outline" className={duplicate.similarName ? "text-warning" : "text-muted-foreground"}>{duplicate.similarName ? <TriangleAlertIcon aria-hidden="true"/> : <CheckCircle2Icon aria-hidden="true"/>}{duplicate.similarName ? "Similar company name found" : "No similar company name"}</Badge>
                  {duplicate.registrationDuplicate || duplicate.similarName ? <Link className="link" href="/accounts" target="_blank" rel="noreferrer">Review accounts ↗</Link> : null}
                </>}
              </div> : null}
              <div className="grid gap-4 border-t pt-4">
                <h3 className="text-sm font-medium">Billing address</h3>
                <div className="grid gap-2">
                  <Label htmlFor="new-acct-line1">Address line 1</Label>
                  <Input
                    id="new-acct-line1"
                    value={addr.line1}
                    onChange={(e) => setAddr((a) => ({ ...a, line1: e.target.value }))}
                    placeholder="Level 10, Menara ABC, Jalan Sultan Ismail"
                  />
                </div>
                <LocationFields idPrefix="new-acct" countryRequired value={addr} onChange={next=>setAddr(a=>({...a,country:next.country ?? "",state:next.state ?? "",city:next.city ?? "",locationCityId:next.locationCityId ?? ""}))}>
                  <div className="grid gap-2"><Label htmlFor="new-acct-postcode">Postcode</Label><Input id="new-acct-postcode" value={addr.postcode} onChange={e=>setAddr(a=>({...a,postcode:e.target.value}))}/></div>
                </LocationFields>
              </div>
            </div>
          ) : null}
        </LeadConversionSection>
        {row.inputSnapshot.createOpportunity && <LeadConversionSection kind="opportunity" description="Submitted by Sales">
          <dl className="grid gap-4 sm:grid-cols-2">
            <ApprovalFact label="Project Nature">{row.inputSnapshot.projectNatureCode || "—"}</ApprovalFact>
            <ApprovalFact label="Expected close date">{row.inputSnapshot.expectedCloseDate ? formatDate(row.inputSnapshot.expectedCloseDate) : "—"}</ApprovalFact>
            <div className="sm:col-span-2"><ApprovalFact label="Opportunity name">{row.inputSnapshot.opportunityName || row.opportunityName || "—"}</ApprovalFact></div>
            <div className="sm:col-span-2"><ApprovalFact label="Funnel name">{row.inputSnapshot.funnelName || row.inputSnapshot.opportunityName || "—"}</ApprovalFact></div>
          </dl>
        </LeadConversionSection>}
        <DialogFooter>
          {duplicate.error && <Button type="button" variant="ghost" className="sm:mr-auto" onClick={duplicate.retry}>Retry duplicate check</Button>}
          <DialogClose render={<Button variant="outline" disabled={pending}>Cancel</Button>} />
          <Button disabled={blocked} onClick={submit}>{pending ? "Saving…" : "Confirm account"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  }
  const cancelling = decision === "cancelled"
  const title = decision === "approved" ? "Approve conversion" : decision === "rejected" ? "Reject conversion" : "Cancel this request?"
  const description = decision === "approved"
    ? `${row.leadName} will be converted. Its Account${row.inputSnapshot.createOpportunity ? ", Opportunity and first Funnel are" : " is"} created now.`
    : decision === "rejected" ? `${row.leadName} stays unconverted. The salesperson sees your reason.`
    : `${row.leadName} stays unconverted. You can convert it again later.`
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger render={<Button className="min-h-10 max-sm:min-h-11" variant={decision === "approved" ? "default" : "outline"} disabled={unavailable}>{label}</Button>} />
    <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      {decision === "rejected" ? <div className="grid gap-2"><Label required htmlFor={`lead-reject-${row.id}`}>Rejection reason</Label><Textarea id={`lead-reject-${row.id}`} value={reason} maxLength={1000} rows={3} onChange={e => setReason(e.target.value)} /></div> : null}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>{cancelling ? "Keep request" : "Back"}</AlertDialogCancel>
        <AlertDialogAction variant={decision === "approved" ? "default" : "destructive"} disabled={blocked} onClick={e => { e.preventDefault(); submit() }}>{pending ? "Saving…" : label}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

const ACCOUNT_TYPE_LABELS: Record<string, string> = { client: "Client (end user)", reseller: "Reseller (channel)" }

/** Lead conversion runs Sales → Sales Admin → Sales Manager. Shared by the queue, review pane and Lead page. */
export function leadConversionStatusLabel(row: Pick<LeadConversionApprovalRow, "status" | "accountConfirmedBy">) {
  if (row.status !== "pending") return undefined
  return row.accountConfirmedBy ? "Awaiting Sales Manager" : "Awaiting Sales Admin"
}

function conversionSteps(row: LeadConversionApprovalRow): ApprovalStep[] {
  const confirmed = !!row.accountConfirmedBy
  const stoppedAtAdmin = (row.status === "rejected" || row.status === "cancelled") && !confirmed
  const stoppedAtManager = (row.status === "rejected" || row.status === "cancelled") && confirmed
  const stopLabel = row.status === "cancelled" ? "Cancelled by requester"
    : [`Rejected${row.approverName ? ` by ${row.approverName}` : ""}`, row.decidedAt ? formatDate(row.decidedAt) : null].filter(Boolean).join(" · ")
  return [
    { label: "Submitted", state: "done", detail: [row.requesterName, row.requestedAt ? formatDate(row.requestedAt) : null].filter(Boolean).join(" · ") },
    { label: "Sales Admin confirms account", state: confirmed ? "done" : stoppedAtAdmin ? "stopped" : row.status === "pending" ? "current" : "upcoming",
      detail: confirmed ? [row.accountReviewerName, row.accountConfirmedAt ? formatDate(row.accountConfirmedAt) : null].filter(Boolean).join(" · ") : stoppedAtAdmin ? stopLabel : row.status === "pending" ? "Waiting for review" : undefined },
    { label: "Sales Manager approves", state: row.status === "approved" ? "done" : stoppedAtManager ? "stopped" : confirmed && row.status === "pending" ? "current" : "upcoming",
      detail: row.managerStepSkipped ? "Not required: the requester approves conversions" : row.status === "approved" ? [row.approverName, row.decidedAt ? formatDate(row.decidedAt) : null].filter(Boolean).join(" · ") : stoppedAtManager ? stopLabel : confirmed && row.status === "pending" ? row.approverName ?? "Waiting for review" : undefined },
    { label: "Lead converted", state: row.status === "approved" ? "done" : "upcoming" },
  ]
}

type Readiness = { checking: boolean; problem: string | null; recheck: () => void }

/** Runs the server's read-only check for the reviewer's step whenever a pending request is opened. */
function useConversionReadiness(row: LeadConversionApprovalRow, enabled: boolean): Readiness {
  const [state, setState] = React.useState<{ key: string; problem: string | null } | null>(null)
  const [attempt, recheck] = React.useReducer((n: number) => n + 1, 0)
  const key = `${row.id}:${row.accountConfirmedBy ?? ""}:${attempt}`
  React.useEffect(() => {
    if (!enabled) return
    let current = true
    leadConversionReadinessAction(row.id)
      .then(result => { if (current) setState({ key, problem: result.ready ? null : result.problem }) })
      .catch(() => { if (current) setState({ key, problem: "Could not check this request. Recheck before deciding." }) })
    return () => { current = false }
  }, [enabled, row.id, key])
  const done = state?.key === key
  return { checking: enabled && !done, problem: enabled && done ? state.problem : null, recheck }
}

function ReadinessNotice({ readiness }: { readiness: Readiness }) {
  if (readiness.checking) return <p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin" aria-hidden/>Checking this request…</p>
  if (!readiness.problem) return null
  return <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
    <div className="flex min-w-0 gap-2"><TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden/><div className="min-w-0 space-y-0.5"><p className="text-sm font-semibold text-destructive">This request can’t be approved yet</p><p className="text-sm text-muted-foreground">{readiness.problem}</p></div></div>
    <Button size="sm" variant="outline" onClick={readiness.recheck}>Check again</Button>
  </div>
}

function conversionDecisionActions(row: LeadConversionApprovalRow, incoming: boolean, readiness?: Readiness) {
  if (row.status !== "pending") return null
  if (incoming) {
    const canDecide = row.canDecide !== false
    return (
      <>
        {row.canCancel && !canDecide ? <ConversionDecision row={row} decision="cancelled" /> : null}
        {canDecide ? (
          <>
            <ConversionDecision row={row} decision="rejected" />
            <ConversionDecision row={row} decision="approved" unavailable={!!readiness && (readiness.checking || !!readiness.problem)} />
          </>
        ) : null}
      </>
    )
  }
  return row.canCancel ? <ConversionDecision row={row} decision="cancelled" /> : null
}

function ConversionDetails({ row, links }: { row: LeadConversionApprovalRow; links?: LinkAccess }) {
  const input = row.inputSnapshot
  const address = Object.values(input.newAccount?.address ?? {}).filter(Boolean).join(", ")
  const fallbackName = `${row.companyName || row.leadName} opportunity`
  return <>
    <ApprovalSection title="Account">
      <ApprovalFacts>
        <ApprovalFact label={input.existingAccountId ? "Existing account" : input.parentAccountId ? "New subaccount" : "New account"}>
          {input.existingAccountId ? <RecordReference href={`/accounts/${input.existingAccountId}`} label={row.accountName ?? row.companyName ?? "Account"} available={canOpenRecord(links, "account", input.existingAccountId)} /> : row.accountName ?? row.companyName ?? "—"}
          {input.parentAccountId ? (
            <span className="block text-muted-foreground">Parent: <RecordReference href={`/accounts/${input.parentAccountId}`} label={row.parentAccountName} available={canOpenRecord(links, "account", input.parentAccountId)} /></span>
          ) : null}
        </ApprovalFact>
        <ApprovalFact label="Contact">{row.leadName}<span className="block text-muted-foreground">{[row.email ?? "No email", row.phone].filter(Boolean).join(" · ")}</span></ApprovalFact>
        {!input.existingAccountId ? <>
          <ApprovalFact label="Account Code">{row.reviewedAccountCode ?? "Assigned by Sales Admin"}</ApprovalFact>
          <ApprovalFact label="SSM registration number">{input.newAccount?.registrationNumber || (input.parentAccountId ? "Inherited / entered by Sales Admin" : "Entered by Sales Admin")}</ApprovalFact>
          <ApprovalFact label="Account type">{ACCOUNT_TYPE_LABELS[input.newAccount?.accountType ?? "client"]}</ApprovalFact>
          <ApprovalFact label="Office phone">{input.newAccount?.phone || "—"}</ApprovalFact>
          <div className="sm:col-span-2"><ApprovalFact label="Billing address">{address || "—"}</ApprovalFact></div>
        </> : null}
      </ApprovalFacts>
    </ApprovalSection>
    {input.createOpportunity ? <ApprovalSection title="Opportunity & Funnel">
      <ApprovalFacts>
        <ApprovalFact label={input.existingOpportunityId ? "Existing Opportunity" : "Opportunity"}>
          {input.existingOpportunityId ? <RecordReference href={`/opportunities/${input.existingOpportunityId}`} label={row.existingOpportunityName} available={canOpenRecord(links, "opportunity", input.existingOpportunityId)} /> : input.opportunityName || fallbackName}
        </ApprovalFact>
        <ApprovalFact label="Funnel">{input.funnelName || input.opportunityName || fallbackName}</ApprovalFact>
        <ApprovalFact label="Project Nature">{input.projectNatureCode || "Missing — cancel and resubmit"}</ApprovalFact>
        <ApprovalFact label="Expected close date">{input.expectedCloseDate ? formatDate(input.expectedCloseDate) : "—"}</ApprovalFact>
      </ApprovalFacts>
    </ApprovalSection> : <ApprovalSection title="Opportunity & Funnel"><p className="text-sm text-muted-foreground">No Opportunity was requested.</p></ApprovalSection>}
    <ApprovalSection title="Supporting documents">
      <Link className="link inline-flex items-center gap-1.5 text-sm" href={`/leads/${row.leadId}?tab=documents`} target="_blank"><Paperclip className="size-4" aria-hidden/>Open the Lead&apos;s documents</Link>
    </ApprovalSection>
  </>
}

/** Compact status for the Lead page: progress, outcome and the next action, without repeating the Lead header. */
export function LeadConversionStatus({ row, incoming, links }: { row: LeadConversionApprovalRow; incoming: boolean; links?: LinkAccess }) {
  const canDecide = incoming && row.canDecide !== false
  const readiness = useConversionReadiness(row, canDecide && row.status === "pending")
  const actions = conversionDecisionActions(row, incoming, readiness)
  return <section aria-label="Conversion request" className="grid gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Conversion request</h3>
      <ApprovalReviewStatus status={row.status} label={leadConversionStatusLabel(row)}/>
    </div>
    <ApprovalProgress steps={conversionSteps(row)} label="Conversion progress"/>
    <ApprovalOutcome label={row.status === "cancelled" ? "Cancellation note" : "Rejection reason"} text={row.rejectionReason} tone="danger"/>
    {canDecide ? <ReadinessNotice readiness={readiness}/> : null}
    {row.status === "pending" ? <details className="group rounded-md border">
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Submitted details<ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden/></summary>
      <div className="space-y-6 border-t p-3"><ConversionDetails row={row} links={links}/></div>
    </details> : null}
    {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    {row.status === "pending" && row.canCancel ? <p className="text-xs text-muted-foreground">To change the submitted details, cancel the request and convert again.</p> : null}
  </section>
}

export function LeadConversionApprovalCard({ row, incoming, links }: { row: LeadConversionApprovalRow; incoming: boolean; links?: LinkAccess }) {
  const confirmed = !!row.accountConfirmedBy
  const canDecide = incoming && row.canDecide !== false
  const readiness = useConversionReadiness(row, canDecide && row.status === "pending")
  return <ApprovalReviewFrame kind="lead" title={row.leadName} subtitle={row.companyName} status={row.status} statusLabel={leadConversionStatusLabel(row)} recordHref={`/leads/${row.leadId}`} recordLabel="View lead" actions={conversionDecisionActions(row, incoming, readiness)}>
    <ApprovalProgress steps={conversionSteps(row)} label="Conversion progress"/>
    {canDecide ? <ReadinessNotice readiness={readiness}/> : null}
    {row.status === "pending" ? <ApprovalSection title="What approval does">
      <p className="text-sm text-muted-foreground">{confirmed
        ? "Converts the Lead and creates its Account, Opportunity and first Funnel. Nothing is created until you approve."
        : "Confirms the Account details and Account Code, then sends the request to the salesperson’s reporting Sales Manager."}</p>
    </ApprovalSection> : null}
    <ApprovalOutcome label={row.status === "cancelled" ? "Cancellation note" : "Rejection reason"} text={row.rejectionReason} tone="danger"/>
    <ConversionDetails row={row} links={links}/>
    <ApprovalRequestMetadata row={row.status === "pending" && !confirmed ? { ...row, approverName: "Sales Admin review pool" } : row} incoming={incoming}/>
    {row.status === "pending" && row.canCancel ? <p className="text-xs text-muted-foreground">These are the submitted conversion details. To change them, cancel and resubmit the request.</p> : null}
  </ApprovalReviewFrame>
}
