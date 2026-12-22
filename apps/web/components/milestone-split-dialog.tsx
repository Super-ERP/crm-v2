"use client"

import * as React from "react"
import { toast } from "sonner"
import { Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DIALOG_FORM_BODY_CLASS,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showActionError } from "@/lib/show-action-error"
import { formatMoney } from "@/lib/format"
import { BILLING_MONTHS } from "@/lib/billing-schedule"
import { cn } from "@/lib/utils"
import type { ActionResult } from "@/lib/action-result"

type Part = { title: string; amount: string; expectedInvoiceMonth?: string; expectedInvoiceYear?: number }

/**
 * Guided split: break the current single "full amount" milestone into N
 * parts. Amounts must sum EXACTLY to `targetAmount` — the submit button
 * stays disabled until they do (mirrors the server's own exact-sum check in
 * `splitFunnelMilestones`, so there's no round trip just to find out it's
 * off by a cent).
 */
export function MilestoneSplitDialog({
  open,
  onOpenChange,
  targetAmount,
  currency,
  onSplit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  targetAmount: number
  currency: string
  onSplit: (
    parts: Part[]
  ) => Promise<ActionResult<unknown>>
}) {
  const [pending, setPending] = React.useState(false)

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Split payment</DialogTitle>
          <DialogDescription>
            Break the {formatMoney(targetAmount, currency)} payment into parts.
            Amounts must add up exactly — nothing saves until they do.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted fresh each time the dialog opens, so its form state always
            starts clean without an effect-based reset. */}
        {open ? (
          <SplitForm
            targetAmount={targetAmount}
            currency={currency}
            pending={pending}
            setPending={setPending}
            onSplit={onSplit}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

const MONTH_ITEMS = BILLING_MONTHS.map((month) => ({ value: month, label: month }))

function SplitForm({
  targetAmount,
  currency,
  pending,
  setPending,
  onSplit,
  onOpenChange,
}: {
  targetAmount: number
  currency: string
  pending: boolean
  setPending: React.Dispatch<React.SetStateAction<boolean>>
  onSplit: (parts: Part[]) => Promise<ActionResult<unknown>>
  onOpenChange: (open: boolean) => void
}) {
  const formId = React.useId()
  const [parts, setParts] = React.useState<Part[]>([
    { title: "", amount: "" },
    { title: "", amount: "" },
  ])

  const sum = parts.reduce((n, p) => n + (Number(p.amount) || 0), 0)
  const remaining = targetAmount - sum
  const matches = Math.round(remaining * 100) === 0
  const targetCents = Math.round(targetAmount * 100)
  const allocatedCents = Math.round(sum * 100)
  const fillPct = targetCents > 0 ? Math.min(100, Math.max(0, Math.round((allocatedCents / targetCents) * 100))) : 0
  const isOver = Math.round(remaining * 100) < 0

  function updatePart(i: number, patch: Partial<Part>) {
    setParts((prev) => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)))
  }
  function addPart() {
    setParts((prev) => [...prev, { title: "", amount: "" }])
  }
  function removePart(i: number) {
    setParts((prev) => (prev.length > 2 ? prev.filter((_, idx) => idx !== i) : prev))
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!matches) return
    if (parts.some(p => !p.expectedInvoiceMonth || !p.expectedInvoiceYear)) { toast.error("Every part needs an expected invoice month and year"); return }
    if (parts.some((p) => !p.title.trim())) {
      toast.error("Every part needs a title")
      return
    }
    setPending(true)
    const res = await onSplit(
      parts.map((p) => ({ ...p, title: p.title.trim(), amount: p.amount || "0" }))
    )
    setPending(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Payment split")
    onOpenChange(false)
  }

  return (
    <>
      <form id={formId} onSubmit={onSubmit} className={DIALOG_FORM_BODY_CLASS}>
        <div className="grid gap-2">
          {parts.map((p, i) => (
            <div key={i} className="grid gap-2 rounded-lg border p-3">
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_8rem_auto] items-center gap-2">
                <Input
                  aria-label={`Part ${i + 1} title`}
                  value={p.title}
                  onChange={(e) => updatePart(i, { title: e.target.value })}
                  placeholder={`Part ${i + 1}`}
                  autoFocus={i === 0}
                />
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  aria-label={`Part ${i + 1} amount (${currency}, excluding tax)`}
                  value={p.amount}
                  onChange={(e) => updatePart(i, { amount: e.target.value })}
                  placeholder="0.00"
                  className="text-right tabular-nums"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={parts.length <= 2 || pending}
                  onClick={() => removePart(i)}
                  aria-label="Remove part"
                >
                  <Trash2 className="size-4 text-muted-foreground" />
                </Button>
              </div>
              <div className="grid min-w-0 grid-cols-2 gap-2">
                <Select
                  value={p.expectedInvoiceMonth || null}
                  onValueChange={(month) => updatePart(i, { expectedInvoiceMonth: month ?? "" })}
                  items={MONTH_ITEMS}
                >
                  <SelectTrigger width="full" aria-label={`Part ${i + 1} expected invoice month`}>
                    <SelectValue placeholder="Expected month" />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {MONTH_ITEMS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  aria-label={`Part ${i + 1} expected invoice year`}
                  type="number"
                  min="1900"
                  max="9999"
                  placeholder="Expected year"
                  value={p.expectedInvoiceYear ?? ""}
                  onChange={(e) => updatePart(i, { expectedInvoiceYear: Number(e.target.value) })}
                />
              </div>
            </div>
          ))}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={addPart}
          disabled={pending}
          className="justify-self-start"
        >
          <Plus className="size-4" />
          Add part
        </Button>
        <div data-split-diff-meter className="grid gap-1.5 pt-1">
          <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
            <div className="flex items-center gap-2 text-muted-foreground">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  matches ? "bg-success" : isOver ? "bg-destructive" : "bg-warning"
                )}
                aria-hidden
              />
              <span>Split</span>
              <span className="font-medium text-foreground">
                {formatMoney(sum, currency)}
              </span>
              <span>/ {formatMoney(targetAmount, currency)}</span>
            </div>
            <span
              className={cn(
                "font-medium",
                matches ? "text-success" : isOver ? "text-destructive" : "text-warning"
              )}
            >
              {matches
                ? "Matched"
                : isOver
                  ? `${formatMoney(Math.abs(remaining), currency)} over`
                  : `${formatMoney(remaining, currency)} remaining`}
            </span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
            <div
              className={cn(
                "h-full transition-[width] duration-200",
                matches ? "bg-success" : isOver ? "bg-destructive/80" : "bg-warning/75"
              )}
              style={{ width: `${fillPct}%` }}
            />
          </div>
        </div>
      </form>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" form={formId} disabled={!matches || pending}>
          {pending ? "Splitting…" : `Split into ${parts.length} parts`}
        </Button>
      </DialogFooter>
    </>
  )
}
