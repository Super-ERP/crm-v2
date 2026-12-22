"use client"

import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { formatMoney } from "@/lib/format"
import { formatQuantity } from "@/lib/quotation-quantity"
import type { QuotationBomItemOption } from "@/app/(app)/quotations/actions"

export function QuotationBomSelector({
  funnelId,
  currency,
  taxInclusive,
  bomItems,
  selectedIds,
  editable,
  loading = false,
  error,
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
  error?: string
  onToggle?: (id: string, checked: boolean) => void
  onToggleAll?: (checked: boolean) => void
  /** Snapshot lines for read-only views (Won, pending, rejected, revised, historical quotes). */
  fallbackLines?: Array<{
    id: string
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

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle className="text-base">Line items (from BOM)</CardTitle>
        {funnelId ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={<Link href={`/funnel/${funnelId}?tab=products`} />}
          >
            Edit BOM
            <ArrowUpRight className="ml-1 size-3.5" />
          </Button>
        ) : null}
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
                  <th className="w-8 py-2 pr-2 pl-3 font-medium">#</th>
                  <th className="py-2 pr-2 font-medium">Item</th>
                  {fallbackHasSubaccounts ? <th className="py-2 pr-2 font-medium">Subaccount</th> : null}
                  <th className="w-16 py-2 pr-2 font-medium">UOM</th>
                  <th className="w-20 py-2 pr-2 text-right font-medium">Qty</th>
                  <th className="w-28 py-2 pr-2 text-right font-medium">
                    Unit price{taxInclusive ? " (incl. tax)" : ""}
                  </th>
                  {hasAnyDiscount ? (
                    <th className="w-28 py-2 pr-2 text-right font-medium">Discount</th>
                  ) : null}
                  <th className="w-28 py-2 pr-3 text-right font-medium">Amount (excl. tax)</th>
                </tr>
              </thead>
              <tbody>
                {fallbackLines!.map((line, i) => (
                  <tr key={line.id} className="border-b last:border-0 align-top">
                    <td className="py-2.5 pr-2 pl-3 text-muted-foreground tabular-nums">{i + 1}</td>
                    <td className="py-2.5 pr-2 whitespace-pre-wrap">{line.description}</td>
                    {fallbackHasSubaccounts ? (
                      <td className="py-2.5 pr-2 text-muted-foreground">{line.accountName || "—"}</td>
                    ) : null}
                    <td className="py-2.5 pr-2 text-muted-foreground">{line.uom || "—"}</td>
                    <td className="py-2.5 pr-2 text-right tabular-nums">{formatQuantity(line.quantity)}</td>
                    <td className="py-2.5 pr-2 text-right tabular-nums">{formatMoney(line.unitPrice, currency)}</td>
                    {hasAnyDiscount ? (
                      <td className="py-2.5 pr-2 text-right tabular-nums">{formatMoney(line.discountAmount, currency)}</td>
                    ) : null}
                    <td className="py-2.5 pr-3 text-right font-medium tabular-nums">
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
                    <th className="w-10 py-2 pl-3 pr-1">
                      <Checkbox
                        aria-label="Select all BOM items"
                        checked={allChecked}
                        indeterminate={someChecked && !allChecked}
                        onCheckedChange={(checked) => onToggleAll?.(checked === true)}
                      />
                    </th>
                  ) : null}
                  <th className="w-8 py-2 pr-2 pl-2 font-medium">#</th>
                  <th className="py-2 pr-2 font-medium">Item</th>
                  {hasSubaccounts ? <th className="py-2 pr-2 font-medium">Subaccount</th> : null}
                  <th className="w-16 py-2 pr-2 font-medium">UOM</th>
                  <th className="w-20 py-2 pr-2 text-right font-medium">Qty</th>
                  <th className="w-28 py-2 pr-2 text-right font-medium">
                    Unit price{taxInclusive ? " (incl. tax)" : ""}
                  </th>
                  {hasAnyDiscount ? (
                    <th className="w-28 py-2 pr-2 text-right font-medium">Discount</th>
                  ) : null}
                  <th className="w-28 py-2 pr-3 text-right font-medium">Amount (excl. tax)</th>
                </tr>
              </thead>
              <tbody>
                {(editable ? bomItems : visibleBomItems).map((item, i) => {
                  const isChecked = selectedSet.has(item.id)
                  const gross = Number(item.quantity) * Number(item.unitPrice)
                  const net = Math.max(0, gross - Number(item.discountAmount || 0))
                  return (
                    <tr
                      key={item.id}
                      className={`border-b last:border-0 align-top ${editable && !isChecked ? "opacity-55" : ""}`}
                    >
                      {showCheckboxes ? (
                        <td className="py-2.5 pl-3 pr-1">
                          <Checkbox
                            aria-label={`Include ${item.description}`}
                            checked={isChecked}
                            onCheckedChange={(checked) => onToggle?.(item.id, checked === true)}
                          />
                        </td>
                      ) : null}
                      <td className="py-2.5 pr-2 pl-2 text-muted-foreground tabular-nums">{i + 1}</td>
                      <td className="py-2.5 pr-2">
                        <div className="font-medium text-foreground whitespace-pre-wrap">{item.description}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          {item.productName && item.productName !== item.description ? (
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
                        <td className="py-2.5 pr-2 text-muted-foreground">{item.accountName || "—"}</td>
                      ) : null}
                      <td className="py-2.5 pr-2 text-muted-foreground">{item.uom || "—"}</td>
                      <td className="py-2.5 pr-2 text-right tabular-nums">{formatQuantity(item.quantity)}</td>
                      <td className="py-2.5 pr-2 text-right tabular-nums">
                        {formatMoney(item.unitPrice, currency)}
                      </td>
                      {hasAnyDiscount ? (
                        <td className="py-2.5 pr-2 text-right tabular-nums">
                          {Number(item.discountAmount || 0) > 0
                            ? formatMoney(item.discountAmount, currency)
                            : "—"}
                        </td>
                      ) : null}
                      <td className="py-2.5 pr-3 text-right font-medium tabular-nums">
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
