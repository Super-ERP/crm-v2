"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Plus, Trash2, Pencil, Save, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatAccounting } from "@/lib/format"
import { conciseProductLabel } from "@/lib/billing-schedule"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { showActionError } from "@/lib/show-action-error"
import type { ProductOption } from "@/lib/lookups"
type ProjectNatureOption = { code: string; name: string }
import type { ActionResult } from "@/lib/action-result"
import type {
  FunnelProductRow,
  FunnelProductInput,
  SaveFunnelProductsResult,
} from "@/server/services/funnel-products"

type EditableProductRow = {
  localKey: string
  id?: string
  accountId: string
  productId: string
  projectNatureCode: string
  description: string
  uom: string
  quantity: string
  unitPrice: string
  discount: string
  totalPrice: string
  quoteNumber?: string | null
  manualTotal?: boolean
}

function toCents(val: string | number | null | undefined): number {
  const n = Number(val ?? 0)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

function formatCents(cents: number): string {
  return (cents / 100).toFixed(2)
}

function computeRowNet(qty: string, price: string, discount: string): string {
  const q = Number(qty)
  const p = Number(price)
  const d = Number(discount || 0)
  if (!Number.isFinite(q) || !Number.isFinite(p) || !Number.isFinite(d)) return "0.00"
  return formatCents(Math.max(0, Math.round((q * p - d) * 100)))
}

function effectiveRowDiscountCents(
  row: { quantity: string; unitPrice: string; discount?: string | null; totalPrice: string },
  unitPriceTaxInclusive: boolean
): number {
  const stored = toCents(row.discount)
  if (stored > 0) return stored
  if (unitPriceTaxInclusive) return 0
  const gross = Math.round(Number(row.quantity) * Number(row.unitPrice) * 100)
  const net = toCents(row.totalPrice)
  return Math.max(0, gross - net)
}

function toDraftRows(rows: FunnelProductRow[], unitPriceTaxInclusive = false): EditableProductRow[] {
  return rows.map((r, i) => {
    const discCents = effectiveRowDiscountCents(r, unitPriceTaxInclusive)
    const discountStr = formatCents(discCents)
    return {
      localKey: r.id || `row-${i}`,
      id: r.id,
      accountId: r.accountId ?? "",
      productId: r.productId ?? "",
      projectNatureCode: r.projectNatureCode ?? "",
      description: r.description,
      uom: r.uom ?? "",
      quantity: Number(r.quantity).toString(),
      unitPrice: Number(r.unitPrice).toFixed(2),
      discount: discountStr,
      totalPrice: Number(r.totalPrice).toFixed(2),
      quoteNumber: r.quoteNumber,
      manualTotal:
        toCents(r.totalPrice) !==
        Math.max(0, Math.round((Number(r.quantity) * Number(r.unitPrice)) * 100) - discCents),
    }
  })
}

export function FunnelProductsPanel({
  funnelId,
  initialRows,
  links,
  currency,
  canEdit,
  unitPriceTaxInclusive = false,
  catalogProducts,
  projectNatures = [],
  accountFamily = [],
  initialEditing = false,
  onSave,
}: {
  funnelId: string
  initialRows: FunnelProductRow[]
  /** Related records this viewer can open. */
  links?: LinkAccess
  currency: string
  canEdit: boolean
  /** Rows synced from a tax-inclusive quotation keep its unit prices; net amounts stay excl. tax. */
  unitPriceTaxInclusive?: boolean
  catalogProducts: ProductOption[]
  projectNatures?: ProjectNatureOption[]
  accountFamily?: { id: string; name: string; label?: string }[]
  /** Optional initial edit mode (e.g. when launched from a missing BOM readiness chip). */
  initialEditing?: boolean
  onSave: (
    funnelId: string,
    rows: FunnelProductInput[]
  ) => Promise<ActionResult<SaveFunnelProductsResult>>
}) {
  const router = useRouter()
  const [editing, setEditing] = React.useState(initialEditing && canEdit)
  const [saving, setSaving] = React.useState(false)
  const [savedRows, setSavedRows] = React.useState<FunnelProductRow[]>(initialRows)
  const [prevInitial, setPrevInitial] = React.useState<FunnelProductRow[]>(initialRows)
  const [draft, setDraft] = React.useState<EditableProductRow[]>(() =>
    toDraftRows(initialRows, unitPriceTaxInclusive)
  )

  if (prevInitial !== initialRows) {
    setPrevInitial(initialRows)
    setSavedRows(initialRows)
    if (!editing) setDraft(toDraftRows(initialRows, unitPriceTaxInclusive))
  }

  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => new Set())
  const unitPriceLabel = unitPriceTaxInclusive ? "Unit price (incl. tax)" : "Unit price"
  const hasSubaccounts = accountFamily.length > 1
  const activeRows = editing ? draft : toDraftRows(savedRows, unitPriceTaxInclusive)
  const totalCents = activeRows.reduce((acc, r) => acc + toCents(r.totalPrice), 0)

  const distinctQuotes = new Set(savedRows.map((r) => r.quotationId ?? r.quoteNumber).filter(Boolean))
  const showRowQuoteBadge = distinctQuotes.size > 1
  const hasAnyDiscount = savedRows.some((r) => effectiveRowDiscountCents(r, unitPriceTaxInclusive) > 0)
  const totalDiscountCents = savedRows.reduce(
    (sum, r) => sum + effectiveRowDiscountCents(r, unitPriceTaxInclusive),
    0
  )
  const draftDiscountCents = draft.reduce((sum, r) => sum + toCents(r.discount), 0)
  const draftSubtotalCents = draft.reduce(
    (sum, r) => sum + Math.max(0, Math.round(Number(r.quantity || 0) * Number(r.unitPrice || 0) * 100)),
    0
  )

  function addRow() {
    setDraft((prev) => [
      ...prev,
      {
        localKey: `new-${Date.now()}-${prev.length}`,
        accountId: "",
        productId: "",
        projectNatureCode: "",
        description: "",
        uom: "",
        quantity: "1",
        unitPrice: "0.00",
        discount: "0.00",
        totalPrice: "0.00",
      },
    ])
  }

  function updateRow(index: number, patch: Partial<EditableProductRow>) {
    setDraft((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row
        const next = { ...row, ...patch, manualTotal: false }
        if ("quantity" in patch || "unitPrice" in patch || "discount" in patch) {
          next.totalPrice = computeRowNet(next.quantity, next.unitPrice, next.discount)
        }
        return next
      })
    )
  }

  function selectProduct(index: number, productId: string) {
    const product = catalogProducts.find((p) => p.id === productId)
    if (!product) {
      updateRow(index, { productId: "" })
      return
    }
    setDraft((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row
        const unitPrice = Number(product.standardPrice).toFixed(2)
        const uom = product.uom ?? ""
        const description = row.description.trim() || product.name
        const nextTotal = computeRowNet(row.quantity, unitPrice, row.discount)
        return {
          ...row,
          productId,
          description,
          uom,
          unitPrice,
          totalPrice: nextTotal,
          manualTotal: false,
        }
      })
    )
  }

  async function handleSave() {
    if (draft.some((r) => !r.description.trim())) {
      toast.error("Every product row needs a description.")
      return
    }
    setSaving(true)
    const res = await onSave(
      funnelId,
      draft.map((r) => ({
        id: r.id,
        accountId: r.accountId || null,
        productId: r.productId || null,
        projectNatureCode: r.projectNatureCode || null,
        description: r.description.trim(),
        uom: r.uom.trim() || null,
        quantity: r.quantity || "1",
        unitPrice: r.unitPrice || "0",
        discount: r.discount || "0",
        totalPrice: r.totalPrice || "0.00",
      }))
    )
    setSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setSavedRows(res.data.rows)
    setDraft(toDraftRows(res.data.rows, unitPriceTaxInclusive))
    setEditing(false)
    const triggered = res.data.triggeredQuotations
    if (triggered.length === 1) {
      const q = triggered[0]
      toast.success(`BOM saved · Draft ${q.quoteNumber} ready for approval`, {
        action: {
          label: "Open",
          onClick: () => router.push(`/quotations/${q.id}`),
        },
      })
    } else if (triggered.length > 1) {
      toast.success(
        `BOM saved · ${triggered.length} draft quotations ready for approval`,
        {
          description: triggered.map((q) => q.quoteNumber).join(", "),
        }
      )
    } else {
      toast.success("BOM saved")
    }
  }

  return (
    <div className="grid gap-3">
      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {editing ? (
            <>
              <Button type="button" size="sm" variant="outline" onClick={addRow} disabled={saving}>
                <Plus className="size-4" />
                Add product
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDraft(toDraftRows(savedRows, unitPriceTaxInclusive))
                  setEditing(false)
                }}
                disabled={saving}
              >
                <X className="size-4" />
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleSave}
                disabled={saving}
              >
                <Save className="size-4" />
                {saving ? "Saving…" : "Save list"}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(toDraftRows(savedRows, unitPriceTaxInclusive))
                setEditing(true)
              }}
            >
              <Pencil className="size-4" />
              {savedRows.length ? "Edit list" : "Add products"}
            </Button>
          )}
        </div>
      ) : null}

      {activeRows.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No products in this BOM yet. Add products here to build quotations.
        </p>
      ) : editing ? (
        <div className="grid gap-2.5" data-bom-editor="stacked">
          {draft.map((row, idx) => {
            const liveNetCents = toCents(row.totalPrice)
            return (
              <div
                key={row.localKey}
                className="grid gap-2.5 rounded-lg border bg-card/40 p-3"
              >
                {/* Row 1: Product selector + Description + live Net + Delete */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(10rem,13rem)_1fr_auto] sm:items-end">
                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-product-${row.localKey}`}
                      className="text-[11px] font-medium text-muted-foreground"
                    >
                      Catalog product
                    </label>
                    <Select
                      value={row.productId || "__none__"}
                      onValueChange={(next) =>
                        selectProduct(idx, !next || next === "__none__" ? "" : next)
                      }
                    >
                      <SelectTrigger
                        id={`bom-product-${row.localKey}`}
                        aria-label={`Product ${idx + 1}`}
                        className="h-8 w-full text-xs"
                      >
                        <SelectValue placeholder="Custom item" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">Custom item</SelectItem>
                        {catalogProducts.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-desc-${row.localKey}`}
                      className="text-[11px] font-medium text-muted-foreground"
                    >
                      Description
                    </label>
                    <Input
                      id={`bom-desc-${row.localKey}`}
                      className="h-8 text-xs"
                      value={row.description}
                      onChange={(e) => updateRow(idx, { description: e.target.value })}
                      placeholder="Item description"
                    />
                  </div>

                  <div className="flex items-end justify-between gap-2 sm:justify-end">
                    <div className="grid gap-0.5 text-right">
                      <span className="text-[11px] text-muted-foreground">
                        Net ({currency})
                      </span>
                      <span
                        className="flex h-8 items-center justify-end text-sm font-semibold tabular-nums"
                        data-bom-row-net={idx}
                      >
                        {formatAccounting(liveNetCents)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove product ${idx + 1}`}
                      onClick={() => setDraft((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Row 2: Qty, Unit price, Discount, UOM + optional Subaccount & Nature */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-qty-${row.localKey}`}
                      className="text-[11px] text-muted-foreground"
                    >
                      Qty
                    </label>
                    <Input
                      id={`bom-qty-${row.localKey}`}
                      type="number"
                      step="0.001"
                      min="0.001"
                      className="h-8 text-right text-xs tabular-nums"
                      value={row.quantity}
                      onChange={(e) => updateRow(idx, { quantity: e.target.value })}
                    />
                  </div>

                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-price-${row.localKey}`}
                      className="text-[11px] text-muted-foreground"
                    >
                      {unitPriceLabel}
                    </label>
                    <Input
                      id={`bom-price-${row.localKey}`}
                      type="number"
                      step="0.01"
                      min="0"
                      className="h-8 text-right text-xs tabular-nums"
                      value={row.unitPrice}
                      onChange={(e) => updateRow(idx, { unitPrice: e.target.value })}
                    />
                  </div>

                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-disc-${row.localKey}`}
                      className="text-[11px] text-muted-foreground"
                    >
                      Discount
                    </label>
                    <Input
                      id={`bom-disc-${row.localKey}`}
                      type="number"
                      step="0.01"
                      min="0"
                      className="h-8 text-right text-xs tabular-nums"
                      value={row.discount}
                      onChange={(e) => updateRow(idx, { discount: e.target.value })}
                    />
                  </div>

                  <div className="grid gap-1">
                    <label
                      htmlFor={`bom-uom-${row.localKey}`}
                      className="text-[11px] text-muted-foreground"
                    >
                      UOM
                    </label>
                    <Input
                      id={`bom-uom-${row.localKey}`}
                      className="h-8 text-xs"
                      value={row.uom}
                      onChange={(e) => updateRow(idx, { uom: e.target.value })}
                      placeholder="Unit"
                    />
                  </div>

                  {hasSubaccounts ? (
                    <div className="grid gap-1">
                      <label
                        htmlFor={`bom-sub-${row.localKey}`}
                        className="text-[11px] text-muted-foreground"
                      >
                        Subaccount
                      </label>
                      <Select
                        value={row.accountId || "__none__"}
                        onValueChange={(next) =>
                          updateRow(idx, { accountId: !next || next === "__none__" ? "" : next })
                        }
                      >
                        <SelectTrigger
                          id={`bom-sub-${row.localKey}`}
                          aria-label={`Subaccount ${idx + 1}`}
                          className="h-8 w-full text-xs"
                        >
                          <SelectValue placeholder="Default" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">Default</SelectItem>
                          {accountFamily.map((acc) => (
                            <SelectItem key={acc.id} value={acc.id}>
                              {acc.label ?? acc.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}

                  {projectNatures.length > 0 ? (
                    <div className="grid gap-1">
                      <label
                        htmlFor={`bom-nature-${row.localKey}`}
                        className="text-[11px] text-muted-foreground"
                      >
                        Nature
                      </label>
                      <Select
                        value={row.projectNatureCode || "__none__"}
                        onValueChange={(next) =>
                          updateRow(idx, {
                            projectNatureCode: !next || next === "__none__" ? "" : next,
                          })
                        }
                      >
                        <SelectTrigger
                          id={`bom-nature-${row.localKey}`}
                          aria-label={`Project nature ${idx + 1}`}
                          className="h-8 w-full text-xs"
                        >
                          <SelectValue placeholder="Inherit" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">Inherit</SelectItem>
                          {projectNatures.map((n) => (
                            <SelectItem key={n.code} value={n.code}>
                              {n.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}

          {/* Live summary bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={addRow}
              disabled={saving}
            >
              <Plus className="size-3.5" />
              Add another product
            </Button>
            <div className="flex flex-wrap items-center gap-4 tabular-nums">
              {draftDiscountCents > 0 ? (
                <>
                  <span className="text-xs text-muted-foreground">
                    Subtotal {formatAccounting(draftSubtotalCents)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Discount {formatAccounting(-draftDiscountCents)}
                  </span>
                </>
              ) : null}
              <span className="font-semibold">
                Total ({currency}){" "}
                <span className="ml-1 border-b-3 border-double border-foreground/60 pb-0.5">
                  {formatAccounting(totalCents)}
                </span>
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">Product / Description</th>
                {hasSubaccounts ? <th className="px-3 py-2 whitespace-nowrap font-medium">Subaccount</th> : null}
                <th className="px-3 py-2 whitespace-nowrap font-medium">UOM</th>
                <th className="px-3 py-2 text-right whitespace-nowrap font-medium">Qty</th>
                <th className="px-3 py-2 text-right whitespace-nowrap font-medium">{unitPriceLabel} ({currency})</th>
                {hasAnyDiscount ? (
                  <th className="px-3 py-2 text-right whitespace-nowrap font-medium">Discount ({currency})</th>
                ) : null}
                <th className="px-3 py-2 text-right whitespace-nowrap font-medium">Net {currency} (excl. tax)</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {savedRows.map((row) => {
                const title = conciseProductLabel({ productName: row.productName, description: row.description })
                const trimmedDesc = row.description.trim()
                const hasDetailDesc = trimmedDesc.length > 0 && trimmedDesc.toLowerCase() !== title.toLowerCase()
                const canToggleExpand = hasDetailDesc && (trimmedDesc.length > 140 || trimmedDesc.includes("\n"))
                const expanded = expandedIds.has(row.id)
                const rowDiscountCents = effectiveRowDiscountCents(row, unitPriceTaxInclusive)
                const toggleExpand = () =>
                  setExpandedIds((prev) => {
                    const next = new Set(prev)
                    if (next.has(row.id)) next.delete(row.id)
                    else next.add(row.id)
                    return next
                  })
                return (
                  <tr key={row.id} className="align-top">
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {canOpenRecord(links, "product", row.productId) ? (
                          <Link href={`/products/${row.productId}`} className="font-medium link">
                            {title}
                          </Link>
                        ) : (
                          <span className="font-medium">{title}</span>
                        )}
                        {row.productCode ? (
                          <span className="font-mono text-xs text-muted-foreground">
                            {row.productCode}
                          </span>
                        ) : null}
                        {showRowQuoteBadge && row.quoteNumber ? (
                          <Badge variant="outline" className="text-[11px]">
                            {row.quotationId
                              ? <RecordReference href={`/quotations/${row.quotationId}`} label={row.quoteNumber} available={canOpenRecord(links, "quotation", row.quotationId)} />
                              : row.quoteNumber}
                          </Badge>
                        ) : null}
                      </div>
                      {hasDetailDesc ? (
                        <div className="mt-1">
                          <p className={`text-xs whitespace-pre-line text-muted-foreground ${expanded ? "" : "line-clamp-2"}`}>
                            {trimmedDesc}
                          </p>
                          {canToggleExpand ? (
                            <button
                              type="button"
                              onClick={toggleExpand}
                              className="mt-0.5 text-xs text-primary hover:underline"
                            >
                              {expanded ? "Show less" : "Show more"}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    {hasSubaccounts ? (
                      <td className="px-3 py-2 text-xs text-muted-foreground">
                        {row.accountId && row.accountName
                          ? <RecordReference href={`/accounts/${row.accountId}`} label={row.accountName} available={canOpenRecord(links, "account", row.accountId)} />
                          : row.accountName ?? "—"}
                      </td>
                    ) : null}
                    <td className="px-3 py-2 text-xs whitespace-nowrap text-muted-foreground">
                      {row.uom ?? "—"}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                      {Number(row.quantity).toString()}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                      {formatAccounting(toCents(row.unitPrice))}
                    </td>
                    {hasAnyDiscount ? (
                      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums text-muted-foreground">
                        {rowDiscountCents > 0 ? formatAccounting(-rowDiscountCents) : "—"}
                      </td>
                    ) : null}
                    <td className="px-3 py-2 text-right font-medium whitespace-nowrap tabular-nums">
                      {formatAccounting(toCents(row.totalPrice))}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-t bg-muted/20 font-medium">
                <td colSpan={hasSubaccounts ? 5 : 4} className="px-3 py-2">
                  Total
                </td>
                {hasAnyDiscount ? (
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums text-muted-foreground">
                    {totalDiscountCents > 0 ? formatAccounting(-totalDiscountCents) : "—"}
                  </td>
                ) : null}
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                  <span className="border-b-3 border-double border-foreground/60 pb-0.5">
                    {formatAccounting(totalCents)}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}
