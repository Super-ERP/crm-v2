"use client"

import { ProjectCodeLink } from "@/components/project-code-link"
import Link from "next/link"
import { RecordReference } from "@/components/record-reference"
import type { ColumnDef } from "@tanstack/react-table"

import { DataTable, SortableHeader, linkCell } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { StatusBadge, statusLabel } from "@/components/status-badge"
import { realisationKindLabel } from "@/lib/quotation-won"
import { Plus } from "lucide-react"
import { formatMoney, formatDate } from "@/lib/format"
import { QUOTATION_STATUSES } from "@/lib/quotation-transitions"
import type { QuotationFilterOptions } from "@/lib/api-readers"
import { listQuotationPage, type QuotationListItem } from "./actions"

export function QuotationsTable({
  initialPage,
  filterOptions,
  canCreate,
}: {
  initialPage: { rows: QuotationListItem[]; total: number }
  filterOptions: QuotationFilterOptions
  canCreate: boolean
}) {
  const columns: ColumnDef<QuotationListItem>[] = [
    {
      accessorKey: "quoteNumber",
      header: ({ column }) => <SortableHeader column={column} title="Number" />,
      cell: linkCell(
        (r) => `/quotations/${r.id}`,
        (r) => r.quoteNumber
      ),
    },
    {
      id: "accountId",
      header: ({ column }) => (
        <SortableHeader column={column} title="Account" />
      ),
      accessorFn: (row) =>
        row.accountId && row.accountName
          ? {
              id: row.accountId,
              label: [row.accountCode, row.accountName].filter(Boolean).join(" — "),
            }
          : null,
      cell: ({ row }) => row.original.accountName
        ? <RecordReference href={`/accounts/${row.original.accountId}`} label={row.original.accountName} available={row.original.accountCanView} />
        : "—",
      sortingFn: (a, b) =>
        (a.original.accountName ?? "").localeCompare(b.original.accountName ?? ""),
    },
    {
      accessorKey: "projectCode",
      header: "Project code",
      enableSorting: false,
      cell: ({ row }) => <ProjectCodeLink code={row.original.projectCode} />,
    },
    {
      accessorKey: "crossDealProjectCode",
      header: "Cross-deal reference",
      enableSorting: false,
      cell: ({ row }) => <ProjectCodeLink code={row.original.crossDealProjectCode !== row.original.projectCode ? row.original.crossDealProjectCode : null} />,
    },
    {
      id: "opportunityId",
      header: ({ column }) => (
        <SortableHeader column={column} title="Opportunity" />
      ),
      accessorFn: (row) =>
        row.opportunityId && row.opportunityName
          ? {
              id: row.opportunityId,
              label: [row.opportunityCode, row.opportunityName]
                .filter(Boolean)
                .join(" — "),
            }
          : null,
      cell: ({ row }) => row.original.opportunityName
        ? <RecordReference href={`/opportunities/${row.original.opportunityId}`} label={row.original.opportunityName} available={row.original.opportunityCanView} />
        : "—",
      sortingFn: (a, b) =>
        (a.original.opportunityName ?? "").localeCompare(b.original.opportunityName ?? ""),
    },
    {
      id: "accountOwnerMemberId",
      header: "Account owner",
      accessorFn: (row) => row.accountOwnerMemberId
        ? { id: row.accountOwnerMemberId, label: row.accountOwnerName ?? "Unknown" }
        : null,
      cell: ({ row }) => row.original.accountOwnerName ?? "—",
    },
    {
      id: "funnelId",
      header: ({ column }) => (
        <SortableHeader column={column} title="Funnel" />
      ),
      accessorFn: (row) => ({ id: row.funnelId, label: row.funnelName ?? "" }),
      cell: ({ row }) => row.original.funnelName
        ? <RecordReference href={`/funnel/${row.original.funnelId}`} label={row.original.funnelName} available={row.original.funnelCanView} />
        : "—",
      sortingFn: (a, b) =>
        (a.original.funnelName ?? "").localeCompare(b.original.funnelName ?? ""),
    },
    // Keep the line and financial columns together after the related records.
    {
      accessorKey: "lineItemCount",
      header: ({ column }) => (
        <SortableHeader column={column} title="Line items" align="right" />
      ),
      cell: ({ row }) => (
        <div className="text-right tabular-nums whitespace-nowrap">{row.original.lineItemCount}</div>
      ),
    },
    {
      id: "subtotal",
      accessorFn: (row) => (Number(row.subtotal) - Number(row.discountTotal ?? 0)).toFixed(2),
      header: ({ column }) => (
        <SortableHeader column={column} title="Net total (excl. tax)" align="right" />
      ),
      cell: ({ row }) => {
        const netExTax =
          Number(row.original.subtotal) - Number(row.original.discountTotal ?? 0)
        return (
          <div className="text-right tabular-nums whitespace-nowrap">
            {formatMoney(netExTax, row.original.currency)}
          </div>
        )
      },
    },
    {
      accessorKey: "taxTotal",
      header: ({ column }) => <SortableHeader column={column} title="Tax" align="right" />,
      cell: ({ row }) => (
        <div className="text-right tabular-nums whitespace-nowrap">
          {formatMoney(row.original.taxTotal, row.original.currency)}
        </div>
      ),
    },
    {
      accessorKey: "total",
      header: ({ column }) => (
        <SortableHeader column={column} title="Total (incl. tax)" align="right" />
      ),
      cell: ({ row }) => (
        <div className="text-right tabular-nums whitespace-nowrap">
          {formatMoney(row.original.total, row.original.currency)}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={row.original.status} className="capitalize" />
          {row.original.bomSupersededAt ? (
            <Badge variant="outline" className="text-xs font-normal text-muted-foreground">
              {row.original.bomSupersededById ? (
                <Link href={`/quotations/${row.original.bomSupersededById}`} className="hover:underline">
                  Updated
                </Link>
              ) : (
                "Revised"
              )}
            </Badge>
          ) : null}
          {row.original.status === "won" ? (
            <Badge variant="outline" className="text-xs">
              {realisationKindLabel(row.original.realisationKind)}
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "validUntil",
      header: "Valid until",
      cell: ({ row }) => formatDate(row.original.validUntil),
    },
  ]

  return (
    <DataTable
      columns={columns}
      data={initialPage.rows}
      server={{ total: initialPage.total, loadPage: listQuotationPage }}
      tableId="quotations"
      filters={[
        {
          type: "relation",
          columnId: "accountId",
          title: "Account",
          options: filterOptions.accounts,
        },
        {
          type: "relation",
          columnId: "accountOwnerMemberId",
          title: "Account owner",
          options: filterOptions.accountOwners,
        },
        {
          type: "relation",
          columnId: "opportunityId",
          title: "Opportunity",
          options: filterOptions.opportunities,
        },
        {
          type: "relation",
          columnId: "funnelId",
          title: "Funnel",
          options: filterOptions.funnels,
        },
        {
          type: "enum",
          columnId: "status",
          title: "Status",
          options: QUOTATION_STATUSES.map((value) => ({ value, label: statusLabel(value) })),
        },
      ]}
      searchColumn="quoteNumber"
      searchPlaceholder="Search quotations…"
      emptyMessage="No quotations yet."
      toolbar={
        canCreate ? (
          <Button
            size="sm"
            nativeButton={false}
            render={<Link href="/quotations/new" />}
          >
            <Plus className="size-4" />
            New quotation
          </Button>
        ) : undefined
      }
    />
  )
}
