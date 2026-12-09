"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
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
import { decideApprovalAction } from "@/app/(app)/approvals/actions"

export function CancelPendingStageButton({
  requestId,
  targetStageName,
}: {
  requestId: string
  targetStageName: string
}) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  function submit() {
    startTransition(async () => {
      const res = await decideApprovalAction({ requestId, decision: "cancelled" })
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(res.data.message)
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="sm" variant="outline">Cancel request</Button>} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel pending stage request?</AlertDialogTitle>
          <AlertDialogDescription>
            This cancels the pending request to move to {targetStageName} so the Funnel can advance again. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11" disabled={pending}>Keep request</AlertDialogCancel>
          <AlertDialogAction
            className="min-h-11"
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            Cancel request
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
