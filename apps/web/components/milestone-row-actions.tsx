"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { ChevronDown, ChevronUp } from "lucide-react"
import { RowActionMenu } from "./row-action-menu"
import { MilestoneSplitDialog } from "./milestone-split-dialog"
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu"
import { Label } from "./ui/label"
import { Textarea } from "./ui/textarea"
import { usePermissions } from "./command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog"
import { showActionError } from "@/lib/show-action-error"
import type { ActionResult } from "@/lib/action-result"
import {
  reorderFunnelMilestones,
  splitPaymentMilestone,
} from "@/app/(app)/payment-milestones/actions"
import {
  requestReversal,
  revertMilestoneInvoiced as revertMilestoneInvoicedV2,
  updateMilestoneStatus,
} from "@/lib/api-v2/client"

/** Move, invoice, split and reversal menu for one saved Funnel milestone. The server actions re-check every rule. */
export function MilestoneRowActions({
  funnelId,
  milestone,
  order,
  currency,
  canReverse,
}: {
  funnelId: string
  milestone: { id: string; title: string; amount: string; status?: string; hasFinanceHistory?: boolean }
  /** Every milestone id on the Funnel, in display order. */
  order: string[]
  currency: string
  canReverse?: boolean
}) {
  const router = useRouter()
  const perms = usePermissions()
  const resolvedCanReverse = canReverse ?? perms.has(PERMISSIONS.FINANCE_REVERSE)
  const [pending, start] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const [reverting, setReverting] = useState(false)
  const [revertReason, setRevertReason] = useState("")
  const index = order.indexOf(milestone.id)
  const invoiced = milestone.status === "invoiced"
  const canOfferRevert = invoiced && !milestone.hasFinanceHistory

  function run(action: () => Promise<ActionResult<unknown>>, success: string, done?: () => void) {
    start(async () => {
      const result = await action()
      if (!result.ok) {
        showActionError(result)
        return
      }
      done?.()
      toast.success(success)
      router.refresh()
    })
  }

  function runV2(action: () => Promise<unknown>, success: string, done?: () => void) {
    start(async () => {
      try {
        await action()
      } catch (err) {
        showActionError({
          ok: false,
          error: err instanceof Error ? err.message : "Request failed.",
        })
        return
      }
      done?.()
      toast.success(success)
      router.refresh()
    })
  }

  function move(step: -1 | 1) {
    const next = [...order]
    ;[next[index], next[index + step]] = [next[index + step], next[index]]
    run(() => reorderFunnelMilestones(funnelId, next), "Milestones reordered")
  }

  function submitRevert() {
    const reason = revertReason.trim()
    if (reason.length < 3) return
    if (resolvedCanReverse) {
      runV2(
        () => revertMilestoneInvoicedV2(milestone.id, reason),
        "Milestone is no longer marked invoiced",
        () => {
          setReverting(false)
          setRevertReason("")
        }
      )
      return
    }
    runV2(
      () =>
        requestReversal({
          kind: "revert_invoiced",
          entityId: milestone.id,
          reason,
        }),
      "Reversal request sent for approval",
      () => {
        setReverting(false)
        setRevertReason("")
      }
    )
  }

  return (
    <>
      <RowActionMenu actionLabel={`More actions for ${milestone.title}`}>
        {!invoiced ? (
          <DropdownMenuItem disabled={pending} onClick={() => setConfirming(true)}>
            Mark invoiced
          </DropdownMenuItem>
        ) : null}
        {!invoiced && Number(milestone.amount) > 0 ? (
          <DropdownMenuItem disabled={pending} onClick={() => setSplitting(true)}>
            Split milestone
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={pending || index <= 0} onClick={() => move(-1)}>
          <ChevronUp />
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={pending || index === order.length - 1} onClick={() => move(1)}>
          <ChevronDown />
          Move down
        </DropdownMenuItem>
        {canOfferRevert ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={pending}
              onClick={() => {
                setRevertReason("")
                setReverting(true)
              }}
            >
              {resolvedCanReverse ? "Undo invoiced" : "Request undo invoiced"}
            </DropdownMenuItem>
          </>
        ) : null}
      </RowActionMenu>
      {splitting ? (
        <MilestoneSplitDialog
          open
          onOpenChange={open => {
            if (!open) setSplitting(false)
          }}
          targetAmount={Number(milestone.amount)}
          currency={currency}
          onSplit={async parts => {
            const result = await splitPaymentMilestone(milestone.id, parts)
            if (result.ok) router.refresh()
            return result
          }}
        />
      ) : null}
      {confirming ? (
        <AlertDialog
          open
          onOpenChange={open => {
            if (!open && !pending) setConfirming(false)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Mark milestone as invoiced?</AlertDialogTitle>
              <AlertDialogDescription>
                This marks &ldquo;{milestone.title}&rdquo; as invoiced and locks its amount and title. Only forecast month/year and product links remain editable unless reverted by Finance/Admin.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={pending}
                onClick={event => {
                  event.preventDefault()
                  runV2(
                    () => updateMilestoneStatus(milestone.id, { status: "invoiced" }),
                    "Milestone marked as invoiced",
                    () => setConfirming(false)
                  )
                }}
              >
                {pending ? "Saving…" : "Mark invoiced"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {reverting ? (
        <AlertDialog
          open
          onOpenChange={open => {
            if (!open && !pending) setReverting(false)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {resolvedCanReverse ? "Undo invoiced on this milestone?" : "Request undo invoiced?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {resolvedCanReverse
                  ? `This unlocks “${milestone.title}” so it can be edited, split, or removed from the payment schedule.`
                  : "Sends a reversal request to an authorised financial reviewer in Approvals. Nothing changes until approved."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="grid gap-2">
              <Label htmlFor={`row-revert-reason-${milestone.id}`} required>
                Reason for reversal
              </Label>
              <Textarea
                id={`row-revert-reason-${milestone.id}`}
                value={revertReason}
                onChange={event => setRevertReason(event.target.value)}
                placeholder={
                  resolvedCanReverse
                    ? "Why is this invoiced marking being reversed?"
                    : "Why should this invoiced milestone be reverted?"
                }
                maxLength={resolvedCanReverse ? 500 : 2000}
                rows={3}
                disabled={pending}
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Back</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending || revertReason.trim().length < 3}
                onClick={event => {
                  event.preventDefault()
                  submitRevert()
                }}
              >
                {pending
                  ? resolvedCanReverse
                    ? "Undoing…"
                    : "Submitting…"
                  : resolvedCanReverse
                    ? "Undo invoiced"
                    : "Submit request"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  )
}
