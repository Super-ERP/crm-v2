"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { showActionError } from "@/lib/show-action-error"
import { ApprovalOutcome, ApprovalRequestMetadata, ApprovalReviewFrame, ApprovalSection } from "./approval-review-parts"
import { type ReversalApprovalRow } from "./reversal-actions"
import { decideReversal } from "@/lib/api-v2/client"

export function ReversalReview({ row, incoming }: { row: ReversalApprovalRow; incoming: boolean }) {
  const router = useRouter()
  const noteId = React.useId()
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [cancelOpen, setCancelOpen] = React.useState(false)
  const kindLabel = row.kind === "undo_won" ? "Undo Won" : "Undo invoiced"

  async function decide(decision: "approved" | "rejected" | "cancelled") {
    if (busy) return
    setBusy(true)
    try {
      await decideReversal(row.id, {
        decision:
          decision === "approved"
            ? "approve"
            : decision === "rejected"
              ? "reject"
              : "cancel",
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      toast.success(
        decision === "approved"
          ? `${kindLabel} completed`
          : decision === "rejected"
            ? "Reversal request rejected"
            : "Reversal request cancelled"
      )
      setCancelOpen(false)
      router.refresh()
    } catch (err) {
      showActionError({
        ok: false,
        error: err instanceof Error ? err.message : "Could not save decision.",
      })
    } finally {
      setBusy(false)
    }
  }

  const cancelButton =
    row.status === "pending" && row.canCancel ? (
      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogTrigger render={<Button variant="outline" disabled={busy}>Cancel request</Button>} />
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this reversal request?</AlertDialogTitle>
            <AlertDialogDescription>{row.entityLabel} will remain unchanged.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep request</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault()
                void decide("cancelled")
              }}
            >
              {busy ? "Saving…" : "Cancel request"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ) : null

  const actions =
    row.status === "pending"
      ? incoming
        ? (
            <>
              {cancelButton}
              {row.canApprove ? (
                <>
                  <Button variant="outline" disabled={busy || !note.trim()} onClick={() => void decide("rejected")}>
                    Reject
                  </Button>
                  <Button variant="destructive" disabled={busy} onClick={() => void decide("approved")}>
                    {busy ? "Saving…" : `Approve ${kindLabel}`}
                  </Button>
                </>
              ) : null}
            </>
          )
        : cancelButton
      : undefined

  return (
    <ApprovalReviewFrame
      kind="reversal"
      title={row.entityLabel}
      subtitle={row.funnelName ? `${kindLabel} · ${row.funnelName}` : kindLabel}
      status={row.status}
      recordHref={row.entityHref}
      recordLabel={row.kind === "undo_won" ? "Open quotation" : "Open milestone"}
      actions={actions}
    >
      {row.status === "pending" ? (
        <ApprovalSection title="What approval does">
          <p className="text-sm text-muted-foreground">
            {row.kind === "undo_won"
              ? "Returns the quotation to its previous status, unlinks uninvoiced milestones (preserving them on the Funnel), and reopens the Funnel at 4a if no other Won quotation remains."
              : "Marks this payment milestone as pending invoicing again and clears legacy invoice snapshot fields so it can be edited, split, or rescheduled."}
          </p>
        </ApprovalSection>
      ) : null}
      <ApprovalSection title="Reason">
        <p className="whitespace-pre-wrap text-sm">{row.reason}</p>
      </ApprovalSection>
      <ApprovalRequestMetadata
        row={{
          requesterName: row.requesterName,
          approverName: row.deciderName,
          requestedAt: row.requestedAt,
          decidedAt: row.decidedAt,
        }}
        incoming={incoming}
      />
      {incoming && row.status === "pending" && row.canApprove ? (
        <div className="grid gap-2">
          <Label htmlFor={noteId}>Decision note (required to reject)</Label>
          <Textarea id={noteId} value={note} maxLength={1000} disabled={busy} onChange={(e) => setNote(e.target.value)} />
        </div>
      ) : null}
      <ApprovalOutcome
        label={row.status === "cancelled" ? "Cancellation note" : "Decision note"}
        text={row.decisionNote}
        tone={row.status === "rejected" ? "danger" : "neutral"}
      />
    </ApprovalReviewFrame>
  )
}
