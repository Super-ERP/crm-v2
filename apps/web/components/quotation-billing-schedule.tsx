"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { PencilIcon, PlusIcon } from "lucide-react"
import { formatMoney } from "@/lib/format"
import {
  BILLING_MONTHS,
  validateBillingSchedule,
  quotationItemAllocations,
  billingRowsFromQuotationItems,
  milestonePresetRows,
  type BillingScheduleInput,
} from "@/lib/billing-schedule"
import {
  prepareQuotationBillingSchedule,
  saveFunnelBillingScheduleAction,
} from "@/app/(app)/payment-milestones/actions"
import { BillingScheduleEditor, type ScheduleErrors } from "./billing-schedule-editor"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import { Button } from "./ui/button"
import { MilestoneAllocation } from "./payment-milestone-table"

type ScheduleRow = BillingScheduleInput & {
  id?: string
  status?: string
  description?: string | null
  dueDate?: string | null
}

function draftRows(rows: ScheduleRow[]): ScheduleRow[] {
  return rows.map(row => ({ ...row }))
}

export function QuotationBillingSchedule({
  quotationId,
  funnelId,
  initial,
  lines = [],
  products = [],
  accounts = [],
  quotations = [],
  dealScopeMode = "synced",
  lockedIds = [],
  canManage,
  currency,
  netValue,
  dateOnly = false,
  fallbackAccountName = "Default customer",
}: {
  quotationId?: string
  funnelId?: string
  initial: ScheduleRow[]
  lines?: { id: string; description: string; lineSubtotal: string | null }[]
  products?: { id: string; description: string; accountId?: string | null; totalPrice: string }[]
  accounts?: { id: string; name: string; label?: string }[]
  quotations?: { id: string; quoteNumber: string; status: string; isPrimary?: boolean; realisationKind?: string | null }[]
  dealScopeMode?: "synced" | "independent"
  lockedIds?: string[]
  canManage: boolean
  currency: string
  netValue: string
  dateOnly?: boolean
  fallbackAccountName?: string
}) {
  const [editing, setEditing] = useState(false)
  const [rows, setRows] = useState<ScheduleRow[]>([])
  const [submitted, setSubmitted] = useState(false)
  const container = useRef<HTMLElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (editing) container.current?.querySelector<HTMLElement>('[data-schedule-field]:not(:disabled)')?.focus()
  }, [editing])
  const [error, setError] = useState("")
  const [pending, start] = useTransition()
  const router = useRouter()

  const effectiveLockedIds = lockedIds.length
    ? lockedIds
    : initial.filter(r => r.status === "invoiced").flatMap(r => (r.id ? [r.id] : []))
  const lockedZeroIds = new Set(
    initial
      .filter(r => r.id && effectiveLockedIds.includes(r.id) && Math.round(Number(r.amount || 0) * 100) === 0)
      .map(r => r.id!)
  )
  const allRowsLocked =
    dateOnly || (initial.length > 0 && initial.every(r => r.status === "invoiced" || (!!r.id && effectiveLockedIds.includes(r.id))))
  const hasLockedSubset = effectiveLockedIds.length > 0 && !allRowsLocked

  const displayed = editing ? rows : initial
  const scheduled = displayed.reduce((sum, row) => sum + Math.round(Number(row.amount || 0) * 100), 0) / 100
  const remaining = (Math.round(Number(netValue) * 100) - Math.round(scheduled * 100)) / 100

  const items = quotationItemAllocations(lines, netValue)
  const dirty = JSON.stringify(rows) !== JSON.stringify(draftRows(initial))
  const confirmDiscard = useUnsavedChanges(editing && dirty, pending)

  const fieldErrors: ScheduleErrors = {}
  if (submitted) {
    rows.forEach((row, index) => {
      const issues: ScheduleErrors[number] = {}
      if (!row.title.trim()) issues.title = `Row ${index + 1}: enter a milestone title.`
      const allowLockedZero = Boolean(row.id && lockedZeroIds.has(row.id))
      if (
        !Number.isFinite(Number(row.amount)) ||
        !/^\d+(\.\d{1,2})?$/.test(row.amount) ||
        (allowLockedZero ? Number(row.amount) < 0 : Number(row.amount) <= 0)
      ) {
        issues.amount = `Row ${index + 1}: enter a positive amount in cents.`
      }
      if (
        !(BILLING_MONTHS as readonly string[]).includes(row.expectedInvoiceMonth) ||
        !Number.isInteger(row.expectedInvoiceYear) ||
        row.expectedInvoiceYear < 1900 ||
        row.expectedInvoiceYear > 9999
      ) {
        issues.period = `Row ${index + 1}: select month and enter a valid year.`
      }
      if (Object.keys(issues).length) fieldErrors[index] = issues
    })
  }

  function finishEdit() {
    setEditing(false)
    setError("")
    setSubmitted(false)
    requestAnimationFrame(() => editButton.current?.focus())
  }

  function beginEdit() {
    if (initial.length) {
      setRows(draftRows(initial))
    } else if (products.length > 0) {
      setRows(
        products
          .filter(p => Number(p.totalPrice) > 0)
          .map(p => ({
            title: p.description,
            amount: Number(p.totalPrice).toFixed(2),
            opportunityProductId: p.id,
            accountId: p.accountId ?? null,
            expectedInvoiceMonth: "",
            expectedInvoiceYear: 0,
          }))
      )
    } else if (items.length > 0) {
      setRows(billingRowsFromQuotationItems(items))
    } else {
      setRows(milestonePresetRows(netValue, "100"))
    }
    setError("")
    setSubmitted(false)
    setEditing(true)
  }

  function save() {
    setError("")
    setSubmitted(true)
    const targetCents = Math.round(Number(netValue) * 100)
    try {
      validateBillingSchedule(rows, {
        allowEmpty: targetCents === 0 && effectiveLockedIds.length === 0,
        lockedZeroIds,
      })
      if (remaining !== 0) {
        throw new Error(
          `Milestones must equal ${dealScopeMode === "independent" ? "the Deal Scope total" : "the quotation net"}. ${formatMoney(Math.abs(remaining), currency)} is ${
            remaining > 0 ? "still unallocated" : "over allocated"
          }.`
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the milestones.")
      requestAnimationFrame(() => container.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    start(async () => {
      const result = funnelId
        ? await saveFunnelBillingScheduleAction(funnelId, rows)
        : await prepareQuotationBillingSchedule(quotationId!, rows)
      if (!result.ok) {
        setError(result.error || "Could not save the payment milestones.")
        return
      }
      finishEdit()
      toast.success("Payment milestones saved")
      router.refresh()
    })
  }

  const canCreatePlan = initial.length > 0 || Number(netValue) > 0

  return (
    <section
      ref={container}
      className="grid gap-3 rounded-lg border bg-card p-4 sm:p-5"
      aria-labelledby="quotation-milestones-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h2 id="quotation-milestones-heading" className="font-semibold">
            Payment Milestones
          </h2>
        </div>
        {canManage && !editing ? (
          <Button
            disabled={!canCreatePlan}
            ref={editButton}
            variant="outline"
            onClick={beginEdit}
          >
            {initial.length ? <PencilIcon /> : <PlusIcon />}
            {initial.length ? "Edit payment plan" : "Create payment plan"}
          </Button>
        ) : null}
        {editing ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{dirty ? "Unsaved changes" : "No changes"}</span>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                if (confirmDiscard()) finishEdit()
              }}
            >
              Cancel
            </Button>
            <Button disabled={pending || !dirty || remaining !== 0} onClick={save}>
              {pending ? "Saving…" : "Save payment plan"}
            </Button>
          </div>
        ) : null}
      </div>

      <MilestoneAllocation
        total={netValue}
        scheduled={scheduled}
        currency={currency}
        totalLabel={dealScopeMode === "independent" ? "Deal Scope total" : "Quotation net"}
      />
      {!editing && initial.length > 0 && remaining !== 0 ? (
        <p
          role="status"
          className="rounded-md border border-amber-300/60 bg-amber-50/70 px-3 py-2 text-sm text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {remaining > 0
            ? `Payment milestones are short by ${formatMoney(remaining, currency)} against ${dealScopeMode === "independent" ? "Deal Scope" : "the quotation net"}. Edit the payment plan to allocate the difference.`
            : `Payment milestones exceed ${dealScopeMode === "independent" ? "Deal Scope" : "the quotation net"} by ${formatMoney(Math.abs(remaining), currency)}. Edit the payment plan or unlock Deal Scope to align.`}
        </p>
      ) : null}
      {editing && remaining !== 0 ? (
        <p role="status" className="text-sm text-warning">
          {remaining > 0 ? "Allocate the remaining amount to save." : "Reduce the allocation to save."}
        </p>
      ) : null}
      {allRowsLocked ? (
        <p className="text-sm text-muted-foreground">
          Invoice history is preserved. Only forecast month and year can be corrected.
        </p>
      ) : hasLockedSubset ? (
        <p className="text-sm text-muted-foreground">
          Locked rows (invoiced or with finance history) only allow forecast month and year changes. Pending rows remain flexible.
        </p>
      ) : null}

      {displayed.length || editing ? (
        <>
          <BillingScheduleEditor
            quotationId={quotationId}
            currency={currency}
            rows={displayed}
            onChange={next => {
              setRows(next)
              setError("")
            }}
            lines={items}
            products={products}
            accounts={accounts}
            quotations={quotations}
            dealScopeMode={dealScopeMode}
            lockedIds={effectiveLockedIds}
            targetNet={netValue}
            disabled={pending}
            dateOnly={dateOnly}
            readOnly={!editing}
            errors={fieldErrors}
            fallbackAccountName={fallbackAccountName}
          />
          {editing && Object.keys(fieldErrors).length ? (
            <p role="alert" className="text-sm text-destructive">
              Correct the highlighted billing rows before saving.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </>
      ) : (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No payment milestones yet. Create a plan for this quotation.
        </p>
      )}
    </section>
  )
}
