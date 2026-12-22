"use client"

import Link from "next/link"
import { ArrowUpRight, Lock } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { QuotationDescriptionEditor } from "@/components/quotation-description"
import { QuotationDescription } from "@/components/quotation-description-view"
import { conciseProductLabel } from "@/lib/billing-schedule"
import { formatMoney } from "@/lib/format"
import { formatQuantity } from "@/lib/quotation-quantity"
import type { QuotationBomItemOption } from "@/app/(app)/quotations/actions"

function toCents(value: string | number | null | undefined): number {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

export function QuotationBomSelector({
  funnelId,
  currency,
  taxInclusive,
  bomItems,
  selectedIds,
  editable,
  loading = false,
  frozen = false,
  bomOutdated = false,
  canCreateQuote = false,
  error,
  descriptionOverrides,
  onDescriptionChange,
  onToggle,
  onToggleAll,
  fallbackLines,
}: {
  funnelId?: string | null
  currency: string
  taxInclusive?: boolean
  bomItems: QuotationBomItemOption[]
  selectedIds: string[]
  editable: boolean
  loading?: boolean
  frozen?: boolean
  bomOutdated?: boolean
  canCreateQuote?: boolean
  error?: string
  descriptionOverrides?: Record<string, string>
  onDescriptionChange?: (bomId: string, description: string) => void
  onToggle?: (id: string, checked: boolean) => void
  onToggleAll?: (checked: boolean) => void
  /** Snapshot lines for read-only views (Won, pending, rejected, revised, historical quotes). */
  fallbackLines?: Array<{
    id: string
    opportunityProductId?: string | null
    accountName?: string | null
    description: string
    uom: string | null
    quantity: string
    unitPrice: string
    discountAmount: string
    lineSubtotal: string
  }>
}) {
  const showCheckboxes = editable && bomItems.length > 0
  const selectedSet = new Set(selectedIds)
  const allChecked = bomItems.length > 0 && bomItems.every((item) => selectedSet.has(item.id))
  const someChecked = bomItems.some((item) => selectedSet.has(item.id))
  const hasSubaccounts = bomItems.some((item) => Boolean(item.accountName))
  const fallbackHasSubaccounts = (fallbackLines ?? []).some((line) => Boolean(line.accountName))

  const visibleBomItems = editable
    ? bomItems
    : bomItems.filter((item) => selectedSet.has(item.id))

  const useFallback = !editable && (fallbackLines?.length ?? 0) > 0
  const hasAnyDiscount = (useFallback ? fallbackLines! : (editable ? bomItems : visibleBomItems)).some(
    (item) => Number(item.discountAmount || 0) > 0
  )

  const bomTotalCents = bomItems.reduce((sum, item) => sum + toCents(item.totalPrice), 0)
  const fallbackTotalCents = (fallbackLines ?? []).reduce(
    (sum, line) => sum + toCents(line.lineSubtotal),
    0
  )
  const fallbackLinkedIds = new Set(
    (fallbackLines ?? [])
      .map((line) => line.opportunityProductId)
      .filter((v): v is string => Boolean(v))
  )
  const missingBomItems =
    useFallback && bomItems.length > 0
      ? bomItems.filter((item) => !fallbackLinkedIds.has(item.id))
      : []
  const showOutdatedBanner = useFallback && bomItems.length > 0 && bomOutdated
  const showMismatchBanner =
    useFallback &&
    bomItems.length > 0 &&
    !bomOutdated &&
    (missingBomItems.length > 0 || fallbackTotalCents !== bomTotalCents)
  const selectedTotalCents = bomItems
    .filter((item) => selectedSet.has(item.id))
    .reduce((sum, item) => sum + toCents(item.totalPrice), 0)
  const showPartialDraftBanner =
    !useFallback && !frozen && bomItems.length > 0 && selectedIds.length < bomItems.length
  const coveredCount = showMismatchBanner ? fallbackLines!.length : selectedIds.length
  const coveredTotalCents = showMismatchBanner ? fallbackTotalCents : selectedTotalCents
  const fillPct = bomItems.length > 0 ? Math.min(100, Math.round((coveredCount / bomItems.length) * 100)) : 0
  const uncheckedBomItems = showPartialDraftBanner ? bomItems.filter((item) => !selectedSet.has(item.id)) : []

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">
            {frozen ? "Line items" : "Line items (from BOM)"}
          </CardTitle>
          {frozen ? (
            <Badge
              variant="outline"
              className="h-5 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground"
            >
              <Lock className="size-2.5" aria-hidden />
              Frozen snapshot
            </Badge>
          ) : null}
          {showOutdatedBanner ? (
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-bom-tally-hint="outdated"
                    className="inline-flex h-5 items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                    BOM updated
                  </button>
                }
              />
              <PopoverContent align="start" className="grid w-72 gap-2 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">Current Funnel BOM</span>
                  <span className="tabular-nums font-medium text-foreground">
                    {formatMoney(bomTotalCents / 100, currency)}
                  </span>
                </div>
                <p className="text-muted-foreground">
                  Snapshot frozen before update · {bomItems.length} item{bomItems.length === 1 ? "" : "s"} now on Funnel BOM.
                </p>
              </PopoverContent>
            </Popover>
          ) : showMismatchBanner || showPartialDraftBanner ? (
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-bom-tally-hint={showMismatchBanner ? "mismatch" : "partial"}
                    className="inline-flex h-5 items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2 text-[11px] font-medium tabular-nums text-foreground transition-colors hover:bg-secondary"
                  >
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                    <span>{coveredCount}/{bomItems.length} BOM</span>
                    <span className="h-1 w-9 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <span
                        className="block h-full rounded-full bg-warning"
                        style={{ width: `${fillPct}%` }}
                      />
                    </span>
                  </button>
                }
              />
              <PopoverContent align="start" className="grid w-80 gap-2.5 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {coveredCount} of {bomItems.length} BOM items
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {formatMoney(coveredTotalCents / 100, currency)} / {formatMoney(bomTotalCents / 100, currency)}
                  </span>
                </div>
                {(showMismatchBanner ? missingBomItems : uncheckedBomItems).length > 0 ? (
                  <div className="grid gap-1.5 border-t pt-2">
                    <span className="text-[11px] text-muted-foreground">Not included</span>
                    <ul className="grid gap-1">
                      {(showMismatchBanner ? missingBomItems : uncheckedBomItems).slice(0, 5).map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-2">
                          <span className="truncate text-foreground">
                            {conciseProductLabel({ productName: item.productName, description: item.description })}
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {formatMoney(item.totalPrice, currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {(showMismatchBanner ? missingBomItems : uncheckedBomItems).length > 5 ? (
                      <span className="text-[11px] text-muted-foreground">
                        +{(showMismatchBanner ? missingBomItems : uncheckedBomItems).length - 5} more
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {showMismatchBanner && canCreateQuote && funnelId ? (
                  <div className="border-t pt-2">
                    <Link
                      href={`/quotations/new?funnelId=${funnelId}`}
                      className="font-medium text-primary hover:underline"
                    >
                      Quote remaining BOM →
                    </Link>
                  </div>
                ) : showPartialDraftBanner && editable && onToggleAll ? (
                  <div className="flex justify-end border-t pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => onToggleAll(true)}
                    >
                      Select all
                    </Button>
                  </div>
                ) : null}
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showMismatchBanner && canCreateQuote && funnelId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              nativeButton={false}
              render={<Link href={`/quotations/new?funnelId=${funnelId}`} />}
            >
              Quote remaining →
            </Button>
          ) : showPartialDraftBanner && editable && onToggleAll ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => onToggleAll(true)}
            >
              Select all
            </Button>
          ) : null}
          {funnelId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              nativeButton={false}
              render={<Link href={`/funnel/${funnelId}?tab=products`} />}
            >
              {frozen ? "View Funnel BOM" : "Edit BOM"}
              <ArrowUpRight className="ml-1 size-3.5" />
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading BOM items…</p>
        ) : !funnelId ? (
          <p className="text-sm text-muted-foreground">
            Select a Funnel to load its BOM items.
          </p>
        ) : editable && bomItems.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-4 text-sm">
            <p className="font-medium text-foreground">No BOM items on this Funnel yet.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`/funnel/${funnelId}?tab=products`} />}
            >
              Open Funnel BOM
              <ArrowUpRight className="ml-1 size-3.5" />
            </Button>
          </div>
        ) : useFallback ? (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <th className="w-10 py-3 pl-4 pr-2 font-medium">#</th>
                  <th className="min-w-[18rem] px-3.5 py-3 font-medium">Item</th>
                  {fallbackHasSubaccounts ? <th className="whitespace-nowrap px-3.5 py-3 font-medium">Subaccount</th> : null}
                  <th className="whitespace-nowrap px-3.5 py-3 font-medium">UOM</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Qty</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-medium">
                    Unit price{taxInclusive ? " (incl. tax)" : ""}
                  </th>
                  {hasAnyDiscount ? (
                    <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Discount</th>
                  ) : null}
                  <th className="whitespace-nowrap py-3 pl-4 pr-4 text-right font-medium">Amount (excl. tax)</th>
                </tr>
              </thead>
              <tbody>
                {fallbackLines!.map((line, i) => (
                  <tr key={line.id} className="border-b last:border-0 align-top transition-colors hover:bg-muted/20">
                    <td className="py-3.5 pl-4 pr-2 text-muted-foreground tabular-nums">{i + 1}</td>
                    <td className="min-w-[18rem] px-3.5 py-3.5">
                      <QuotationDescription value={line.description} className="text-sm leading-relaxed" />
                    </td>
                    {fallbackHasSubaccounts ? (
                      <td className="whitespace-nowrap px-3.5 py-3.5 text-muted-foreground">{line.accountName || "—"}</td>
                    ) : null}
                    <td className="whitespace-nowrap px-3.5 py-3.5 text-muted-foreground">{line.uom || "—"}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">{formatQuantity(line.quantity)}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">{formatMoney(line.unitPrice, currency)}</td>
                    {hasAnyDiscount ? (
                      <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                        {Number(line.discountAmount || 0) > 0
                          ? formatMoney(line.discountAmount, currency)
                          : "—"}
                      </td>
                    ) : null}
                    <td className="whitespace-nowrap py-3.5 pl-4 pr-4 text-right font-medium tabular-nums">
                      {formatMoney(line.lineSubtotal, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  {showCheckboxes ? (
                    <th className="w-11 py-3 pl-4 pr-2">
                      <Checkbox
                        aria-label="Select all BOM items"
                        checked={allChecked}
                        indeterminate={someChecked && !allChecked}
                        onCheckedChange={(checked) => onToggleAll?.(checked === true)}
                      />
                    </th>
                  ) : null}
                  <th className={showCheckboxes ? "w-10 py-3 pl-2 pr-2 font-medium" : "w-10 py-3 pl-4 pr-2 font-medium"}>#</th>
                  <th className="min-w-[18rem] px-3.5 py-3 font-medium">Item</th>
                  {hasSubaccounts ? <th className="whitespace-nowrap px-3.5 py-3 font-medium">Subaccount</th> : null}
                  <th className="whitespace-nowrap px-3.5 py-3 font-medium">UOM</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Qty</th>
                  <th className="whitespace-nowrap px-4 py-3 text-right font-medium">
                    Unit price{taxInclusive ? " (incl. tax)" : ""}
                  </th>
                  {hasAnyDiscount ? (
                    <th className="whitespace-nowrap px-4 py-3 text-right font-medium">Discount</th>
                  ) : null}
                  <th className="whitespace-nowrap py-3 pl-4 pr-4 text-right font-medium">Amount (excl. tax)</th>
                </tr>
              </thead>
              <tbody>
                {(editable ? bomItems : visibleBomItems).map((item, i) => {
                  const isChecked = selectedSet.has(item.id)
                  const gross = Number(item.quantity) * Number(item.unitPrice)
                  const net = Math.max(0, gross - Number(item.discountAmount || 0))
                  const effectiveDescription = descriptionOverrides?.[item.id] ?? item.description
                  const canEditDescription =
                    editable && isChecked && Boolean(onDescriptionChange) && !item.wonQuoteNumber
                  return (
                    <tr
                      key={item.id}
                      className={`border-b last:border-0 align-top transition-colors hover:bg-muted/20 ${editable && !isChecked ? "opacity-55" : ""}`}
                    >
                      {showCheckboxes ? (
                        <td className="py-3.5 pl-4 pr-2">
                          <Checkbox
                            aria-label={`Include ${conciseProductLabel({ productName: item.productName, description: effectiveDescription })}`}
                            checked={isChecked}
                            onCheckedChange={(checked) => onToggle?.(item.id, checked === true)}
                          />
                        </td>
                      ) : null}
                      <td className={showCheckboxes ? "py-3.5 pl-2 pr-2 text-muted-foreground tabular-nums" : "py-3.5 pl-4 pr-2 text-muted-foreground tabular-nums"}>{i + 1}</td>
                      <td className="min-w-[18rem] px-3.5 py-3.5">
                        {canEditDescription ? (
                          <div className="min-w-[18rem]">
                            <QuotationDescriptionEditor
                              value={effectiveDescription}
                              onChange={(next) => onDescriptionChange?.(item.id, next)}
                              label={`Description for item ${i + 1}`}
                              defaultExpanded={false}
                              placeholder="Item title & details (supports Markdown)…"
                            />
                          </div>
                        ) : (
                          <QuotationDescription value={effectiveDescription} className="text-sm font-medium leading-relaxed text-foreground" />
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {item.productName && item.productName !== effectiveDescription ? (
                            <span className="text-xs text-muted-foreground">{item.productName}</span>
                          ) : null}
                          {editable && item.wonQuoteNumber ? (
                            <Badge variant="secondary" className="text-[10px]">
                              Won · {item.wonQuoteNumber}
                            </Badge>
                          ) : null}
                        </div>
                      </td>
                      {hasSubaccounts ? (
                        <td className="whitespace-nowrap px-3.5 py-3.5 text-muted-foreground">{item.accountName || "—"}</td>
                      ) : null}
                      <td className="whitespace-nowrap px-3.5 py-3.5 text-muted-foreground">{item.uom || "—"}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">{formatQuantity(item.quantity)}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                        {formatMoney(item.unitPrice, currency)}
                      </td>
                      {hasAnyDiscount ? (
                        <td className="whitespace-nowrap px-4 py-3.5 text-right tabular-nums">
                          {Number(item.discountAmount || 0) > 0
                            ? formatMoney(item.discountAmount, currency)
                            : "—"}
                        </td>
                      ) : null}
                      <td className="whitespace-nowrap py-3.5 pl-4 pr-4 text-right font-medium tabular-nums">
                        {formatMoney(item.totalPrice || net.toFixed(2), currency)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
