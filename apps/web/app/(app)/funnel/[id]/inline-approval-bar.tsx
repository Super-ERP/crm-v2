"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CheckIcon, ClockIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { StatusCallout } from "@/components/status-callout"
import { showActionError } from "@/lib/show-action-error"
import { decideApprovalAction } from "@/app/(app)/approvals/actions"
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
    const res = await decideApprovalAction({
      requestId,
      decision,
      note: decision === "rejected" ? rejectNote.trim() : undefined,
    })
    setBusy(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(res.data.message)
    setRejecting(false)
    setRejectNote("")
    router.refresh()
  }

  return (
    <StatusCallout tone="warning" className="grid gap-2.5 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <ClockIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 space-y-1">
            <p className="text-sm leading-snug">
              <span className="font-medium">Pending approval:</span>{" "}
              <span className="text-muted-foreground">{fromStageName}</span>{" "}
              <span className="text-muted-foreground">→</span>{" "}
              <span className="font-semibold">{targetStageName}</span>
              {requesterName ? (
                <span className="text-muted-foreground"> · Requested by {requesterName}</span>
              ) : null}
            </p>
            {reason ? (
              <p className="text-xs text-muted-foreground">
                Reason: <span className="text-foreground/90">{reason}</span>
              </p>
            ) : null}
            {summaryItems.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {summaryItems.join(" · ")}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
          <Link
            href={approvalsHref}
            className="text-xs font-medium text-muted-foreground underline hover:text-foreground"
          >
            View in Approvals
          </Link>
        </div>
      </div>

      {canDecide && rejecting ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-warning/20 pt-2.5">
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
      ) : null}
    </StatusCallout>
  )
}
