"use client"
import { RecordHeaderActions } from "@/components/record-header-actions"

import * as React from "react"
import { RecordReference } from "@/components/record-reference"
import { useRecordTab } from "@/hooks/use-record-tab"
import Link from "next/link"
import type { ColumnDef } from "@tanstack/react-table"
import { CheckIcon, XIcon } from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  rightHeader,
  moneyCell,
  linkCell,
} from "@/components/data-table"
import {
  DetailAside,
  DetailCardHeader,
  DetailTabs,
  CountTab,
  FieldRow,
  RelatedCard,
} from "@/components/detail-page"
import { DocumentViewerButton } from "@/components/document-viewer"
import { StatusBadge } from "@/components/status-badge"
import { formatDate, formatMoney } from "@/lib/format"
import { FINANCE_KINDS, type FinanceDocKind } from "@/lib/finance-kinds"
import type { MilestoneItem } from "@/app/(app)/projects/actions"
import type {
  FinanceDocRow,
  ProjectBillingSummary,
} from "@/app/(app)/billing/actions"
import { SalesOrderStatusBadge } from "../status-badge"
import { ResubmitDialog } from "../resubmit-dialog"
import {
  ApproveSalesOrderDialog,
  DeclineSalesOrderDialog,
} from "../so-review-dialogs"
import { withdrawSalesOrder, type SalesOrderRow } from "../actions"
import { toast } from "sonner"
import { showActionError } from "@/lib/show-action-error"

export function SalesOrderDetailBody({
  order,
  milestones,
  billing,
  canApprove,
  canSubmit,
}: {
  order: SalesOrderRow
  /** Payment milestones on the parent project (empty when projects is off). */
  milestones: MilestoneItem[]
  /** Finance-module billing rollup for the parent project; null when off. */
  billing: ProjectBillingSummary | null
  canApprove: boolean
  canSubmit: boolean
}) {
  const [approveOpen, setApproveOpen] = React.useState(false)
  const [declineOpen, setDeclineOpen] = React.useState(false)
  const [resubmitOpen, setResubmitOpen] = React.useState(false)
  const [tab, setTab] = useRecordTab<string>("review", ["review", "milestones", "billing"])

  const fields: { label: string; value: React.ReactNode }[] = [
    { label: "Status", value: <SalesOrderStatusBadge status={order.status} /> },
    {
      label: "SO number",
      value:
        order.soNumber ? (
          <span className="font-mono font-medium">{order.soNumber}</span>
        ) : (
          <span className="text-muted-foreground">Not issued yet</span>
        ),
    },
    {
      label: "Project",
      value: (
        <RecordReference href={`/projects/${order.projectId}`} label={`${order.projectName} ${order.projectCode}`} available={order.projectAvailable === true} />
      ),
    },
    {
      label: "Current project value (excl. tax)",
      value:
        order.amount != null
          ? formatMoney(order.amount, order.currency)
          : "—",
    },
    { label: "Source funnel", value: order.funnelId ? <RecordReference href={`/funnel/${order.funnelId}`} label={order.funnelName ?? "Funnel"} available={order.funnelAvailable === true} /> : order.funnelName ?? "—" },
    {
      label: "Quotation",
      value: order.quoteNumber ? (
        order.quotationId ? <RecordReference href={`/quotations/${order.quotationId}`} label={order.quoteNumber} available={order.quotationAvailable === true} /> : <span className="font-mono">{order.quoteNumber}</span>
      ) : (
        "—"
      ),
    },
    {
      label: "Submitted",
      value: `${order.submittedByName ?? "—"} · ${formatDate(order.submittedAt)}`,
    },
    {
      label: "Reviewed",
      value: order.reviewedAt
        ? `${order.reviewedByName ?? "—"} · ${formatDate(order.reviewedAt)}`
        : "—",
    },
  ]

  const showApprove = canApprove && order.status === "submitted"
  const showWithdraw = canSubmit && order.status === "submitted"
  const showResubmit = canSubmit && order.status === "rejected"

  const milestoneColumns = React.useMemo<ColumnDef<MilestoneItem>[]>(
    () => [
      {
        accessorKey: "title",
        header: ({ column }) => <SortableHeader column={column} title="Milestone" />,
        cell: linkCell(
          (r) => `/payment-milestones/${r.id}`,
          (r) => r.title
        ),
      },
      {
        accessorKey: "dueDate",
        header: "Due",
        cell: ({ row }) => formatDate(row.original.dueDate),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "amount",
        header: rightHeader("Amount"),
        cell: moneyCell(
          (r) => r.amount,
          () => order.currency
        ),
      },
    ],
    [order.currency]
  )

  const docColumns = React.useMemo<ColumnDef<FinanceDocRow>[]>(
    () => [
      {
        accessorKey: "number",
        header: ({ column }) => <SortableHeader column={column} title="Document" />,
        cell: ({ row }) => (
          <Link href={`/billing/${row.original.id}`} className="font-mono link">
            {row.original.number}
          </Link>
        ),
      },
      {
        accessorKey: "kind",
        header: "Type",
        cell: ({ row }) => (
          <Badge variant="outline">
            {FINANCE_KINDS[row.original.kind as FinanceDocKind].label}
          </Badge>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "dueDate",
        header: "Due",
        cell: ({ row }) => formatDate(row.original.dueDate),
      },
      {
        accessorKey: "amount",
        header: rightHeader("Amount"),
        cell: moneyCell(
          (r) => r.amount,
          (r) => r.currency
        ),
      },
    ],
    []
  )

  return (
    <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left — sales-order details + related quick links */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="salesOrder" eyebrow="Sales order" title={order.soNumber ?? order.projectCode} actions={<RecordHeaderActions canEdit={false} voidTarget={(canSubmit || canApprove) && order.status !== "void" ? { type: "sales_order", id: order.id } : undefined} />} />
          <CardContent className="grid gap-3 text-sm">
            {fields.map((d) => (
              <FieldRow key={d.label} label={d.label}>
                {d.value}
              </FieldRow>
            ))}
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            { kind: "project", label: "Project", href: `/projects/${order.projectId}` },
            { kind: "milestone", label: "Payment milestones", count: milestones.length, onSelect: () => setTab("milestones") },
            ...(billing
              ? [{ kind: "document" as const, label: "Finance docs", count: billing.docs.length, onSelect: () => setTab("billing") }]
              : []),
          ]}
        />
      </DetailAside>

      {/* Right — tabbed review + related lists */}
      <DetailTabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="review">Document &amp; review</TabsTrigger>
          <CountTab value="milestones" count={milestones.length}>
            Payment milestones
          </CountTab>
          {billing ? (
            <CountTab value="billing" count={billing.docs.length}>
              Finance docs
            </CountTab>
          ) : null}
        </TabsList>

        <TabsContent value="review" className="mt-4">
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <span className="text-xs text-muted-foreground">
                Supporting document
              </span>
              {order.document ? (
                <DocumentViewerButton
                  file={{
                    id: order.document.id,
                    fileName: order.document.fileName,
                    contentType: order.document.contentType,
                  }}
                />
              ) : (
                <span className="text-sm text-muted-foreground">
                  No document attached.
                </span>
              )}
            </div>

            {order.notes ? (
              <div className="grid gap-1.5">
                <span className="text-xs text-muted-foreground">Notes</span>
                <p className="text-sm whitespace-pre-wrap">{order.notes}</p>
              </div>
            ) : null}

            {order.status === "rejected" && order.rejectReason ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                Rejected: {order.rejectReason}
              </div>
            ) : null}

            {showApprove || showWithdraw || showResubmit ? (
              <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                <span className="w-full text-sm font-semibold">Workflow actions</span>
                {showApprove ? (
                  <>
                    <Button type="button" size="sm" onClick={() => setApproveOpen(true)}>
                      <CheckIcon className="size-4" />
                      Approve
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => setDeclineOpen(true)}
                    >
                      <XIcon className="size-4" />
                      Decline
                    </Button>
                  </>
                ) : null}
                {showWithdraw ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const res = await withdrawSalesOrder(order.id)
                      if (!res.ok) return showActionError(res)
                      toast.success("Sales order withdrawn for revision")
                      window.location.reload()
                    }}
                  >
                    Withdraw
                  </Button>
                ) : null}
                {showResubmit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setResubmitOpen(true)}
                  >
                    Resubmit
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="milestones" className="mt-4">
          <DataTable
            columns={milestoneColumns}
            data={milestones}
            tableId="so-milestones"
            fieldCurrencies={{amount:order.currency}}
            searchColumn="title"
            searchPlaceholder="Search milestones…"
            emptyMessage="No payment milestones on this project yet."
            pageSize={5}
          />
        </TabsContent>

        {billing ? (
          <TabsContent value="billing" className="mt-4">
            <DataTable
              columns={docColumns}
              data={billing.docs}
              tableId="so-finance-docs"
              searchColumn="number"
              searchPlaceholder="Search finance docs…"
              emptyMessage="No finance documents on this project yet."
              pageSize={5}
            />
          </TabsContent>
        ) : null}
      </DetailTabs>

      {approveOpen ? (
        <ApproveSalesOrderDialog
          order={order}
          open={approveOpen}
          onOpenChange={setApproveOpen}
        />
      ) : null}
      {declineOpen ? (
        <DeclineSalesOrderDialog
          order={order}
          open={declineOpen}
          onOpenChange={setDeclineOpen}
        />
      ) : null}
      {resubmitOpen ? (
        <ResubmitDialog
          projectId={order.projectId}
          order={order}
          open={resubmitOpen}
          onOpenChange={setResubmitOpen}
        />
      ) : null}
    </div>
  )
}
