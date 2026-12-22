import type { ReactNode } from "react"
import Link from "next/link"
import { StatusBadge } from "./status-badge"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "./ui/table"
import { MILESTONE_PHASE_OPTIONS, type MilestonePhase } from "@/lib/payment-milestone-lifecycle"
import { formatAccounting, formatDate, formatMoney, toCents } from "@/lib/format"
import { formatMilestoneTitle } from "@/lib/billing-schedule"

export type LedgerRow = {
  id?: string
  title: string
  amount: string
  status?: string
  /** Planned / Ready to invoice / Invoiced; falls back to the stored status. */
  phase?: MilestonePhase
  description?: string | null
  dueDate?: string | null
  invoiceNumber?: string | null
  invoiceDate?: string | null
  expectedInvoiceMonth?: string | null
  expectedInvoiceYear?: number | null
}

/** Statement figures across the top of the plan. All excl. tax. */
export function PaymentPlanSummary({ rows, net, netLabel, currency }: {
  rows: readonly LedgerRow[]
  net: string
  netLabel: string
  currency: string
}) {
  const scheduled = rows.reduce((sum, row) => sum + toCents(row.amount), 0)
  const invoiced = rows.filter(row => row.status === "invoiced").reduce((sum, row) => sum + toCents(row.amount), 0)
  const unscheduled = toCents(net) - scheduled
  const figures: { label: string; cents: number; tone?: string }[] = [
    { label: netLabel, cents: toCents(net) },
    { label: "Scheduled", cents: scheduled },
    { label: "Invoiced", cents: invoiced },
    { label: "Not yet invoiced", cents: scheduled - invoiced },
    {
      label: unscheduled < 0 ? "Over scheduled" : "Unscheduled",
      cents: Math.abs(unscheduled),
      tone: unscheduled < 0 ? "text-destructive" : unscheduled > 0 ? "text-warning" : "text-muted-foreground",
    },
  ]
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-3 lg:grid-cols-5">
      {figures.map(figure => (
        <div key={figure.label} className="bg-card px-3 py-2.5 last:col-span-2 sm:last:col-span-1">
          <dt className="text-xs text-muted-foreground">{figure.label}</dt>
          <dd className={`mt-0.5 font-medium whitespace-nowrap tabular-nums ${figure.tone ?? ""}`}>
            {formatMoney(figure.cents / 100, currency)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** Read-only plan laid out as a ledger: entries, a ruled total, then any difference. */
export function PaymentPlanLedger({ rows, net, netLabel, currency, itemLabel, quotationCell, rowActions }: {
  rows: readonly LedgerRow[]
  net: string
  netLabel: string
  currency: string
  /** Product, quotation item or subaccount shown under the milestone title. */
  itemLabel: (index: number) => string | null
  quotationCell?: (index: number) => ReactNode
  rowActions?: (index: number) => ReactNode
}) {
  const netCents = toCents(net)
  const scheduled = rows.reduce((sum, row) => sum + toCents(row.amount), 0)
  const share = (cents: number) => (netCents > 0 ? `${((cents / netCents) * 100).toFixed(2)}%` : "—")
  // Sized by the panel, not the screen: the deal page shows this beside a
  // sidebar. Narrow panels move the month and status under the title.
  const wide = "hidden @xl:table-cell"
  const widest = "hidden @3xl:table-cell"
  const numeric = "text-right whitespace-nowrap tabular-nums"

  const totalRow = (label: string, cents: number, options: { rule?: boolean; tone?: string; percent?: boolean } = {}) => (
    <TableRow className="border-0 hover:bg-transparent">
      <TableCell className={`${wide} py-2`} />
      <TableCell className="py-2">{label}</TableCell>
      {quotationCell ? <TableCell className={`${widest} py-2`} /> : null}
      <TableCell className={`${wide} py-2`} />
      <TableCell className={`${wide} py-2`} />
      <TableCell className={`${widest} ${numeric} py-2 text-muted-foreground`}>{options.percent ? share(cents) : null}</TableCell>
      <TableCell className={`${numeric} py-2 ${options.tone ?? ""}`}>
        <span className={options.rule ? "border-b-3 border-double border-foreground/60 pb-0.5" : undefined}>
          {formatAccounting(cents)}
        </span>
      </TableCell>
      {rowActions ? <TableCell /> : null}
    </TableRow>
  )

  return (
    <div className="@container min-w-0 overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className={`${wide} w-12 whitespace-nowrap`}>No.</TableHead>
            <TableHead>Milestone</TableHead>
            {quotationCell ? <TableHead className={widest}>Quotation</TableHead> : null}
            <TableHead className={`${wide} whitespace-nowrap`}>Expected invoice</TableHead>
            <TableHead className={wide}>Status</TableHead>
            <TableHead className={`${widest} text-right whitespace-nowrap`}>% of total</TableHead>
            <TableHead className="text-right whitespace-nowrap">Amount ({currency})</TableHead>
            {rowActions ? <TableHead className="w-12"><span className="sr-only">Row actions</span></TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const details = [
              itemLabel(index),
              row.invoiceNumber ? `Invoice ${row.invoiceNumber}${row.invoiceDate ? `, ${formatDate(row.invoiceDate)}` : ""}` : null,
              row.dueDate ? `Payment due ${formatDate(row.dueDate)}` : null,
            ].filter(Boolean)
            const invoiceMonth = row.expectedInvoiceMonth && row.expectedInvoiceYear
              ? `${row.expectedInvoiceMonth} ${row.expectedInvoiceYear}`
              : <span className="text-warning">Not set</span>
            const status = row.phase
              ? <StatusBadge status={row.phase} label={MILESTONE_PHASE_OPTIONS.find(option => option.value === row.phase)?.label} />
              : <StatusBadge status={row.status || "pending_invoicing"} />
            const cleanTitle = formatMilestoneTitle(row.title)
            const fullTitle = cleanTitle !== row.title ? row.title : undefined
            return (
              <TableRow key={row.id ?? index} className="align-top">
                <TableCell className={`${wide} text-muted-foreground tabular-nums`}>{index + 1}</TableCell>
                <TableCell className="whitespace-normal">
                  {row.id ? (
                    <Link className="link font-medium" href={`/payment-milestones/${row.id}`} title={fullTitle}>{cleanTitle}</Link>
                  ) : (
                    <span className="font-medium" title={fullTitle}>{cleanTitle}</span>
                  )}
                  {details.map(detail => <p key={detail} title={detail && detail.length > 60 ? detail : undefined} className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{detail}</p>)}
                  {row.description ? <p className="mt-0.5 line-clamp-2 text-xs whitespace-pre-wrap text-muted-foreground">{row.description}</p> : null}
                  {quotationCell ? <div className="mt-1 text-xs @3xl:hidden">{quotationCell(index)}</div> : null}
                  <div className="mt-1.5 grid justify-items-start gap-1 text-xs @xl:hidden">
                    <span>Expected invoice: {invoiceMonth}</span>
                    {status}
                  </div>
                </TableCell>
                {quotationCell ? <TableCell className={widest}>{quotationCell(index)}</TableCell> : null}
                <TableCell className={`${wide} whitespace-nowrap`}>{invoiceMonth}</TableCell>
                <TableCell className={wide}>{status}</TableCell>
                <TableCell className={`${widest} ${numeric} text-muted-foreground`}>{share(toCents(row.amount))}</TableCell>
                <TableCell className={numeric}>{formatAccounting(toCents(row.amount))}</TableCell>
                {rowActions ? <TableCell className="py-1 text-right">{rowActions(index)}</TableCell> : null}
              </TableRow>
            )
          })}
        </TableBody>
        <TableFooter>
          {totalRow("Total scheduled", scheduled, { rule: scheduled === netCents, percent: true })}
          {scheduled !== netCents ? (
            <>
              {totalRow(netLabel, netCents)}
              {totalRow("Difference", scheduled - netCents, { rule: true, tone: scheduled > netCents ? "text-destructive" : "text-warning" })}
            </>
          ) : null}
        </TableFooter>
      </Table>
    </div>
  )
}
