"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ArrowLeftRight } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Combobox } from "@/components/ui/combobox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DIALOG_FORM_BODY_CLASS,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { accountKindLabel, isPureResellerAccount } from "@/lib/account-kind"
import type { Option } from "@/lib/lookups"
import { showActionError } from "@/lib/show-action-error"
import type { OpportunityReassignImpact } from "@/server/services/opportunity-account-reassign"
import {
  getOpportunityReassignImpactAction,
  reassignOpportunityAccountAction,
} from "../actions"

export function ReassignOpportunityAccountDialog({
  opportunityId,
  currentAccountId,
  accounts,
}: {
  opportunityId: string
  currentAccountId: string
  accounts: Option[]
}) {
  const router = useRouter()
  const formId = React.useId()
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [impact, setImpact] = React.useState<OpportunityReassignImpact | null>(null)
  const [loadError, setLoadError] = React.useState("")
  const [targetAccountId, setTargetAccountId] = React.useState("")
  const [preserveBillTo, setPreserveBillTo] = React.useState(true)
  const [ackProjectCode, setAckProjectCode] = React.useState(false)
  const [reason, setReason] = React.useState("")

  const eligibleOptions = React.useMemo(
    () =>
      accounts
        .filter((a) => a.id !== currentAccountId && !isPureResellerAccount(a))
        .map((a) => ({
          value: a.id,
          label: a.accountType === "reseller" ? `${a.name} (${accountKindLabel(a)})` : a.name,
        })),
    [accounts, currentAccountId]
  )

  const selectedTarget = React.useMemo(
    () => accounts.find((a) => a.id === targetAccountId) ?? null,
    [accounts, targetAccountId]
  )

  async function handleOpen() {
    setOpen(true)
    setLoading(true)
    setLoadError("")
    setImpact(null)
    setTargetAccountId("")
    setAckProjectCode(false)
    setReason("")
    try {
      const res = await getOpportunityReassignImpactAction(opportunityId)
      if (!res.ok) {
        setLoadError(res.error)
      } else {
        setImpact(res.data)
        setPreserveBillTo(!res.data.currentAccountInactive && res.data.currentAccountIsReseller)
      }
    } finally {
      setLoading(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!targetAccountId || !reason.trim()) return
    setSubmitting(true)
    try {
      const res = await reassignOpportunityAccountAction({
        opportunityId,
        targetAccountId,
        reason,
        preserveBillToOnQuotes: preserveBillTo,
        acknowledgeProjectCode: ackProjectCode,
      })
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(
        `Reassigned ${res.data.funnelsUpdated} funnel(s) to the selected End User Account${
          res.data.quotesPreservedBillTo > 0
            ? ` (kept ${res.data.quotesPreservedBillTo} quotation Bill To link(s))`
            : ""
        }.`
      )
      setOpen(false)
      router.refresh()
    } finally {
      setSubmitting(false)
    }
  }

  const canSubmit =
    Boolean(impact) &&
    impact!.blockers.length === 0 &&
    Boolean(targetAccountId) &&
    Boolean(reason.trim()) &&
    (!impact!.requiresProjectCodeAck || ackProjectCode) &&
    !submitting

  return (
    <>
      <Button type="button" variant="outline" size="xs" onClick={handleOpen}>
        <ArrowLeftRight className="size-3" />
        Reassign
      </Button>
      <Dialog open={open} onOpenChange={(next) => !submitting && setOpen(next)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Reassign End User Account</DialogTitle>
            <DialogDescription>
              Move this Opportunity and all child Funnels to the correct End User Account while keeping existing quotation numbers and sent PDFs intact.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <>
              <p className="py-4 text-sm text-muted-foreground">Checking downstream records…</p>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : loadError ? (
            <>
              <p role="alert" className="py-2 text-sm text-destructive">
                {loadError}
              </p>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : impact ? (
            <>
              <form id={formId} onSubmit={handleSubmit} className={DIALOG_FORM_BODY_CLASS}>
              <div className="rounded-md border bg-muted/30 p-3 text-sm grid gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted-foreground">Current Account</span>
                  <span className="flex items-center gap-1.5 font-medium">
                    {impact.currentAccountName}
                    {impact.currentAccountIsReseller ? <Badge variant="outline">Reseller</Badge> : null}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>Will move together</span>
                  <span>
                    {impact.funnelCount} funnel(s) · {impact.quotationCount} live quotation(s)
                  </span>
                </div>
                {impact.projectCodes.length > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>Assigned Project Code(s)</span>
                    <span className="font-mono text-foreground">{impact.projectCodes.join(", ")}</span>
                  </div>
                ) : null}
              </div>

              {impact.blockers.length > 0 ? (
                <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive grid gap-1">
                  <p className="font-medium">Resolve before reassigning:</p>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {impact.blockers.map((b, idx) => (
                      <li key={`${b.code}-${idx}`}>{b.message}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <>
                  <div className="grid gap-2">
                    <Label required>New End User Account</Label>
                    <Combobox
                      value={targetAccountId}
                      onChange={setTargetAccountId}
                      options={eligibleOptions}
                      placeholder="Select End User Account…"
                      searchPlaceholder="Search accounts…"
                      emptyMessage="No eligible accounts found."
                    />
                    {selectedTarget?.accountType === "reseller" ? (
                      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                        <span>Marked as Reseller + Client/Prospect — confirm this is the true End User.</span>
                      </p>
                    ) : null}
                  </div>

                  {impact.currentAccountInactive ? (
                    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" aria-hidden />
                      <span>
                        <strong className="font-medium text-foreground">{impact.currentAccountName}</strong> is archived/deleted, so existing quotation Bill To links cannot reference it and will remain unchanged.
                      </span>
                    </p>
                  ) : impact.quotesMissingBillToCount > 0 ? (
                    <label className="flex items-start gap-2.5 text-sm leading-snug cursor-pointer">
                      <Checkbox
                        checked={preserveBillTo}
                        onCheckedChange={(v) => setPreserveBillTo(Boolean(v))}
                        className="mt-0.5"
                      />
                      <span>
                        Keep <strong>{impact.currentAccountName}</strong> as Quotation <strong>Bill To</strong> on {impact.quotesMissingBillToCount} legacy quotation(s) without an explicit Bill To
                      </span>
                    </label>
                  ) : impact.currentAccountIsReseller && impact.quotationCount > 0 ? (
                    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" aria-hidden />
                      <span>
                        All {impact.quotationCount} existing live quotation(s) already keep <strong className="font-medium text-foreground">{impact.currentAccountName}</strong> (or an explicit Bill To) and retain their quotation numbers and sent PDFs unchanged.
                      </span>
                    </p>
                  ) : null}

                  {impact.requiresProjectCodeAck ? (
                    <label className="flex items-start gap-2.5 border-t pt-3 text-xs leading-snug text-foreground cursor-pointer">
                      <Checkbox
                        checked={ackProjectCode}
                        onCheckedChange={(v) => setAckProjectCode(Boolean(v))}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="mr-1.5 inline-block size-1.5 rounded-full bg-warning align-middle" aria-hidden />
                        Existing Project Code ({impact.projectCodes.join(", ")}) embeds the previous account code and will be preserved unless explicitly renamed separately.
                      </span>
                    </label>
                  ) : null}

                  <div className="grid gap-2">
                    <Label htmlFor="reassign-reason" required>Reason</Label>
                    <Textarea
                      id="reassign-reason"
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. Manual quotations created under Reseller instead of End User"
                      required
                    />
                  </div>
                </>
              )}
              </form>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
                  Cancel
                </Button>
                {impact.blockers.length === 0 ? (
                  <Button type="submit" form={formId} disabled={!canSubmit}>
                    {submitting ? "Reassigning…" : "Confirm reassignment"}
                  </Button>
                ) : null}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
