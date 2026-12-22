"use client"
import { RecordHeaderActions } from "@/components/record-header-actions"

import * as React from "react"
import { RecordReference } from "@/components/record-reference"
import { useRecordTab } from "@/hooks/use-record-tab"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { BellRingIcon, PlusIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { showActionError } from "@/lib/show-action-error"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DetailAside, DetailCardHeader, DetailTabs, FieldRow } from "@/components/detail-page"
import { StatusBadge } from "@/components/status-badge"
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { DocumentsSection } from "@/components/documents-section"
import { formatDate, formatMoney } from "@/lib/format"
import { reminderStageDue, daysOverdue } from "@/lib/reminders"
import { FINANCE_KINDS, type FinanceDocKind } from "@/lib/finance-kinds"
import {
  deleteDraftFinanceDoc,
  logReminder,
  setFinanceDocStatus,
  type FinanceDocDetail,
  type FinanceDocStatus,
} from "../actions"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { CreateDocDialog } from "../finance-docs-table"

const EMPTY_SOURCES = { salesOrders: [], docs: [], milestones: [] }

export function DocDetailBody({
  detail,
  activity,
  documents,
  canManage,
}: {
  detail: FinanceDocDetail
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  canManage: boolean
}) {
  const router = useRouter()
  const { doc } = detail
  const meta = FINANCE_KINDS[doc.kind as FinanceDocKind]
  const revalidate = `/billing/${doc.id}`
  const needsProof =
    (doc.kind === "receipt" || doc.kind === "payment") && doc.status === "draft"
  const overdue = doc.status === "issued" ? daysOverdue(doc.dueDate, new Date()) : 0
  const stageDue = reminderStageDue(doc.dueDate, detail.reminderSchedule, new Date())
  const reminderPending = doc.status === "issued" && stageDue > doc.reminderStage

  const [busy, setBusy] = React.useState(false)
  const [confirmSettle, setConfirmSettle] = React.useState(false)
  const [confirmDeleteDraft, setConfirmDeleteDraft] = React.useState(false)

  async function move(next: FinanceDocStatus) {
    setBusy(true)
    try {
      const res = await setFinanceDocStatus(doc.id, next)
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(`${doc.number} ${next}`)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  async function remind() {
    const res = await logReminder(doc.id)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Reminder logged")
    router.refresh()
  }

  const childKinds = (Object.keys(FINANCE_KINDS) as FinanceDocKind[]).filter(
    (k) => FINANCE_KINDS[k].parents.includes(doc.kind as FinanceDocKind)
  )
  const [childKind, setChildKind] = React.useState<FinanceDocKind | null>(null)
  const [tab, setTab] = useRecordTab<string>("documents", ["documents", "activity"])

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left: facts + actions */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="document" eyebrow={meta.label} title={doc.number}
            actions={<div className="flex min-w-0 flex-wrap items-center gap-2"><StatusBadge status={doc.status} /><RecordHeaderActions canEdit={false} voidTarget={canManage && doc.status !== "cancelled" ? { type: "finance_doc", id: doc.id } : undefined} /></div>} />
          <CardContent className="grid gap-2.5">
            <FieldRow inline label="Type">
              <Badge variant="outline">{meta.label}</Badge>
            </FieldRow>
            <FieldRow inline label="Document total (as recorded)">
              <span className="font-semibold tabular-nums">
                {formatMoney(doc.amount, doc.currency)}
              </span>
            </FieldRow>
            <p className="text-xs text-muted-foreground">Currency: {doc.currency}. Tax basis is not separately recorded.</p>
            <FieldRow inline label={meta.direction === "sale" ? "Customer" : "Supplier"}>
              {doc.partyName ?? "—"}
            </FieldRow>
            <FieldRow inline label="Date">{doc.docDate ? formatDate(doc.docDate) : "—"}</FieldRow>
            <FieldRow inline label="Due">
              {doc.dueDate ? (
                <span className="inline-flex items-center gap-2">
                  {formatDate(doc.dueDate)}
                  {overdue > 0 ? (
                    <Badge variant="destructive">{overdue}d overdue</Badge>
                  ) : null}
                </span>
              ) : (
                "—"
              )}
            </FieldRow>
            {doc.status === "issued" || doc.reminderStage > 0 ? (
              <FieldRow inline label="Reminders">
                <span className="inline-flex items-center gap-2">
                  {doc.reminderStage > 0
                    ? `${doc.reminderStage} logged${doc.lastReminderAt ? ` · last ${formatDate(doc.lastReminderAt)}` : ""}`
                    : "None yet"}
                  {reminderPending ? (
                    <Badge variant="secondary">
                      Reminder {doc.reminderStage + 1} due
                    </Badge>
                  ) : null}
                </span>
              </FieldRow>
            ) : null}

            <Separator />

            <FieldRow inline label="Project">
              {doc.projectId ? (
                <RecordReference href={`/projects/${doc.projectId}`} label={detail.projectName ?? doc.projectCode ?? "Project"} available={detail.references?.project === true} />
              ) : (
                "—"
              )}
            </FieldRow>
            <FieldRow inline label="Sales order">{doc.salesOrderId ? <RecordReference href={`/sales-orders/${doc.salesOrderId}`} label={doc.soNumber ?? "Sales order"} available={detail.references?.salesOrder === true} /> : "—"}</FieldRow>
            {detail.quoteNumber ? (
              <FieldRow inline label="Quotation">{detail.quotationId ? <RecordReference href={`/quotations/${detail.quotationId}`} label={detail.quoteNumber} available={detail.references?.quotation === true} /> : detail.quoteNumber}</FieldRow>
            ) : null}
            {detail.milestoneTitle ? (
              <FieldRow inline label="Milestone">{doc.milestoneId ? <RecordReference href={`/payment-milestones/${doc.milestoneId}`} label={detail.milestoneTitle} available={detail.references?.milestone === true} /> : detail.milestoneTitle}</FieldRow>
            ) : null}
            {doc.intercompanyDealId ? (
              <FieldRow inline label="Intercompany">
                <span className="inline-flex items-center gap-1.5">
                  <Badge variant="outline">Auto-mirrored</Badge>
                  {detail.counterpartNumber ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      ↔ {detail.counterpartNumber}
                    </span>
                  ) : null}
                </span>
              </FieldRow>
            ) : null}
            {doc.notes ? (
              <>
                <Separator />
                <p className="text-sm whitespace-pre-wrap text-muted-foreground">
                  {doc.notes}
                </p>
              </>
            ) : null}
          </CardContent>
        </Card>

        {canManage && (doc.status === "draft" || doc.status === "issued") ? (
          <Card>
            <CardHeader>
              <CardTitle>Workflow actions</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {doc.status === "draft" ? (
                <>
                  <Button
                    onClick={() => move("issued")}
                    disabled={busy || (needsProof && doc.attachCount === 0)}
                    title={
                      needsProof && doc.attachCount === 0
                        ? "Attach the payment proof first (Documents tab)"
                        : undefined
                    }
                  >
                    Issue
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => setConfirmDeleteDraft(true)}
                  >
                    Delete draft
                  </Button>

                </>
              ) : null}
              {doc.status === "issued" ? (
                <>
                  <Button variant="outline" disabled={busy} onClick={remind}>
                    <BellRingIcon className="size-4" />
                    Log reminder {doc.reminderStage + 1}
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => setConfirmSettle(true)}>
                    Mark settled
                  </Button>

                </>
              ) : null}
              <AlertDialog open={confirmSettle} onOpenChange={setConfirmSettle}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Mark {doc.number} as settled?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Manual settlement cannot be flipped back to issued without a Finance reversal Void request. Record a Receipt/Payment instead if you want automatic settlement linked to proof.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction disabled={busy} onClick={() => { setConfirmSettle(false); void move("settled") }}>
                      Mark settled
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <AlertDialog open={confirmDeleteDraft} onOpenChange={setConfirmDeleteDraft}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete draft {doc.number}?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Cancels this unposted draft immediately without requiring a two-person Void approval.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={async (e) => {
                        e.preventDefault()
                        setBusy(true)
                        try {
                          const res = await deleteDraftFinanceDoc(doc.id)
                          if (!res.ok) return showActionError(res)
                          setConfirmDeleteDraft(false)
                          toast.success(`Draft ${doc.number} cancelled`)
                          router.refresh()
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      Delete draft
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {needsProof && doc.attachCount === 0 ? (
                <p className="w-full text-xs text-warning">
                  Attach the payment proof (Documents tab) to enable Issue.
                </p>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {/* Chain */}
        <Card>
          <CardHeader>
            <CardTitle>Document chain</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm">
            {detail.parent ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  From {FINANCE_KINDS[detail.parent.kind].label.toLowerCase()}
                </span>
                <Link href={`/billing/${detail.parent.id}`} className="font-mono link">
                  {detail.parent.number}
                </Link>
              </div>
            ) : doc.soNumber ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">From sales order</span>
                <span className="font-mono">{doc.soNumber}</span>
              </div>
            ) : (
              <p className="text-muted-foreground">Chain root.</p>
            )}
            {detail.children.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {FINANCE_KINDS[c.kind].label}
                </span>
                <span className="inline-flex items-center gap-2">
                  <Link href={`/billing/${c.id}`} className="font-mono link">
                    {c.number}
                  </Link>
                  <StatusBadge status={c.status} />
                </span>
              </div>
            ))}
            {canManage && doc.status === "issued" && childKinds.length > 0 ? (
              <div className="mt-1 flex flex-wrap gap-2">
                {childKinds.map((k) => (
                  <Button
                    key={k}
                    size="sm"
                    variant="outline"
                    onClick={() => setChildKind(k)}
                  >
                    <PlusIcon className="size-4" />
                    {FINANCE_KINDS[k].label}
                  </Button>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {childKind ? (
          <CreateDocDialog
            key={childKind}
            direction={FINANCE_KINDS[childKind].direction}
            sources={EMPTY_SOURCES}
            preset={{ kind: childKind, parent: doc }}
            onOpenChange={(o) => !o && setChildKind(null)}
          />
        ) : null}
      </DetailAside>

      {/* Right: documents + activity */}
      <DetailTabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="documents">
            Documents{doc.attachCount ? ` (${doc.attachCount})` : ""}
          </TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="documents" className="mt-4">
          <DocumentsSection
            uploadType="finance_doc"
            uploadId={doc.id}
            documents={documents}
            revalidate={revalidate}
          />
        </TabsContent>
        <TabsContent value="activity" className="mt-4">
          <ActivityTimeline
            entityType="finance_doc"
            entityId={doc.id}
            items={activity}
            revalidate={revalidate}
          />
        </TabsContent>
      </DetailTabs>
    </div>
  )
}
