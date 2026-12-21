"use client"

import { DealValue } from "@/components/deal-value"
import { ProjectCodeLink } from "@/components/project-code-link"
import { RecordReference } from "@/components/record-reference"
import type { ColumnDef } from "@tanstack/react-table"

import { DataTable, SortableHeader, linkCell, type DataTableSortOption } from "@/components/data-table"
import { StatusBadge, statusLabel } from "@/components/status-badge"
import { formatDate } from "@/lib/format"
import { StageBadge } from "./stage-badge"
import { listFunnelPage, type OpportunityListRow } from "./actions"
import type { ServerTableQuery } from "@/lib/table-pagination"

export const FUNNEL_SORT_OPTIONS: readonly DataTableSortOption[] = [
  { value: "default", label: "Timeline: Latest", sort: null },
  { value: "awardDate:desc", label: "Award date: Latest", sort: { id: "awardDate", desc: true } },
  { value: "awardDate:asc", label: "Award date: Earliest", sort: { id: "awardDate", desc: false } },
  { value: "expectedCloseDate:desc", label: "Est. close: Latest", sort: { id: "expectedCloseDate", desc: true } },
  { value: "expectedCloseDate:asc", label: "Est. close: Earliest", sort: { id: "expectedCloseDate", desc: false } },
  { value: "projectCode:desc", label: "Project code: Z–A", sort: { id: "projectCode", desc: true } },
  { value: "projectCode:asc", label: "Project code: A–Z", sort: { id: "projectCode", desc: false } },
  { value: "amount:desc", label: "Deal value: Highest", sort: { id: "amount", desc: true } },
  { value: "updatedAt:desc", label: "Recently updated", sort: { id: "updatedAt", desc: true } },
  { value: "createdAt:desc", label: "Newest created", sort: { id: "createdAt", desc: true } },
]

const columns: ColumnDef<OpportunityListRow>[] = [
  {
    id: "id",
    accessorFn: (row) => ({ id: row.id, label: row.name }),
    header: ({ column }) => <SortableHeader column={column} title="Funnel / deal name" />,
    cell: linkCell(
      (r) => `/funnel/${r.id}`,
      (r) => r.name
    ),
    sortingFn: (a, b) => a.original.name.localeCompare(b.original.name),
  },
  {
    id: "accountId",
    accessorFn: (row) => ({ id: row.accountId, label: row.accountName }),
    header: ({ column }) => <SortableHeader column={column} title="End customer" />,
    cell: ({ row }) => (
      <RecordReference href={`/accounts/${row.original.accountId}`} label={row.original.accountName} available={row.original.accountCanView} />
    ),
  },
  {
    accessorKey: "projectCode",
    header: ({ column }) => <SortableHeader column={column} title="Project code" />,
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
    accessorFn: (row) => ({ id: row.opportunityId, label: row.opportunityName }),
    header: "Parent Opportunity",
    cell: ({row}) => <RecordReference href={`/opportunities/${row.original.opportunityId}`} label={row.original.opportunityName} available={row.original.opportunityCanView} />,
  },
  {
    id: "accountOwnerMemberId",
    accessorFn: (row) => row.accountOwnerMemberId ? { id: row.accountOwnerMemberId, label: row.accountOwnerName ?? "Unknown" } : null,
    header: "Account owner",
    cell: ({ row }) => row.original.accountOwnerName ?? "—",
  },
  {
    id: "ownerMemberId",
    accessorFn: (row) => row.ownerMemberId ? { id: row.ownerMemberId, label: row.ownerName ?? "Unknown" } : null,
    header: ({ column }) => <SortableHeader column={column} title="Salesperson" />,
    cell: ({ row }) => row.original.ownerName ?? "—",
  },
  {
    id: "amount",
    accessorFn: (row) => row.amount ?? row.estimatedAmount,
    header: ({ column }) => (
      <SortableHeader column={column} title="Deal value (excl. tax)" />
    ),
    cell: ({ row }) => <DealValue row={row.original} />,
    sortingFn: (a, b) =>
      Number(a.original.amount ?? a.original.estimatedAmount ?? 0) -
      Number(b.original.amount ?? b.original.estimatedAmount ?? 0),
  },
  {
    accessorKey: "awardDate",
    header: ({ column }) => (
      <SortableHeader column={column} title="Award date" />
    ),
    cell: ({ row }) => formatDate(row.original.awardDate),
  },
  {
    accessorKey: "expectedCloseDate",
    header: ({ column }) => (
      <SortableHeader column={column} title="Est. close date" />
    ),
    cell: ({ row }) => formatDate(row.original.expectedCloseDate),
  },
  {
    id: "stageId",
    accessorFn: (row) => ({ id: row.stageId, label: row.stageName }),
    header: "Sales stage",
    cell: ({ row }) => (
      <StageBadge
        name={row.original.stageName}
        kind={row.original.stageKind}
        probability={row.original.stageProbability}
      />
    ),
  },
  {
    accessorKey: "status",
    id: "status",
    header: "Status",
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  },
]

export function OpportunitiesTable({
  initialPage,
  filterOptions,
  leading,
  toolbar,
  scopedOwnerId,
  renderBoard,
}: {
  initialPage: { rows: OpportunityListRow[]; total: number }
  filterOptions: {
    expectedCloseYears: Array<{ value: string; label: string }>;
    awardYears: Array<{ value: string; label: string }>;
    accounts: Array<{ value: string; label: string }>; opportunities: Array<{ value: string; label: string }>;
    funnels: Array<{ value: string; label: string }>; accountOwners: Array<{ value: string; label: string }>;
    owners: Array<{ value: string; label: string }>; stages: Array<{ value: string; label: string }>;
  }
  leading?: React.ReactNode
  toolbar?: React.ReactNode
  scopedOwnerId?: string | null
  renderBoard?: (rows: OpportunityListRow[], query: ServerTableQuery) => React.ReactNode
}) {
  const loadPage = (query: ServerTableQuery) =>
    listFunnelPage(
      scopedOwnerId
        ? {
            ...query,
            filters: [
              ...(query.filters ?? []).filter((f) => f.id !== "ownerMemberId"),
              { id: "ownerMemberId", value: { type: "relation", value: [scopedOwnerId] } },
            ],
          }
        : query
    )

  return (
    <DataTable
      columns={columns}
      data={initialPage.rows}
      server={{ total: initialPage.total, loadPage }}
      emptyMessage="No deals yet."
      leading={leading}
      toolbar={toolbar}
      sortOptions={FUNNEL_SORT_OPTIONS}
      showQuickFilters
      quickFilterIds={
        renderBoard
          ? ["accountId", "ownerMemberId", "awardDate", "expectedCloseDate", "status"]
          : ["accountId", "ownerMemberId", "awardDate", "expectedCloseDate", "stageId", "status"]
      }
      renderFilteredView={renderBoard}
      tableId="funnel"
      searchColumn="name"
      searchPlaceholder="Search deals, project codes, customers…"
      filters={[
        { type: "relation", columnId: "accountId", title: "End customer", options: filterOptions.accounts },
        { type: "relation", columnId: "opportunityId", title: "Parent Opportunity", options: filterOptions.opportunities },
        { type: "enum", columnId: "awardDate", title: "Award year", options: filterOptions.awardYears },
        { type: "enum", columnId: "expectedCloseDate", title: "Est. close year", options: filterOptions.expectedCloseYears },
        { type: "relation", columnId: "ownerMemberId", title: "Salesperson", options: filterOptions.owners },
        { type: "relation", columnId: "accountOwnerMemberId", title: "Account owner", options: filterOptions.accountOwners },
        { type: "relation", columnId: "stageId", title: "Stage", options: filterOptions.stages },
        { type: "enum", columnId: "status", title: "Status", options: ["open", "won", "lost", "on_hold"].map((value) => ({ value, label: statusLabel(value) })) },
      ]}
    />
  )
}
