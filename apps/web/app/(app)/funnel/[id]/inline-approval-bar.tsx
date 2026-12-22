"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, ClockIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RecordApprovalBanner } from "@/components/record-approval-banner"
import { showActionError } from "@/lib/show-action-error"
import { decideStageApproval } from "@/lib/api-v2/client"
import { CancelPendingStageButton } from "../cancel-pending-stage-button"

export function InlineApprovalBar({
  requestId,
  fromStageName,
  targetStageName,
  requesterName,
  reason,
  summaryItems,
  approvalsHref,
  canDecide,
  canCancel,
}: {
  requestId: string
  fromStageName: string
  targetStageName: string
  requesterName: string | null
  reason: string
  summaryItems: string[]
  approvalsHref: string
  canDecide: boolean
  canCancel: boolean
}) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [rejecting, setRejecting] = React.useState(false)
  const [rejectNote, setRejectNote] = React.useState("")

  async function decide(decision: "approved" | "rejected") {
    if (decision === "rejected" && !rejectNote.trim()) {
      toast.error("Please enter a reason for rejection.")
      return
    }
    setBusy(true)
    try {
      const data = await decideStageApproval<{ status?: string; message?: string }>(requestId, {
        decision: decision === "approved" ? "approve" : "reject",
        ...(decision === "rejected" ? { note: rejectNote.trim() } : {}),
      })
      toast.success(
        data.message || (decision === "approved" ? "Approved" : "Request rejected")
      )
      setRejecting(false)
      setRejectNote("")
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

  return (
    <RecordApprovalBanner
      tone="warning"
      icon={<ClockIcon className="size-3.5 text-warning" aria-hidden />}
      title={
        <>
          <span className="font-medium">Pending approval:</span>{" "}
          <span className="text-muted-foreground">{fromStageName}</span>{" "}
          <span className="text-muted-foreground">→</span>{" "}
          <span className="font-semibold">{targetStageName}</span>
          {requesterName ? (
            <span className="text-muted-foreground"> · Requested by {requesterName}</span>
          ) : null}
        </>
      }
      description={
        reason ? (
          <>
            Reason: <span className="text-foreground/90">{reason}</span>
          </>
        ) : undefined
      }
      meta={summaryItems.length > 0 ? summaryItems.join(" · ") : undefined}
      href={approvalsHref}
      actions={
        canDecide || canCancel ? (
          <>
            {canDecide && !rejecting ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => decide("approved")}
                  disabled={busy}
                >
                  <CheckIcon className="size-3.5" />
                  {busy ? "Approving…" : "Approve"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setRejecting(true)}
                  disabled={busy}
                >
                  <XIcon className="size-3.5" />
                  Reject
                </Button>
              </>
            ) : null}
            {canCancel ? (
              <CancelPendingStageButton
                requestId={requestId}
                targetStageName={targetStageName}
              />
            ) : null}
          </>
        ) : undefined
      }
      footer={
        canDecide && rejecting ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
            <Input
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Reason for rejecting this stage request…"
              aria-label="Rejection reason"
              className="h-8 min-w-[16rem] flex-1 text-xs"
              disabled={busy}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  void decide("rejected")
                } else if (e.key === "Escape") {
                  setRejecting(false)
                  setRejectNote("")
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => decide("rejected")}
              disabled={busy || !rejectNote.trim()}
            >
              {busy ? "Rejecting…" : "Confirm reject"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setRejecting(false)
                setRejectNote("")
              }}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        ) : undefined
      }
    />
  )
}
