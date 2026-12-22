"use client"

import { useId, useState } from "react"
import Link from "next/link"
import {
  ChevronDownIcon,
  PlusIcon,
  Trash2Icon,
  SplitIcon,
  ExternalLinkIcon,
  LockIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Label } from "./ui/label"
import { Textarea } from "./ui/textarea"
import { Input } from "./ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select"
import { StatusBadge } from "./status-badge"
import { MilestoneBalances } from "./milestone-balances"
import { formatAccounting, formatDate, formatMoney } from "@/lib/format"
import {
  MILESTONE_PHASE_OPTIONS,
  type MilestonePhase,
} from "@/lib/payment-milestone-lifecycle"
import {
  BILLING_MONTHS,
  conciseProductLabel,
  amountFromPercent,
  percentFromAmount,
  milestonePresetRows,
  type BillingScheduleInput,
  type MilestonePreset,
} from "@/lib/billing-schedule"

type ScheduleRow = BillingScheduleInput & {
  status?: string
  description?: string | null
  dueDate?: string | null
}

export type ScheduleErrors = Record<
  number,
  Partial<Record<"title" | "amount" | "period", string>>
>

const NONE_OPTION = "__none__"

const PRESETS: { id: MilestonePreset; label: string }[] = [
  { id: "100", label: "100%" },
  { id: "50-50", label: "50 / 50%" },
  { id: "30-40-30", label: "30 / 40 / 30%" },
  { id: "40-30-30", label: "40 / 30 / 30%" },
]

const MONTH_ITEMS = BILLING_MONTHS.map((m) => ({ value: m, label: m }))

export function BillingScheduleEditor({
  rows,
  onChange,
  lines = [],
  products = [],
  accounts = [],
  quotations = [],
  lockedIds = [],
  phases,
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
  defaultAccountId,
}: {
  rows: ScheduleRow[]
  onChange: (rows: ScheduleRow[]) => void
  lines?: { id: string; description: string; billingAmount?: string }[]
  products?: {
    id: string
    productName?: string | null
    description: string
    accountId?: string | null
    totalPrice: string
  }[]
  accounts?: { id: string; name: string; label?: string }[]
  quotations?: {
    id: string
    quoteNumber: string
    status: string
    realisationKind?: string | null
  }[]
  lockedIds?: string[]
  /** Saved rows' billing phase by id; unsaved rows show Planned. Without it the stored status shows. */
  phases?: Record<string, MilestonePhase>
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
  /** The deal's own customer, which a milestone without a subaccount belongs to. */
  defaultAccountId?: string | null
}) {
  const [expanded, setExpanded] = useState<string[]>(() =>
    expandInitially ? rows.map((row, index) => row.id || `new-${index}`) : []
  )
  const [removed, setRemoved] = useState<{
    row: ScheduleRow
    index: number
  } | null>(null)
  const [previousReadOnly, setPreviousReadOnly] = useState(readOnly)
  if (previousReadOnly !== readOnly) {
    setPreviousReadOnly(readOnly)
    if (readOnly) setRemoved(null)
  }

  const prefix = useId()
  const lockedSet = new Set(lockedIds)
  const isRowLocked = (row: ScheduleRow) =>
    dateOnly ||
    row.locked === true ||
    row.status === "invoiced" ||
    (!!row.id && lockedSet.has(row.id))

  const hasProducts = products.length > 0
  const hasAccounts = accounts.length > 1
  const defaultOption = accounts.some((a) => a.id === defaultAccountId)
    ? defaultAccountId!
    : NONE_OPTION
  const showQuotations = quotations.length > 0
  const showQuotationLines = !hasProducts && lines.length > 0

  const formatQuotationOption = (qId: string | null | undefined) => {
    if (!qId) return "Planned (unlinked)"
    const found = quotations.find((item) => item.id === qId)
    if (!found) return "Linked quotation"
    const tag = found.status === "won" ? "Realised" : found.status.replace("_", " ")
    return `${found.quoteNumber} (${tag})`
  }

  const productItems = [
    { value: NONE_OPTION, label: "Whole deal (flexible)" },
    ...products.map((prod, i) => ({
      value: prod.id,
      label: `${i + 1}. ${conciseProductLabel(prod, 75)}`,
    })),
  ]
  const lineItems = [
    { value: NONE_OPTION, label: "Whole quotation (flexible)" },
    ...lines.map((line, i) => ({
      value: line.id,
      label: `${i + 1}. ${line.description}`,
    })),
  ]
  const quotationItems = [
    { value: NONE_OPTION, label: "Planned (unlinked)" },
    ...quotations.map((q) => ({
      value: q.id,
      label: formatQuotationOption(q.id),
    })),
  ]
  const accountItems = [
    ...(defaultOption === NONE_OPTION
      ? [{ value: NONE_OPTION, label: fallbackAccountName }]
      : []),
    ...accounts.map((acc) => ({
      value: acc.id,
      label: acc.label ?? acc.name,
    })),
  ]

  const scheduledCents = rows.reduce(
    (sum, r) => sum + Math.round(Number(r.amount || 0) * 100),
    0
  )
  const targetCents =
    targetNet != null ? Math.round(Number(targetNet) * 100) : null
  const remainingCents = targetCents != null ? targetCents - scheduledCents : null

  const effectiveNet =
    targetNet != null ? targetNet : (scheduledCents / 100).toFixed(2)
  const showPercent = targetNet != null && Number(targetNet) > 0

  const keyFor = (row: ScheduleRow, index: number) => row.id || `new-${index}`
  const allOpen =
    rows.length > 0 &&
    rows.every((row, index) => expanded.includes(keyFor(row, index)))

  function update(index: number, patch: Partial<ScheduleRow>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  function focusRow(index: number) {
    requestAnimationFrame(() =>
      document.getElementById(`${prefix}-${index}-title`)?.focus()
    )
  }

  function remove(index: number) {
    if (isRowLocked(rows[index])) return
    setRemoved({ row: rows[index], index })
    onChange(rows.filter((_, i) => i !== index))
    requestAnimationFrame(() =>
      document.getElementById(`${prefix}-undo`)?.focus()
    )
  }

  function applyPreset(preset: MilestonePreset) {
    if (targetNet == null) return
    const lockedRows = rows.filter(isRowLocked)
    const lockedCents = lockedRows.reduce(
      (s, r) => s + Math.round(Number(r.amount || 0) * 100),
      0
    )
    const remCents = Math.max(
      0,
      Math.round(Number(targetNet) * 100) - lockedCents
    )
    if (remCents <= 0) return
    const firstUnlocked = rows.find((r) => !isRowLocked(r))
    const nextRows = milestonePresetRows(
      (remCents / 100).toFixed(2),
      preset,
      firstUnlocked?.expectedInvoiceMonth || "",
      firstUnlocked?.expectedInvoiceYear || 0
    )
    onChange([...lockedRows, ...nextRows])
  }

  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 border-0 p-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!readOnly &&
        !dateOnly &&
        allowRowChanges &&
        targetNet != null &&
        Number(targetNet) > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-muted-foreground">Presets:</span>
            {PRESETS.map((p) => (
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

      <div
        className="overflow-hidden rounded-lg border bg-card/30"
        data-billing-editor="stacked"
      >
        <div className="divide-y">
          {rows.map((row, index) => {
            const key = keyFor(row, index)
            const open = expanded.includes(key)
            const id = `${prefix}-${index}`
            const problem = errors[index] || {}
            const phase = (row.id && phases?.[row.id]) || "planned"
            const rowLocked = isRowLocked(row)

            const pickedProduct = products.find(
              (p) => p.id === row.opportunityProductId
            )
            const productLabel = pickedProduct
              ? conciseProductLabel(pickedProduct, 60)
              : "Whole deal (flexible)"
            const lineLabel =
              lines.find((line) => line.id === row.quotationLineItemId)
                ?.description || "Whole quotation (flexible)"
            const effectiveAccountId = row.accountId || defaultOption
            const matchedAccount = accounts.find(
              (a) => a.id === effectiveAccountId
            )
            const accountLabel =
              matchedAccount?.label ?? matchedAccount?.name ?? fallbackAccountName

            return (
              <div
                key={key}
                className={cn(
                  "grid gap-2.5 px-3.5 py-3 transition-colors hover:bg-muted/15",
                  rowLocked && "bg-muted/20"
                )}
              >
                {/* Row 1: Line index + lock + Status on left; Details, Split, Remove on right */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center gap-1 rounded bg-muted/60 px-1 text-[11px] font-medium text-muted-foreground tabular-nums">
                      {index + 1}
                      {rowLocked ? (
                        <LockIcon
                          className="size-3 text-muted-foreground"
                          aria-label="Locked row"
                        />
                      ) : null}
                    </span>
                    {phases ? (
                      <StatusBadge
                        status={phase}
                        label={
                          MILESTONE_PHASE_OPTIONS.find(
                            (option) => option.value === phase
                          )?.label
                        }
                      />
                    ) : (
                      <StatusBadge status={row.status || "pending_invoicing"} />
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="h-7 w-7 text-muted-foreground"
                      aria-label={`${open ? "Hide" : "Show"} details for ${row.title || `row ${index + 1}`}`}
                      aria-controls={`${id}-details`}
                      aria-expanded={open}
                      onClick={() =>
                        setExpanded((ids) =>
                          open
                            ? ids.filter((value) => value !== key)
                            : [...ids, key]
                        )
                      }
                    >
                      <ChevronDownIcon
                        className={cn(
                          "size-4 transition-transform",
                          open && "rotate-180"
                        )}
                      />
                    </Button>
                    {!readOnly && !rowLocked && allowRowChanges ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground"
                          disabled={
                            !Number.isFinite(Number(row.amount)) ||
                            Math.round(Number(row.amount) * 100) < 2
                          }
                          aria-label={`Split row ${index + 1}`}
                          onClick={() => {
                            const cents = Math.round(Number(row.amount) * 100)
                            const first = Math.floor(cents / 2)
                            onChange(
                              rows.flatMap((item, i) =>
                                i === index
                                  ? [
                                      {
                                        ...item,
                                        amount: (first / 100).toFixed(2),
                                      },
                                      {
                                        ...item,
                                        id: undefined,
                                        title: `${item.title} — instalment 2`,
                                        amount: ((cents - first) / 100).toFixed(
                                          2
                                        ),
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          aria-label={`Remove row ${index + 1}`}
                          onClick={() => remove(index)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>

                {/* Row 2: Full-width Milestone title */}
                <div className="grid gap-1 sm:pl-7">
                  {readOnly ? (
                    <div className="flex min-h-7 items-center text-sm font-medium">
                      {row.id ? (
                        <Link
                          className="link font-medium"
                          href={`/payment-milestones/${row.id}`}
                        >
                          {row.title}
                        </Link>
                      ) : (
                        row.title
                      )}
                    </div>
                  ) : (
                    <Input
                      id={`${id}-title`}
                      data-schedule-field
                      disabled={rowLocked}
                      required
                      aria-label={`Billing row ${index + 1} title`}
                      aria-invalid={!!problem.title}
                      aria-describedby={
                        problem.title ? `${id}-title-error` : undefined
                      }
                      placeholder="Milestone title"
                      className="h-8 w-full text-xs font-medium"
                      value={row.title}
                      onChange={(e) =>
                        update(index, { title: e.target.value })
                      }
                    />
                  )}
                  {problem.title ? (
                    <p
                      id={`${id}-title-error`}
                      className="text-xs text-destructive"
                    >
                      {problem.title}
                    </p>
                  ) : null}
                </div>

                {/* Row 3: Compact schedule & context selectors on left; % + Amount on right */}
                <div className="flex flex-wrap items-end gap-x-2.5 gap-y-2 sm:pl-7">
                  {/* Expected invoice */}
                  <div className="grid shrink-0 gap-1">
                    <span className="text-[11px] text-muted-foreground">
                      Expected invoice
                    </span>
                    {readOnly ? (
                      <div className="flex h-8 items-center text-xs">
                        {row.expectedInvoiceMonth && row.expectedInvoiceYear
                          ? `${row.expectedInvoiceMonth} ${row.expectedInvoiceYear}`
                          : "Not set"}
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Select
                          value={row.expectedInvoiceMonth || null}
                          items={MONTH_ITEMS}
                          onValueChange={(value) =>
                            update(index, {
                              expectedInvoiceMonth: value || "",
                            })
                          }
                        >
                          <SelectTrigger
                            width="full"
                            id={`${id}-month`}
                            data-schedule-field
                            aria-required="true"
                            aria-invalid={!!problem.period}
                            aria-describedby={
                              problem.period ? `${id}-period-error` : undefined
                            }
                            aria-label={`Billing row ${index + 1} invoice month`}
                            className="h-8 w-32 text-xs"
                          >
                            <SelectValue placeholder="Month">
                              {row.expectedInvoiceMonth || "Month"}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            {BILLING_MONTHS.map((month) => (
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
                          aria-describedby={
                            problem.period ? `${id}-period-error` : undefined
                          }
                          type="number"
                          min="1900"
                          max="9999"
                          placeholder="YYYY"
                          className="h-8 w-20 text-xs tabular-nums"
                          value={row.expectedInvoiceYear || ""}
                          onChange={(e) =>
                            update(index, {
                              expectedInvoiceYear: Number(e.target.value),
                            })
                          }
                        />
                      </div>
                    )}
                    {problem.period ? (
                      <p
                        id={`${id}-period-error`}
                        className="text-xs text-destructive"
                      >
                        {problem.period}
                      </p>
                    ) : null}
                  </div>

                  {/* Product (optional) */}
                  {hasProducts ? (
                    <div className="grid min-w-[11rem] max-w-[16rem] flex-1 gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        Product (optional)
                      </span>
                      {readOnly ? (
                        <div
                          className="flex h-8 items-center text-xs text-muted-foreground"
                          title={pickedProduct?.description}
                        >
                          <span className="truncate">{productLabel}</span>
                        </div>
                      ) : (
                        <Select
                          disabled={disabled || dateOnly}
                          value={row.opportunityProductId || NONE_OPTION}
                          items={productItems}
                          onValueChange={(value) => {
                            const nextProductId =
                              value === NONE_OPTION ? null : value
                            const picked = products.find(
                              (p) => p.id === nextProductId
                            )
                            update(index, {
                              opportunityProductId: nextProductId,
                              ...(!rowLocked &&
                              picked?.accountId &&
                              !row.accountId
                                ? { accountId: picked.accountId }
                                : {}),
                            })
                          }}
                        >
                          <SelectTrigger
                            width="full"
                            aria-label={`Billing row ${index + 1} product`}
                            className="h-8 text-xs"
                          >
                            <SelectValue>{productLabel}</SelectValue>
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectItem value={NONE_OPTION}>
                              Whole deal (flexible)
                            </SelectItem>
                            {products.map((prod, i) => (
                              <SelectItem
                                key={prod.id}
                                value={prod.id}
                                title={prod.description}
                              >
                                <span className="line-clamp-2 whitespace-normal">
                                  {i + 1}. {conciseProductLabel(prod, 75)}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  ) : null}

                  {/* Quotation item */}
                  {showQuotationLines ? (
                    <div className="grid min-w-[11rem] max-w-[16rem] flex-1 gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        Quotation item
                      </span>
                      {readOnly ? (
                        <div className="flex h-8 items-center text-xs">
                          {quotationId ? (
                            <Link
                              className="link truncate"
                              href={`/quotations/${quotationId}`}
                            >
                              {lines.find(
                                (line) => line.id === row.quotationLineItemId
                              )?.description || "Whole quotation"}
                            </Link>
                          ) : (
                            <span className="truncate text-muted-foreground">
                              {lines.find(
                                (line) => line.id === row.quotationLineItemId
                              )?.description || "Whole quotation"}
                            </span>
                          )}
                        </div>
                      ) : (
                        <Select
                          disabled={rowLocked}
                          value={row.quotationLineItemId || NONE_OPTION}
                          items={lineItems}
                          onValueChange={(value) =>
                            update(index, {
                              quotationLineItemId:
                                value === NONE_OPTION ? null : value,
                            })
                          }
                        >
                          <SelectTrigger
                            width="full"
                            aria-label={`Billing row ${index + 1} quotation item`}
                            className="h-8 text-xs"
                          >
                            <SelectValue>{lineLabel}</SelectValue>
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectItem value={NONE_OPTION}>
                              Whole quotation (flexible)
                            </SelectItem>
                            {lines.map((line, i) => (
                              <SelectItem key={line.id} value={line.id}>
                                <span className="whitespace-normal">
                                  {i + 1}. {line.description}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  ) : null}

                  {/* Quotation */}
                  {showQuotations ? (
                    <div className="grid min-w-[10rem] max-w-[14rem] gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        Quotation
                      </span>
                      {readOnly ? (
                        <div className="flex h-8 items-center text-xs">
                          {row.quotationId ? (
                            <Link
                              className="link truncate"
                              href={`/quotations/${row.quotationId}`}
                            >
                              {formatQuotationOption(row.quotationId)}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">
                              Planned (unlinked)
                            </span>
                          )}
                        </div>
                      ) : (
                        <Select
                          disabled={rowLocked}
                          value={row.quotationId || NONE_OPTION}
                          items={quotationItems}
                          onValueChange={(value) =>
                            update(index, {
                              quotationId: value === NONE_OPTION ? null : value,
                            })
                          }
                        >
                          <SelectTrigger
                            width="full"
                            aria-label={`Billing row ${index + 1} quotation`}
                            className="h-8 text-xs"
                          >
                            <SelectValue>
                              {formatQuotationOption(row.quotationId)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectItem value={NONE_OPTION}>
                              Planned (unlinked)
                            </SelectItem>
                            {quotations.map((q) => (
                              <SelectItem key={q.id} value={q.id}>
                                {formatQuotationOption(q.id)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  ) : null}

                  {/* Subaccount */}
                  {hasAccounts ? (
                    <div className="grid min-w-[10rem] max-w-[14rem] gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        Subaccount
                      </span>
                      {readOnly ? (
                        <div className="flex h-8 items-center text-xs text-muted-foreground">
                          <span className="truncate">
                            {accounts.find((a) => a.id === row.accountId)
                              ?.name || fallbackAccountName}
                          </span>
                        </div>
                      ) : (
                        <Select
                          disabled={rowLocked}
                          value={row.accountId || defaultOption}
                          items={accountItems}
                          onValueChange={(value) =>
                            update(index, {
                              accountId: value === NONE_OPTION ? null : value,
                            })
                          }
                        >
                          <SelectTrigger
                            width="full"
                            aria-label={`Billing row ${index + 1} subaccount`}
                            className="h-8 text-xs"
                          >
                            <SelectValue>{accountLabel}</SelectValue>
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            {defaultOption === NONE_OPTION ? (
                              <SelectItem value={NONE_OPTION}>
                                {fallbackAccountName}
                              </SelectItem>
                            ) : null}
                            {accounts.map((acc) => (
                              <SelectItem key={acc.id} value={acc.id}>
                                {acc.label ?? acc.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  ) : null}

                  {/* Right-aligned Allocation group: % + Amount */}
                  <div className="ml-auto flex shrink-0 items-end gap-2">
                    {showPercent && !readOnly ? (
                      <div className="grid w-20 shrink-0 gap-1">
                        <span className="text-right text-[11px] text-muted-foreground">
                          %
                        </span>
                        <Input
                          disabled={rowLocked}
                          type="number"
                          step="0.01"
                          min="0"
                          max="100"
                          aria-label={`Billing row ${index + 1} percentage`}
                          className="h-8 text-right text-xs tabular-nums"
                          value={percentFromAmount(effectiveNet, row.amount)}
                          onChange={(e) => {
                            const pct = Number(e.target.value)
                            if (Number.isFinite(pct) && pct >= 0) {
                              update(index, {
                                amount: amountFromPercent(effectiveNet, pct),
                              })
                            }
                          }}
                        />
                      </div>
                    ) : null}

                    <div className="grid shrink-0 gap-1">
                      <span className="text-right text-[11px] text-muted-foreground">
                        Amount {currency ? `(${currency})` : ""}
                      </span>
                      {readOnly ? (
                        <div className="flex h-8 min-w-[7rem] items-center justify-end text-sm font-semibold tabular-nums">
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
                          aria-describedby={
                            problem.amount ? `${id}-amount-error` : undefined
                          }
                          type="number"
                          min="0.01"
                          step="0.01"
                          className="h-8 w-36 text-right text-xs font-semibold tabular-nums"
                          value={row.amount}
                          onChange={(e) =>
                            update(index, { amount: e.target.value })
                          }
                        />
                      )}
                      {problem.amount ? (
                        <p
                          id={`${id}-amount-error`}
                          className="text-right text-xs text-destructive"
                        >
                          {problem.amount}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* Expandable details drawer */}
                {open ? (
                  <div
                    id={`${id}-details`}
                    className="mt-0.5 grid gap-3 rounded-md border bg-muted/20 p-3 text-sm sm:ml-7 sm:grid-cols-3"
                  >
                    <div className="grid min-w-0 gap-2 sm:col-span-2">
                      <Label
                        htmlFor={
                          readOnly || rowLocked ? undefined : `${id}-remarks`
                        }
                      >
                        Remarks
                      </Label>
                      {readOnly || rowLocked ? (
                        <p className="whitespace-pre-wrap">
                          {row.description || "—"}
                        </p>
                      ) : (
                        <Textarea
                          id={`${id}-remarks`}
                          aria-label={`Billing row ${index + 1} remarks`}
                          maxLength={4000}
                          rows={2}
                          placeholder="Add remarks…"
                          value={row.description ?? ""}
                          onChange={(event) =>
                            update(index, { description: event.target.value })
                          }
                        />
                      )}
                    </div>
                    <div className="grid content-start gap-2">
                      <Label
                        htmlFor={
                          readOnly || rowLocked ? undefined : `${id}-due`
                        }
                      >
                        Payment due date
                      </Label>
                      {readOnly || rowLocked ? (
                        <p>{row.dueDate ? formatDate(row.dueDate) : "—"}</p>
                      ) : (
                        <Input
                          id={`${id}-due`}
                          aria-label={`Billing row ${index + 1} payment due date`}
                          type="date"
                          value={row.dueDate ?? ""}
                          onChange={(event) =>
                            update(index, {
                              dueDate: event.target.value || null,
                            })
                          }
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs sm:col-span-3">
                      <span className="text-muted-foreground">
                        {rowLocked
                          ? "This milestone has invoice history — only forecast month and year can change."
                          : ""}
                      </span>
                      <div className="flex flex-wrap gap-3">
                        {row.id ? (
                          <Link
                            className="link inline-flex items-center gap-1"
                            href={`/payment-milestones/${row.id}`}
                          >
                            Open milestone
                            <ExternalLinkIcon
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Link>
                        ) : null}
                        {row.quotationId || quotationId ? (
                          <Link
                            className="link inline-flex items-center gap-1"
                            href={`/quotations/${row.quotationId || quotationId}`}
                          >
                            Open quotation
                            <ExternalLinkIcon
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Link>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        {/* Unified footer bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/30 px-3.5 py-2.5 text-sm">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs text-muted-foreground tabular-nums">
              {rows.length} milestone{rows.length === 1 ? "" : "s"}
            </span>
            {!readOnly && !dateOnly && allowRowChanges ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  const remCents =
                    targetNet != null
                      ? Math.round(Number(targetNet) * 100) -
                        rows.reduce(
                          (sum, r) =>
                            sum + Math.round(Number(r.amount || 0) * 100),
                          0
                        )
                      : 0
                  onChange([
                    ...rows,
                    {
                      title: "",
                      amount:
                        remCents > 0 ? (remCents / 100).toFixed(2) : "",
                      expectedInvoiceMonth: "",
                      expectedInvoiceYear: 0,
                    },
                  ])
                  focusRow(rows.length)
                }}
              >
                <PlusIcon className="size-3.5" />
                Add milestone
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3 tabular-nums">
            {remainingCents != null ? (
              <span
                className={cn(
                  "text-xs",
                  remainingCents === 0
                    ? "text-muted-foreground"
                    : remainingCents > 0
                      ? "text-warning"
                      : "text-destructive"
                )}
              >
                {remainingCents === 0
                  ? "Fully allocated"
                  : remainingCents > 0
                    ? `Unallocated ${formatMoney(remainingCents / 100, currency)}`
                    : `Over by ${formatMoney(-remainingCents / 100, currency)}`}
              </span>
            ) : null}
            <span className="font-semibold">
              Total{currency ? ` (${currency})` : ""}{" "}
              <span className="ml-1 border-b-3 border-double border-foreground/60 pb-0.5">
                {formatAccounting(scheduledCents)}
              </span>
            </span>
          </div>
        </div>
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

      <MilestoneBalances
        rows={rows}
        products={products}
        accounts={accounts}
        currency={currency}
        fallbackAccountName={fallbackAccountName}
        defaultAccountId={defaultAccountId}
      />
    </fieldset>
  )
}
