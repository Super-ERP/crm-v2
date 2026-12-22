"use client"

import Link from "next/link"
import { AlertTriangle, ArrowUpRight, Lock } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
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
        </div>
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
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}

        {showOutdatedBanner ? (
          <div
            data-bom-tally-banner="outdated"
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              <p className="text-foreground">
                Snapshot frozen before BOM update · Current Funnel BOM is{" "}
                <strong className="font-semibold tabular-nums">
                  {formatMoney(bomTotalCents / 100, currency)}
                </strong>{" "}
                ({bomItems.length} item{bomItems.length === 1 ? "" : "s"}).
              </p>
            </div>
          </div>
        ) : showMismatchBanner ? (
          <div
            data-bom-tally-banner="mismatch"
            className="grid gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
                <span>Does not match full Funnel BOM</span>
              </div>
              {canCreateQuote && funnelId ? (
                <Link
                  href={`/quotations/new?funnelId=${funnelId}`}
                  className="font-medium text-primary hover:underline"
                >
                  Quote remaining BOM →
                </Link>
              ) : null}
            </div>
            <p className="text-muted-foreground">
              This quotation covers{" "}
              <strong className="font-medium text-foreground tabular-nums">
                {fallbackLines!.length} of {bomItems.length}
              </strong>{" "}
              BOM item{bomItems.length === 1 ? "" : "s"} (
              <span className="font-medium text-foreground tabular-nums">
                {formatMoney(fallbackTotalCents / 100, currency)}
              </span>{" "}
              of{" "}
              <span className="font-medium text-foreground tabular-nums">
                {formatMoney(bomTotalCents / 100, currency)}
              </span>
              ).
            </p>
            {missingBomItems.length > 0 ? (
              <p className="text-muted-foreground">
                Not included:{" "}
                {missingBomItems
                  .slice(0, 3)
                  .map(
                    (item) =>
                      `${conciseProductLabel({ productName: item.productName, description: item.description })} · ${formatMoney(item.totalPrice, currency)}`
                  )
                  .join(", ")}
                {missingBomItems.length > 3 ? ` +${missingBomItems.length - 3} more` : ""}
              </p>
            ) : null}
          </div>
        ) : showPartialDraftBanner ? (
          <div
            data-bom-tally-banner="partial"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span>
                Partial BOM selected ·{" "}
                <strong className="font-semibold tabular-nums">
                  {selectedIds.length} of {bomItems.length}
                </strong>{" "}
                item{bomItems.length === 1 ? "" : "s"} (
                <span className="tabular-nums">
                  {formatMoney(selectedTotalCents / 100, currency)}
                </span>{" "}
                of{" "}
                <span className="tabular-nums">
                  {formatMoney(bomTotalCents / 100, currency)}
                </span>
                ).
              </span>
            </div>
            {editable && onToggleAll ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => onToggleAll(true)}
              >
                Select all
              </Button>
            ) : null}
          </div>
        ) : null}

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
