"use client"

import * as React from "react"
import Link from "next/link"
import { Plus, Trash2, CheckCircle2, AlertTriangle, Pencil, Save, X, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { formatAccounting, formatMoney } from "@/lib/format"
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
  isWon = false,
  primaryQuotationId,
  primaryQuoteNumber,
  primaryQuoteNet,
  unitPriceTaxInclusive = false,
  dealScopeMode = "synced",
  canToggleMode = false,
  canResyncPrimary = Boolean(primaryQuotationId),
  catalogProducts,
  projectNatures = [],
  accountFamily = [],
  onSave,
  onToggleMode,
}: {
  funnelId: string
  initialRows: FunnelProductRow[]
  /** Related records this viewer can open. */
  links?: LinkAccess
  currency: string
  canEdit: boolean
  isWon?: boolean
  primaryQuotationId: string | null
  primaryQuoteNumber: string | null
  primaryQuoteNet: string | null
  /** Rows synced from a tax-inclusive quotation keep its unit prices; net amounts stay excl. tax. */
  unitPriceTaxInclusive?: boolean
  dealScopeMode?: "synced" | "independent"
  canToggleMode?: boolean
  canResyncPrimary?: boolean
  catalogProducts: ProductOption[]
  projectNatures?: ProjectNatureOption[]
  accountFamily?: { id: string; name: string; label?: string }[]
  onSave: (
    funnelId: string,
    rows: FunnelProductInput[],
    opts?: { autoUnlock?: boolean }
  ) => Promise<ActionResult<FunnelProductRow[]>>
  onToggleMode?: (
    mode: "synced" | "independent"
  ) => Promise<ActionResult<{ dealScopeMode: "synced" | "independent" }>>
}) {
  const [editing, setEditing] = React.useState(false)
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

  const [togglingMode, setTogglingMode] = React.useState(false)
  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => new Set())
  const isIndependent = dealScopeMode === "independent"
  const unitPriceLabel = unitPriceTaxInclusive ? "Unit price (incl. tax)" : "Unit price"
  const hasSubaccounts = accountFamily.length > 1
  const activeRows = editing ? draft : toDraftRows(savedRows, unitPriceTaxInclusive)
  const totalCents = activeRows.reduce((acc, r) => acc + toCents(r.totalPrice), 0)
  const targetCents = primaryQuotationId && primaryQuoteNet != null ? toCents(primaryQuoteNet) : null
  const diffCents = targetCents == null ? 0 : totalCents - targetCents
  const sumMatched = isIndependent || targetCents == null || diffCents === 0
  const autoUnlockOnSave = !isIndependent && Boolean(canToggleMode) && (isWon || !sumMatched)

  const distinctQuotes = new Set(savedRows.map((r) => r.quotationId ?? r.quoteNumber).filter(Boolean))
  const showRowQuoteBadge =
    distinctQuotes.size > 1 ||
    (isIndependent && distinctQuotes.size > 0 && savedRows.some((r) => !r.quotationId))
  const hasAnyDiscount = savedRows.some((r) => effectiveRowDiscountCents(r, unitPriceTaxInclusive) > 0)
  const totalDiscountCents = savedRows.reduce(
    (sum, r) => sum + effectiveRowDiscountCents(r, unitPriceTaxInclusive),
    0
  )
  const draftDiscountCents = draft.reduce((sum, r) => sum + toCents(r.discount), 0)

  async function handleToggleMode(nextMode: "synced" | "independent") {
    if (!onToggleMode) return
    setTogglingMode(true)
    const res = await onToggleMode(nextMode)
    setTogglingMode(false)
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    setEditing(false)
    toast.success(
      nextMode === "independent"
        ? "Deal Scope unlocked — Funnel Contract Amount now follows Deal Scope"
        : "Deal Scope re-synced to Primary quotation"
    )
  }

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
        const next = { ...row, ...patch }
        if (
          !("totalPrice" in patch) &&
          !next.manualTotal &&
          ("quantity" in patch || "unitPrice" in patch || "discount" in patch)
        ) {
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
          totalPrice: row.manualTotal ? row.totalPrice : nextTotal,
        }
      })
    )
  }

  async function handleSave() {
    if (!sumMatched && !autoUnlockOnSave) {
      toast.error("Deal Scope total must match the primary quotation net amount excluding tax.")
      return
    }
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
      })),
      autoUnlockOnSave ? { autoUnlock: true } : undefined
    )
    setSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setSavedRows(res.data)
    setDraft(toDraftRows(res.data, unitPriceTaxInclusive))
    setEditing(false)
    toast.success("Deal Scope saved")
  }

  const syncQuoteLabel = primaryQuoteNumber ?? "Primary"
  const showingCustomChip = isIndependent || (editing && autoUnlockOnSave)

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {showingCustomChip ? (
            <Badge variant="outline">Custom scope</Badge>
          ) : primaryQuotationId && primaryQuoteNet != null ? (
            <Badge variant={sumMatched ? "outline" : "destructive"} className="gap-1.5 tabular-nums">
              {sumMatched ? (
                <CheckCircle2 className="size-3 text-success" />
              ) : (
                <AlertTriangle className="size-3" />
              )}
              {sumMatched ? (
                <>
                  <span>Synced ·</span>
                  {canOpenRecord(links, "quotation", primaryQuotationId) ? (
                    <Link href={`/quotations/${primaryQuotationId}`} className="link">
                      {syncQuoteLabel}
                    </Link>
                  ) : (
                    <span>{syncQuoteLabel}</span>
                  )}
                </>
              ) : (
                <span>
                  {syncQuoteLabel} {diffCents > 0 ? "+" : "−"}
                  {formatMoney(formatCents(Math.abs(diffCents)), currency)}
                </span>
              )}
            </Badge>
          ) : null}
        </div>

        {(canToggleMode && onToggleMode) || canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            {!editing && isIndependent && canToggleMode && onToggleMode && primaryQuotationId && canResyncPrimary ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={togglingMode || editing}
                onClick={() => handleToggleMode("synced")}
              >
                <RefreshCw className="size-3.5" />
                {togglingMode ? "Syncing…" : `Sync from ${syncQuoteLabel}`}
              </Button>
            ) : null}
            {canEdit ? (
              editing ? (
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
                    disabled={saving || (!sumMatched && !autoUnlockOnSave)}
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
              )
            ) : null}
          </div>
        ) : null}
      </div>

      {activeRows.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {primaryQuotationId && !isIndependent
            ? "No products on this Deal Scope yet."
            : "No products listed yet. Build the Deal Scope here to track deliverables or import into quotations later."}
        </p>
      ) : editing ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b bg-muted/40 text-left text-muted-foreground">
                <th className="p-2 font-medium">Catalog Product</th>
                <th className="p-2 font-medium">Description</th>
                {hasSubaccounts ? <th className="p-2 font-medium">Subaccount</th> : null}
                {projectNatures.length > 0 ? <th className="p-2 font-medium">Nature</th> : null}
                <th className="w-16 p-2 font-medium">UOM</th>
                <th className="w-20 p-2 text-right font-medium">Qty</th>
                <th className="w-24 p-2 text-right font-medium">{unitPriceLabel}</th>
                <th className="w-24 p-2 text-right font-medium">Discount</th>
                <th className="w-28 p-2 text-right font-medium">Net {currency} (excl. tax)</th>
                <th className="w-10 p-2" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {draft.map((row, idx) => (
                <tr key={row.localKey} className="align-top">
                  <td className="p-1.5">
                    <select
                      aria-label={`Product ${idx + 1}`}
                      className="h-8 w-36 rounded border bg-background px-2 text-xs"
                      value={row.productId}
                      onChange={(e) => selectProduct(idx, e.target.value)}
                    >
                      <option value="">Custom item</option>
                      {catalogProducts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-1.5">
                    <Input
                      className="h-8 min-w-40 text-xs"
                      value={row.description}
                      onChange={(e) => updateRow(idx, { description: e.target.value })}
                      placeholder="Description"
                    />
                  </td>
                  {hasSubaccounts ? (
                    <td className="p-1.5">
                      <select
                        aria-label={`Subaccount ${idx + 1}`}
                        className="h-8 w-32 rounded border bg-background px-2 text-xs"
                        value={row.accountId}
                        onChange={(e) => updateRow(idx, { accountId: e.target.value })}
                      >
                        <option value="">Default</option>
                        {accountFamily.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.label ?? acc.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  ) : null}
                  {projectNatures.length > 0 ? (
                    <td className="p-1.5">
                      <select
                        aria-label={`Project nature ${idx + 1}`}
                        className="h-8 w-28 rounded border bg-background px-2 text-xs"
                        value={row.projectNatureCode}
                        onChange={(e) => updateRow(idx, { projectNatureCode: e.target.value })}
                      >
                        <option value="">Inherit</option>
                        {projectNatures.map((n) => (
                          <option key={n.code} value={n.code}>
                            {n.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  ) : null}
                  <td className="p-1.5">
                    <Input
                      className="h-8 w-16 text-xs"
                      value={row.uom}
                      onChange={(e) => updateRow(idx, { uom: e.target.value })}
                      placeholder="Unit"
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      step="0.001"
                      min="0.001"
                      className="h-8 w-20 text-right text-xs tabular-nums"
                      value={row.quantity}
                      onChange={(e) => updateRow(idx, { quantity: e.target.value, manualTotal: false })}
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      className="h-8 w-24 text-right text-xs tabular-nums"
                      value={row.unitPrice}
                      onChange={(e) => updateRow(idx, { unitPrice: e.target.value, manualTotal: false })}
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      className="h-8 w-24 text-right text-xs tabular-nums"
                      value={row.discount}
                      onChange={(e) => updateRow(idx, { discount: e.target.value, manualTotal: false })}
                    />
                  </td>
                  <td className="p-1.5">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      className="h-8 w-28 text-right text-xs tabular-nums"
                      value={row.totalPrice}
                      onChange={(e) => updateRow(idx, { totalPrice: e.target.value, manualTotal: true })}
                    />
                  </td>
                  <td className="p-1.5 text-center">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove product ${idx + 1}`}
                      onClick={() => setDraft((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t bg-muted/20 font-medium">
                <td colSpan={5 + (hasSubaccounts ? 1 : 0) + (projectNatures.length > 0 ? 1 : 0)} className="px-2 py-2">
                  Total ({currency})
                </td>
                <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums text-muted-foreground">
                  {draftDiscountCents > 0 ? formatAccounting(-draftDiscountCents) : "—"}
                </td>
                <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">
                  {formatAccounting(totalCents)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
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
