"use client"

import { Fragment, useId, useState } from "react"
import Link from "next/link"
import { ChevronDownIcon, PlusIcon, Trash2Icon, SplitIcon, ExternalLinkIcon, LockIcon } from "lucide-react"
import { Button } from "./ui/button"
import { Label } from "./ui/label"
import { Textarea } from "./ui/textarea"
import { Input } from "./ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table"
import { StatusBadge } from "./status-badge"
import { formatDate, formatMoney } from "@/lib/format"
import {
  BILLING_MONTHS,
  amountFromPercent,
  percentFromAmount,
  milestonePresetRows,
  summarizeMilestonesByAccount,
  summarizeMilestonesByProduct,
  type BillingScheduleInput,
  type MilestonePreset,
} from "@/lib/billing-schedule"

type ScheduleRow = BillingScheduleInput & {
  status?: string
  description?: string | null
  dueDate?: string | null
}

export type ScheduleErrors = Record<number, Partial<Record<"title" | "amount" | "period", string>>>

const NONE_OPTION = "__none__"

const PRESETS: { id: MilestonePreset; label: string }[] = [
  { id: "100", label: "100%" },
  { id: "50-50", label: "50 / 50%" },
  { id: "30-40-30", label: "30 / 40 / 30%" },
  { id: "40-30-30", label: "40 / 30 / 30%" },
]

export function BillingScheduleEditor({
  rows,
  onChange,
  lines = [],
  products = [],
  accounts = [],
  quotations = [],
  dealScopeMode = "synced",
  lockedIds = [],
  targetNet = null,
  disabled = false,
  dateOnly = false,
  currency,
  allowRowChanges = true,
  readOnly = false,
  errors = {},
  expandInitially = false,
  quotationId,
  fallbackAccountName = "Default customer",
}: {
  rows: ScheduleRow[]
  onChange: (rows: ScheduleRow[]) => void
  lines?: { id: string; description: string; billingAmount?: string }[]
  products?: { id: string; description: string; accountId?: string | null; totalPrice: string }[]
  accounts?: { id: string; name: string; label?: string }[]
  quotations?: { id: string; quoteNumber: string; status: string; isPrimary?: boolean; realisationKind?: string | null }[]
  dealScopeMode?: "synced" | "independent"
  lockedIds?: string[]
  targetNet?: string | null
  disabled?: boolean
  dateOnly?: boolean
  currency?: string
  allowRowChanges?: boolean
  expandInitially?: boolean
  readOnly?: boolean
  errors?: ScheduleErrors
  quotationId?: string
  fallbackAccountName?: string
}) {
  const [expanded, setExpanded] = useState<string[]>(() =>
    expandInitially ? rows.map((row, index) => row.id || `new-${index}`) : []
  )
  const [removed, setRemoved] = useState<{ row: ScheduleRow; index: number } | null>(null)
  const [previousReadOnly, setPreviousReadOnly] = useState(readOnly)
  if (previousReadOnly !== readOnly) {
    setPreviousReadOnly(readOnly)
    if (readOnly) setRemoved(null)
  }

  const prefix = useId()
  const lockedSet = new Set(lockedIds)
  const isRowLocked = (row: ScheduleRow) =>
    dateOnly || row.locked === true || row.status === "invoiced" || (!!row.id && lockedSet.has(row.id))

  const hasProducts = products.length > 0
  const hasAccounts = accounts.length > 1
  const showQuotations = quotations.length > 0 && (quotations.length > 1 || dealScopeMode === "independent")
  const showQuotationLines = !hasProducts && lines.length > 0
  const showItemColumn = hasProducts || showQuotationLines
  const formatQuotationOption = (qId: string | null | undefined) => {
    if (!qId) return "Planned (unlinked)"
    const found = quotations.find(item => item.id === qId)
    if (!found) return "Linked quotation"
    const tag = found.status === "won" ? "Realised" : found.isPrimary ? "Primary" : found.status.replace("_", " ")
    return `${found.quoteNumber} (${tag})`
  }

  const effectiveNet =
    targetNet != null
      ? targetNet
      : (
          rows.reduce((sum, r) => sum + Math.round(Number(r.amount || 0) * 100), 0) / 100
        ).toFixed(2)
  const showPercent = targetNet != null && Number(targetNet) > 0

  const keyFor = (row: ScheduleRow, index: number) => row.id || `new-${index}`
  const allOpen = rows.length > 0 && rows.every((row, index) => expanded.includes(keyFor(row, index)))

  function update(index: number, patch: Partial<ScheduleRow>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  function focusRow(index: number) {
    requestAnimationFrame(() => document.getElementById(`${prefix}-${index}-title`)?.focus())
  }

  function remove(index: number) {
    if (isRowLocked(rows[index])) return
    setRemoved({ row: rows[index], index })
    onChange(rows.filter((_, i) => i !== index))
    requestAnimationFrame(() => document.getElementById(`${prefix}-undo`)?.focus())
  }

  function applyPreset(preset: MilestonePreset) {
    if (targetNet == null) return
    const lockedRows = rows.filter(isRowLocked)
    const lockedCents = lockedRows.reduce((s, r) => s + Math.round(Number(r.amount || 0) * 100), 0)
    const remainingCents = Math.max(0, Math.round(Number(targetNet) * 100) - lockedCents)
    if (remainingCents <= 0) return
    const firstUnlocked = rows.find(r => !isRowLocked(r))
    const nextRows = milestonePresetRows(
      (remainingCents / 100).toFixed(2),
      preset,
      firstUnlocked?.expectedInvoiceMonth || "",
      firstUnlocked?.expectedInvoiceYear || 0
    )
    onChange([...lockedRows, ...nextRows])
  }

  const subaccountBalances =
    hasAccounts || hasProducts
      ? summarizeMilestonesByAccount(rows, products, accounts, fallbackAccountName)
      : []

  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 border-0 p-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!readOnly && !dateOnly && allowRowChanges && targetNet != null && Number(targetNet) > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground mr-1">Presets:</span>
            {PRESETS.map(p => (
              <Button
                key={p.id}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => applyPreset(p.id)}
              >
                {p.label}
              </Button>
            ))}
          </div>
        ) : (
          <span />
        )}
        {rows.length > 1 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={allOpen}
            onClick={() => setExpanded(allOpen ? [] : rows.map(keyFor))}
          >
            {allOpen ? "Collapse details" : "Expand details"}
          </Button>
        ) : null}
      </div>

      <div className="min-w-0 overflow-x-auto rounded-lg border">
        <Table className="min-w-[920px] table-fixed">
          <colgroup>
            <col className="w-10" />
            <col className="w-[22%]" />
            {showItemColumn ? <col className="w-[20%]" /> : null}
            {showQuotations ? <col className="w-[16%]" /> : null}
            {hasAccounts ? <col className="w-[16%]" /> : null}
            <col className="w-56" />
            {showPercent && !readOnly ? <col className="w-20" /> : null}
            <col className="w-36" />
            <col className="w-32" />
            <col className="w-28" />
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead className="sticky left-0 z-10 bg-card">Milestone</TableHead>
              {hasProducts ? <TableHead>Product (optional)</TableHead> : null}
              {showQuotationLines ? <TableHead>Quotation item</TableHead> : null}
              {showQuotations ? <TableHead>Quotation</TableHead> : null}
              {hasAccounts ? <TableHead>Subaccount</TableHead> : null}
              <TableHead>Expected invoice</TableHead>
              {showPercent && !readOnly ? <TableHead className="text-right">%</TableHead> : null}
              <TableHead className="text-right">
                Amount {currency ? `(${currency})` : ""}
                <span className="block text-xs font-normal text-muted-foreground">Excl. tax</span>
              </TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Row actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => {
              const key = keyFor(row, index)
              const open = expanded.includes(key)
              const id = `${prefix}-${index}`
              const problem = errors[index] || {}
              const rowLocked = isRowLocked(row)
              const colSpan =
                6 +
                (showItemColumn ? 1 : 0) +
                (showQuotations ? 1 : 0) +
                (hasAccounts ? 1 : 0) +
                (showPercent && !readOnly ? 1 : 0)

              return (
                <Fragment key={key}>
                  <TableRow className={rowLocked ? "bg-muted/20" : undefined}>
                    <TableCell className="tabular-nums text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        {index + 1}
                        {rowLocked ? <LockIcon className="size-3 text-muted-foreground" aria-label="Locked row" /> : null}
                      </span>
                    </TableCell>
                    <TableCell className="sticky left-0 z-10 bg-card">
                      <div className="flex min-h-8 items-center">
                        {readOnly ? (
                          row.id ? (
                            <Link className="link font-medium" href={`/payment-milestones/${row.id}`}>
                              {row.title}
                            </Link>
                          ) : (
                            row.title
                          )
                        ) : (
                          <Input
                            id={`${id}-title`}
                            data-schedule-field
                            disabled={rowLocked}
                            required
                            aria-label={`Billing row ${index + 1} title`}
                            aria-invalid={!!problem.title}
                            aria-describedby={problem.title ? `${id}-title-error` : undefined}
                            placeholder="Milestone title"
                            value={row.title}
                            onChange={e => update(index, { title: e.target.value })}
                          />
                        )}
                      </div>
                      {problem.title ? (
                        <p id={`${id}-title-error`} className="mt-1 text-xs text-destructive">
                          {problem.title}
                        </p>
                      ) : null}
                    </TableCell>

                    {hasProducts ? (
                      <TableCell>
                        {readOnly ? (
                          <span className="text-muted-foreground">
                            {products.find(p => p.id === row.opportunityProductId)?.description || "Whole deal (flexible)"}
                          </span>
                        ) : (
                          <Select
                            disabled={disabled || dateOnly}
                            value={row.opportunityProductId || NONE_OPTION}
                            onValueChange={value => {
                              const nextProductId = value === NONE_OPTION ? null : value
                              const picked = products.find(p => p.id === nextProductId)
                              update(index, {
                                opportunityProductId: nextProductId,
                                ...(picked?.accountId && !row.accountId ? { accountId: picked.accountId } : {}),
                              })
                            }}
                          >
                            <SelectTrigger width="full" aria-label={`Billing row ${index + 1} product`}>
                              <SelectValue>
                                {products.find(p => p.id === row.opportunityProductId)?.description || "Whole deal (flexible)"}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              <SelectItem value={NONE_OPTION}>Whole deal (flexible)</SelectItem>
                              {products.map((prod, i) => (
                                <SelectItem key={prod.id} value={prod.id}>
                                  <span className="whitespace-normal">{i + 1}. {prod.description}</span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                    ) : null}

                    {showQuotationLines ? (
                      <TableCell>
                        {readOnly ? (
                          quotationId ? (
                            <Link className="link" href={`/quotations/${quotationId}`}>
                              {lines.find(line => line.id === row.quotationLineItemId)?.description || "Whole quotation"}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">
                              {lines.find(line => line.id === row.quotationLineItemId)?.description || "Whole quotation"}
                            </span>
                          )
                        ) : (
                          <Select
                            disabled={rowLocked}
                            value={row.quotationLineItemId || NONE_OPTION}
                            onValueChange={value =>
                              update(index, { quotationLineItemId: value === NONE_OPTION ? null : value })
                            }
                          >
                            <SelectTrigger width="full" aria-label={`Billing row ${index + 1} quotation item`}>
                              <SelectValue>
                                {lines.find(line => line.id === row.quotationLineItemId)?.description || "Whole quotation"}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              <SelectItem value={NONE_OPTION}>Whole quotation (flexible)</SelectItem>
                              {lines.map((line, i) => (
                                <SelectItem key={line.id} value={line.id}>
                                  <span className="whitespace-normal">{i + 1}. {line.description}</span>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                    ) : null}

                    {showQuotations ? (
                      <TableCell>
                        {readOnly ? (
                          row.quotationId ? (
                            <Link className="link text-xs" href={`/quotations/${row.quotationId}`}>
                              {formatQuotationOption(row.quotationId)}
                            </Link>
                          ) : (
                            <span className="text-xs text-muted-foreground">Planned (unlinked)</span>
                          )
                        ) : (
                          <Select
                            disabled={rowLocked}
                            value={row.quotationId || NONE_OPTION}
                            onValueChange={value =>
                              update(index, { quotationId: value === NONE_OPTION ? null : value })
                            }
                          >
                            <SelectTrigger width="full" aria-label={`Billing row ${index + 1} quotation`}>
                              <SelectValue>{formatQuotationOption(row.quotationId)}</SelectValue>
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              <SelectItem value={NONE_OPTION}>Planned (unlinked)</SelectItem>
                              {quotations.map(q => (
                                <SelectItem key={q.id} value={q.id}>
                                  {formatQuotationOption(q.id)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                    ) : null}

                    {hasAccounts ? (
                      <TableCell>
                        {readOnly ? (
                          <span className="text-muted-foreground">
                            {accounts.find(a => a.id === row.accountId)?.name || fallbackAccountName}
                          </span>
                        ) : (
                          <Select
                            disabled={rowLocked}
                            value={row.accountId || NONE_OPTION}
                            onValueChange={value =>
                              update(index, { accountId: value === NONE_OPTION ? null : value })
                            }
                          >
                            <SelectTrigger width="full" aria-label={`Billing row ${index + 1} subaccount`}>
                              <SelectValue>
                                {accounts.find(a => a.id === row.accountId)?.label ??
                                  accounts.find(a => a.id === row.accountId)?.name ??
                                  fallbackAccountName}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              <SelectItem value={NONE_OPTION}>{fallbackAccountName}</SelectItem>
                              {accounts.map(acc => (
                                <SelectItem key={acc.id} value={acc.id}>
                                  {acc.label ?? acc.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </TableCell>
                    ) : null}

                    <TableCell>
                      {readOnly ? (
                        <div className="flex min-h-8 items-center">
                          {row.expectedInvoiceMonth && row.expectedInvoiceYear
                            ? `${row.expectedInvoiceMonth} ${row.expectedInvoiceYear}`
                            : "Not set"}
                        </div>
                      ) : (
                        <div className="grid grid-cols-[1fr_5rem] gap-2">
                          <Select
                            value={row.expectedInvoiceMonth || null}
                            onValueChange={value => update(index, { expectedInvoiceMonth: value || "" })}
                          >
                            <SelectTrigger
                              width="full"
                              id={`${id}-month`}
                              data-schedule-field
                              aria-required="true"
                              aria-invalid={!!problem.period}
                              aria-describedby={problem.period ? `${id}-period-error` : undefined}
                              aria-label={`Billing row ${index + 1} invoice month`}
                            >
                              <SelectValue placeholder="Month" />
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              {BILLING_MONTHS.map(month => (
                                <SelectItem key={month} value={month}>
                                  {month}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Input
                            id={`${id}-year`}
                            data-schedule-field
                            required
                            aria-label={`Billing row ${index + 1} invoice year`}
                            aria-invalid={!!problem.period}
                            aria-describedby={problem.period ? `${id}-period-error` : undefined}
                            type="number"
                            min="1900"
                            max="9999"
                            placeholder="YYYY"
                            className="tabular-nums"
                            value={row.expectedInvoiceYear || ""}
                            onChange={e => update(index, { expectedInvoiceYear: Number(e.target.value) })}
                          />
                        </div>
                      )}
                      {problem.period ? (
                        <p id={`${id}-period-error`} className="mt-1 text-xs text-destructive">
                          {problem.period}
                        </p>
                      ) : null}
                    </TableCell>

                    {showPercent && !readOnly ? (
                      <TableCell>
                        <Input
                          disabled={rowLocked}
                          type="number"
                          step="0.01"
                          min="0"
                          max="100"
                          aria-label={`Billing row ${index + 1} percentage`}
                          className="text-right tabular-nums"
                          value={percentFromAmount(effectiveNet, row.amount)}
                          onChange={e => {
                            const pct = Number(e.target.value)
                            if (Number.isFinite(pct) && pct >= 0) {
                              update(index, { amount: amountFromPercent(effectiveNet, pct) })
                            }
                          }}
                        />
                      </TableCell>
                    ) : null}

                    <TableCell>
                      {readOnly ? (
                        <div className="flex min-h-8 items-center justify-end tabular-nums">
                          {formatMoney(row.amount, currency)}
                        </div>
                      ) : (
                        <Input
                          id={`${id}-amount`}
                          data-schedule-field
                          required
                          disabled={rowLocked}
                          aria-label={`Billing row ${index + 1} amount excluding tax`}
                          aria-invalid={!!problem.amount}
                          aria-describedby={problem.amount ? `${id}-amount-error` : undefined}
                          type="number"
                          min="0.01"
                          step="0.01"
                          className="text-right tabular-nums"
                          value={row.amount}
                          onChange={e => update(index, { amount: e.target.value })}
                        />
                      )}
                      {problem.amount ? (
                        <p id={`${id}-amount-error`} className="mt-1 text-xs text-destructive">
                          {problem.amount}
                        </p>
                      ) : null}
                    </TableCell>

                    <TableCell>
                      <StatusBadge status={row.status || "pending_invoicing"} />
                    </TableCell>

                    <TableCell>
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${open ? "Hide" : "Show"} details for ${row.title || `row ${index + 1}`}`}
                          aria-controls={`${id}-details`}
                          aria-expanded={open}
                          onClick={() =>
                            setExpanded(ids =>
                              open ? ids.filter(value => value !== key) : [...ids, key]
                            )
                          }
                        >
                          <ChevronDownIcon className={`size-4 ${open ? "rotate-180" : ""}`} />
                        </Button>
                        {!readOnly && !rowLocked && allowRowChanges ? (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Remove row ${index + 1}`}
                              onClick={() => remove(index)}
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={!Number.isFinite(Number(row.amount)) || Math.round(Number(row.amount) * 100) < 2}
                              aria-label={`Split row ${index + 1}`}
                              onClick={() => {
                                const cents = Math.round(Number(row.amount) * 100)
                                const first = Math.floor(cents / 2)
                                onChange(
                                  rows.flatMap((item, i) =>
                                    i === index
                                      ? [
                                          { ...item, amount: (first / 100).toFixed(2) },
                                          {
                                            ...item,
                                            id: undefined,
                                            title: `${item.title} — instalment 2`,
                                            amount: ((cents - first) / 100).toFixed(2),
                                            status: "pending_invoicing",
                                            description: null,
                                            dueDate: null,
                                          },
                                        ]
                                      : [item]
                                  )
                                )
                                focusRow(index + 1)
                              }}
                            >
                              <SplitIcon className="size-3.5" />
                            </Button>
                          </>
                        ) : (
                          <span className="w-14" />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>

                  {open ? (
                    <TableRow id={`${id}-details`}>
                      <TableCell colSpan={colSpan} className="bg-muted/20 py-3">
                        <div className="grid gap-3 text-sm sm:grid-cols-3">
                          <div className="grid min-w-0 gap-2 sm:col-span-2">
                            <Label htmlFor={readOnly || rowLocked ? undefined : `${id}-remarks`}>Remarks</Label>
                            {readOnly || rowLocked ? (
                              <p className="whitespace-pre-wrap">{row.description || "—"}</p>
                            ) : (
                              <Textarea
                                id={`${id}-remarks`}
                                aria-label={`Billing row ${index + 1} remarks`}
                                maxLength={4000}
                                rows={2}
                                placeholder="Add remarks…"
                                value={row.description ?? ""}
                                onChange={event => update(index, { description: event.target.value })}
                              />
                            )}
                          </div>
                          <div className="grid content-start gap-2">
                            <Label htmlFor={readOnly || rowLocked ? undefined : `${id}-due`}>Payment due date</Label>
                            {readOnly || rowLocked ? (
                              <p>{row.dueDate ? formatDate(row.dueDate) : "—"}</p>
                            ) : (
                              <Input
                                id={`${id}-due`}
                                aria-label={`Billing row ${index + 1} payment due date`}
                                type="date"
                                value={row.dueDate ?? ""}
                                onChange={event => update(index, { dueDate: event.target.value || null })}
                              />
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs sm:col-span-3">
                            <span className="text-muted-foreground">
                              {rowLocked ? "This milestone has invoice history — only forecast month and year can change." : ""}
                            </span>
                            <div className="flex flex-wrap gap-3">
                              {row.id ? (
                                <Link className="link inline-flex items-center gap-1" href={`/payment-milestones/${row.id}`}>
                                  Open milestone
                                  <ExternalLinkIcon className="size-3" aria-hidden="true" />
                                </Link>
                              ) : null}
                              {(row.quotationId || quotationId) ? (
                                <Link className="link inline-flex items-center gap-1" href={`/quotations/${row.quotationId || quotationId}`}>
                                  Open quotation
                                  <ExternalLinkIcon className="size-3" aria-hidden="true" />
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {removed && !readOnly ? (
        <div className="flex items-center gap-2 text-sm" role="status">
          Milestone removed.
          <Button
            id={`${prefix}-undo`}
            variant="link"
            size="sm"
            onClick={() => {
              const next = [...rows]
              next.splice(removed.index, 0, removed.row)
              onChange(next)
              focusRow(removed.index)
              setRemoved(null)
            }}
          >
            Undo
          </Button>
        </div>
      ) : null}

      {!readOnly && !dateOnly && allowRowChanges ? (
        <Button
          type="button"
          variant="outline"
          className="justify-self-start"
          onClick={() => {
            onChange([...rows, { title: "", amount: "", expectedInvoiceMonth: "", expectedInvoiceYear: 0 }])
            focusRow(rows.length)
          }}
        >
          <PlusIcon />
          Add milestone
        </Button>
      ) : null}

      {hasProducts ? (
        <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
          <div className="mb-1 font-medium text-muted-foreground">Per-Product Balance (excl. tax)</div>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {summarizeMilestonesByProduct(rows, products).map(item => {
              const off = item.milestoneCents !== item.productCents
              return (
                <div
                  key={item.productId}
                  data-product-balance={item.productId}
                  data-balanced={!off}
                  className="flex items-center justify-between gap-2 rounded border bg-background px-2 py-1 tabular-nums"
                >
                  <span className="truncate font-medium">{item.description}</span>
                  <span className={off ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>
                    {formatMoney((item.milestoneCents / 100).toFixed(2), currency || "MYR")} /{" "}
                    {formatMoney((item.productCents / 100).toFixed(2), currency || "MYR")}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {subaccountBalances.length > 1 || (subaccountBalances.length === 1 && hasAccounts) ? (
        <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
          <div className="mb-1 font-medium text-muted-foreground">Per-Subaccount Balance (excl. tax)</div>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {subaccountBalances.map(item => (
              <div
                key={item.accountId ?? "__unassigned__"}
                className="flex items-center justify-between gap-2 rounded border bg-background px-2 py-1 tabular-nums"
              >
                <span className="truncate font-medium">{item.accountName}</span>
                <span className="text-muted-foreground">
                  {formatMoney((item.milestoneCents / 100).toFixed(2), currency)}
                  {hasProducts ? ` / ${formatMoney((item.productCents / 100).toFixed(2), currency)}` : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </fieldset>
  )
}
