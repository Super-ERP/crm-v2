"use client"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import * as React from "react"
import {useRouter} from "next/navigation"
import {formatDate} from "@/lib/format"
import {ChevronRight,Loader2} from "lucide-react"
import {toast} from "sonner"
import {showActionError} from "@/lib/show-action-error"
import {Button} from "@/components/ui/button"
import {Textarea} from "@/components/ui/textarea"
import {Label} from "@/components/ui/label"
import {AlertDialog,AlertDialogAction,AlertDialogCancel,AlertDialogContent,AlertDialogDescription,AlertDialogFooter,AlertDialogHeader,AlertDialogTitle,AlertDialogTrigger} from "@/components/ui/alert-dialog"
import {AttachmentList} from "@/components/attachments/attachment-upload"
import {listEntityAttachments,type AttachmentRow} from "@/app/(app)/_shared/attachment-actions"
import {type ApprovalRow} from "./actions"
import {decideStageApproval} from "@/lib/api-v2/client"
import {ApprovalReviewFrame,ApprovalRequestMetadata,ApprovalSection,ApprovalOutcome} from "./approval-review-parts"
function Attachments({ requestId }: { requestId: string }) {
  const [open, setOpen] = React.useState(false)
  const [items, setItems] = React.useState<AttachmentRow[] | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState(false)

  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && items === null && !loading) {
      setError(false)
      setLoading(true)
      try {
        const data = await listEntityAttachments("stage_approval_request", requestId)
        setItems(data)
      } catch {
        setError(true)
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={`attachments-${requestId}`}
        disabled={loading}
        className="inline-flex min-h-10 items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronRight
          className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`}
        />
        Attachments
      </button>
      {open ? (
        <div id={`attachments-${requestId}`} className="mt-2 pl-1">
          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Loading…
            </span>
          ) : error ? (
            <span className="text-xs text-destructive">Attachments could not be loaded. Close and reopen to retry.</span>
          ) : (
            <AttachmentList items={items ?? []} />
          )}
        </div>
      ) : null}
    </div>
  )
}

function StagePath({ row }: { row: ApprovalRow }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
      <span className="text-muted-foreground">{row.fromStageName ?? "—"}</span>
      <ChevronRight className="size-3.5 text-muted-foreground" />
      <span className="font-medium">{row.targetStageName}</span>
    </span>
  )
}

function DecisionDialog({
  row,
  decision,
}: {
  row: ApprovalRow
  decision: "approved" | "rejected"
}) {
  const [open, setOpen] = React.useState(false)
  const [note, setNote] = React.useState("")
  const [pending, startTransition] = React.useTransition()
  const approve = decision === "approved"
  const router=useRouter()

  function submit() {
    startTransition(async () => {
      try {
        const data = await decideStageApproval<{ status?: string; message?: string }>(row.id, {
          decision: approve ? "approve" : "reject",
          ...(note.trim() ? { note: note.trim() } : {}),
        })
        const message = data.message || (approve ? "Stage change approved" : "Stage change rejected")
        if (data.status === "obsolete") {
          toast.info(message)
        } else {
          toast.success(message)
        }
        setOpen(false)
        router.refresh()
      } catch (err) {
        showActionError({
          ok: false,
          error: err instanceof Error ? err.message : "Could not save decision.",
        })
      }
    })
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button className="min-h-10 max-sm:min-h-11" variant={approve ? "default" : "outline"}>
            {approve ? "Approve stage change" : "Reject"}
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {approve ? "Approve stage change" : "Reject stage change"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {row.opportunityName} — moving to {row.targetStageName}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-2">
          <Label htmlFor={`note-${row.id}-${decision}`}>Note (optional)</Label>
          <Textarea
            id={`note-${row.id}-${decision}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Add a decision note…"
            rows={3}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Back</AlertDialogCancel>
          <AlertDialogAction
            variant={approve ? "default" : "destructive"}
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            {approve ? "Approve stage change" : "Reject"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function CancelDialog({ row }: { row: ApprovalRow }) {
  const router=useRouter()
  const [open, setOpen] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  function submit() {
    startTransition(async () => {
      try {
        const data = await decideStageApproval<{ status?: string; message?: string }>(row.id, {
          decision: "cancel",
        })
        toast.success(data.message || "Request cancelled")
        setOpen(false)
        router.refresh()
      } catch (err) {
        showActionError({
          ok: false,
          error: err instanceof Error ? err.message : "Could not cancel request.",
        })
      }
    })
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button className="min-h-10 max-sm:min-h-11" variant="outline">
            Cancel request
          </Button>
        }
      />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this request?</AlertDialogTitle>
          <AlertDialogDescription>
            {row.opportunityName} will stay in its current stage. This cannot be
            undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep request</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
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


/** A Won request: the quotation it marks Won, the date accepted and the proof file. */
function WonDetails({ won, links }: { won: NonNullable<ApprovalRow["won"]>; links?: LinkAccess }) {
  return (
    <ApprovalSection title="Won">
      <p className="text-sm">
        Won:{" "}
        <RecordReference href={`/quotations/${won.quotationId}`} label={won.quoteNumber ?? "Quotation"} available={canOpenRecord(links, "quotation", won.quotationId)} />
        , accepted {formatDate(won.acceptedOn)}
      </p>
      {won.attachmentId ? (
        <a href={`/api/files/${won.attachmentId}`} download className="inline-flex min-h-10 items-center text-sm font-medium underline-offset-4 hover:underline">
          Proof of Purchase
        </a>
      ) : (
        <p className="text-sm text-muted-foreground">No Proof of Purchase attached.</p>
      )}
    </ApprovalSection>
  )
}

export function StageApprovalReview({row,incoming,links}:{row:ApprovalRow;incoming:boolean;links?:LinkAccess}) {
 return <ApprovalReviewFrame kind="stage" title={row.opportunityName} subtitle={<StagePath row={row}/>} status={row.status} recordHref={canOpenRecord(links,'funnel',row.funnelId)?`/funnel/${row.funnelId}`:undefined} recordLabel="View funnel" actions={row.status==='pending'?(incoming?<>{row.canCancel?<CancelDialog row={row}/>:null}{row.canApprove!==false?<><DecisionDialog row={row} decision="rejected"/><DecisionDialog row={row} decision="approved"/></>:null}</>:<CancelDialog row={row}/>):null}>
  {row.status==='pending'?<ApprovalSection title="What approval does"><p className="text-sm text-muted-foreground">Moves this Funnel to {row.targetStageName}. Rejection keeps it at its current stage.</p></ApprovalSection>:null}
  {row.won?<WonDetails won={row.won} links={links}/>:null}
  <ApprovalSection title="Reason for request"><p className="whitespace-pre-wrap text-sm">{row.reason||'No reason provided.'}</p></ApprovalSection>
  <ApprovalRequestMetadata row={row} incoming={incoming}/>
  <Attachments requestId={row.id}/>
  <ApprovalOutcome label="Decision note" text={row.decisionNote} tone={row.status==='rejected'?'danger':'neutral'}/>
 </ApprovalReviewFrame>
}
