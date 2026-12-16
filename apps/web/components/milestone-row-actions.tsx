"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { ChevronDown, ChevronUp } from "lucide-react"
import { RecordVoidButton } from "./record-void-button"
import { MilestoneSplitDialog } from "./milestone-split-dialog"
import { DropdownMenuItem } from "./ui/dropdown-menu"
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
  updateFunnelMilestone,
} from "@/app/(app)/payment-milestones/actions"

/** Move, invoice and split menu for one saved Funnel milestone. The server actions re-check every rule. */
export function MilestoneRowActions({
  funnelId,
  milestone,
  order,
  currency,
}: {
  funnelId: string
  milestone: { id: string; title: string; amount: string; status?: string }
  /** Every milestone id on the Funnel, in display order. */
  order: string[]
  currency: string
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const index = order.indexOf(milestone.id)
  const invoiced = milestone.status === "invoiced"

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

  function move(step: -1 | 1) {
    const next = [...order]
    ;[next[index], next[index + step]] = [next[index + step], next[index]]
    run(() => reorderFunnelMilestones(funnelId, next), "Milestones reordered")
  }

  return (
    <>
      <RecordVoidButton
        target={{ type: "payment_milestone", id: milestone.id }}
        allowVoid={false}
        allowRelated={false}
        actionLabel={`More actions for ${milestone.title}`}
        menuItems={
          <>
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
          </>
        }
      />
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
              <AlertDialogCancel className="min-h-11" disabled={pending}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                className="min-h-11"
                disabled={pending}
                onClick={event => {
                  event.preventDefault()
                  run(
                    () => updateFunnelMilestone(milestone.id, { status: "invoiced" }),
                    "Milestone marked as invoiced",
                    () => setConfirming(false)
                  )
                }}
              >
                Mark invoiced
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  )
}
