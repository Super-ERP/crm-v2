"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { showActionError } from "@/lib/show-action-error"
import { approveSalesOrder, rejectSalesOrder, withdrawSalesOrder } from "@/app/(app)/sales-orders/actions"
import { ApprovalOutcome, ApprovalRequestMetadata, ApprovalReviewFrame, ApprovalSection } from "./approval-review-parts"
import type { SalesOrderApprovalRow } from "./sales-order-actions"

export function SalesOrderReview({ row, incoming }: { row: SalesOrderApprovalRow; incoming: boolean }) {
  const router = useRouter()
  const noteId = React.useId()
  const [reason, setReason] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const pending = row.status === "submitted"

  async function run(action: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, okMessage: string) {
    if (busy) return
    setBusy(true)
    try {
      const res = await action()
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(okMessage)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  const actions = pending
    ? incoming
      ? (
          <>
            {row.canCancel ? (
              <Button variant="outline" disabled={busy} onClick={() => void run(() => withdrawSalesOrder(row.id), "Sales order withdrawn")}>
                Withdraw
              </Button>
            ) : null}
            {row.canApprove ? (
              <>
                <Button variant="outline" disabled={busy || !reason.trim()} onClick={() => void run(() => rejectSalesOrder(row.id, reason), "Sales order rejected")}>
                  Reject
                </Button>
                <Button disabled={busy} onClick={() => void run(() => approveSalesOrder(row.id), "Sales order approved")}>
                  {busy ? "Saving…" : "Approve SO"}
                </Button>
              </>
            ) : null}
          </>
        )
      : row.canCancel
        ? (
            <Button variant="outline" disabled={busy} onClick={() => void run(() => withdrawSalesOrder(row.id), "Sales order withdrawn")}>
              Withdraw
            </Button>
          )
        : undefined
    : undefined

  return (
    <ApprovalReviewFrame
      kind="sales_order"
      title={row.soNumber ?? row.projectName}
      subtitle={`${row.projectCode} · ${row.projectName}`}
      status={pending ? "pending" : row.status}
      statusLabel={pending ? "Awaiting approval" : undefined}
      recordHref={`/sales-orders/${row.id}`}
      recordLabel="Open sales order"
      actions={actions}
    >
      {pending ? (
        <ApprovalSection title="What approval does">
          <p className="text-sm text-muted-foreground">
            Assigns an official Sales Order number and marks this submission as approved for delivery and billing.
          </p>
        </ApprovalSection>
      ) : null}
      {row.notes ? (
        <ApprovalSection title="Submission notes">
          <p className="whitespace-pre-wrap text-sm">{row.notes}</p>
        </ApprovalSection>
      ) : null}
      <ApprovalRequestMetadata
        row={{
          requesterName: row.requesterName,
          approverName: row.approverName,
          requestedAt: row.requestedAt,
          decidedAt: row.decidedAt,
        }}
        incoming={incoming}
      />
      {incoming && pending && row.canApprove ? (
        <div className="grid gap-2">
          <Label htmlFor={noteId}>Rejection reason (required to reject)</Label>
          <Textarea id={noteId} value={reason} maxLength={500} disabled={busy} onChange={(e) => setReason(e.target.value)} />
        </div>
      ) : null}
      <ApprovalOutcome label="Rejection reason" text={row.rejectReason} tone="danger" />
    </ApprovalReviewFrame>
  )
}
