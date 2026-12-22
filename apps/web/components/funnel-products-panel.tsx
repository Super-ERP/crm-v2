"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  ChevronDown,
  Lock,
  Package,
  PackagePlus,
  Pencil,
  Plus,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatAccounting, formatMoney } from "@/lib/format"
import { conciseProductLabel } from "@/lib/billing-schedule"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { showActionError } from "@/lib/show-action-error"
import {
  ProductCatalogPicker,
  type CatalogSelection,
} from "@/components/product-catalog-picker"
import { QuotationDescriptionEditor } from "@/components/quotation-description"
import { QuotationDescription } from "@/components/quotation-description-view"
import {
  ALL_CATEGORIES,
  UNCATEGORIZED_CATEGORY,
  nextDescriptionOnProductSelect,
  resolveCategoryName,
  resolveProductLabel,
} from "@/lib/bom-catalog"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import type { ProductOption, SearchCatalogProductsFilter } from "@/lib/lookups"
import type { ActionResult } from "@/lib/action-result"
import { saveFunnelBom } from "@/lib/api-v2/client"
import type {
  FunnelProductRow,
  FunnelProductInput,
  SaveFunnelProductsResult,
} from "@/server/services/funnel-products"

type FunnelProductDisplayRow = FunnelProductRow & {
  wonQuoteNumber?: string | null
}

type ProjectNatureOption = { code: string; name: string }

type EditableProductRow = {
  localKey: string
  id?: string
  accountId: string
  productId: string
  productName?: string | null
  productCode?: string | null
  projectNatureCode: string
  description: string
  uom: string
  quantity: string
  unitPrice: string
  discount: string
  totalPrice: string
  quoteNumber?: string | null
  wonQuoteNumber?: string | null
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

function toDraftRows(rows: FunnelProductDisplayRow[], unitPriceTaxInclusive = false): EditableProductRow[] {
  return rows.map((r, i) => {
    const discCents = effectiveRowDiscountCents(r, unitPriceTaxInclusive)
    const discountStr = formatCents(discCents)
    return {
      localKey: r.id || `row-${i}`,
      id: r.id,
      accountId: r.accountId ?? "",
      productId: r.productId ?? "",
      productName: r.productName ?? null,
      productCode: r.productCode ?? null,
      projectNatureCode: r.projectNatureCode ?? "",
      description: r.description,
      uom: r.uom ?? "",
      quantity: Number(r.quantity).toString(),
      unitPrice: Number(r.unitPrice).toFixed(2),
      discount: discountStr,
      totalPrice: Number(r.totalPrice).toFixed(2),
      quoteNumber: r.quoteNumber,
      wonQuoteNumber: r.wonQuoteNumber ?? null,
      manualTotal:
        toCents(r.totalPrice) !==
        Math.max(0, Math.round(Number(r.quantity) * Number(r.unitPrice) * 100) - discCents),
    }
  })
}

export function FunnelProductsPanel({
  funnelId,
  initialRows,
  links,
  currency,
  canEdit,
  hasAnyQuotation = false,
  hasWonQuotation = false,
  canCreateQuote = false,
  approvedQuoteNumbers = [],
  unitPriceTaxInclusive = false,
  catalogProducts,
  catalogTotal,
  productCategories = [],
  accountFamily = [],
  initialEditing = false,
  onSearchCatalog,
  onSave,
}: {
  funnelId: string
  initialRows: FunnelProductDisplayRow[]
  /** Related records this viewer can open. */
  links?: LinkAccess
  currency: string
  canEdit: boolean
  hasAnyQuotation?: boolean
  hasWonQuotation?: boolean
  canCreateQuote?: boolean
  approvedQuoteNumbers?: string[]
  /** Rows synced from a tax-inclusive quotation keep its unit prices; net amounts stay excl. tax. */
  unitPriceTaxInclusive?: boolean
  catalogProducts: ProductOption[]
  catalogTotal?: number
  productCategories?: ProductCategory[]
  projectNatures?: ProjectNatureOption[]
  accountFamily?: { id: string; name: string; label?: string }[]
  /** Optional initial edit mode (e.g. when launched from a missing BOM readiness chip). */
  initialEditing?: boolean
  onSearchCatalog?: (
    filter: SearchCatalogProductsFilter
  ) => Promise<{ items: ProductOption[]; total: number }>
  onSave?: (
    funnelId: string,
    rows: FunnelProductInput[]
  ) => Promise<ActionResult<SaveFunnelProductsResult>>
}) {
  const router = useRouter()
  const [editing, setEditing] = React.useState(initialEditing && canEdit)
  const [saving, setSaving] = React.useState(false)
  const [savedRows, setSavedRows] = React.useState<FunnelProductDisplayRow[]>(initialRows)
  const [prevInitial, setPrevInitial] = React.useState<FunnelProductDisplayRow[]>(initialRows)
  const [draft, setDraft] = React.useState<EditableProductRow[]>(() =>
    toDraftRows(initialRows, unitPriceTaxInclusive)
  )
  const [discoveredProducts, setDiscoveredProducts] = React.useState<ProductOption[]>([])

  if (prevInitial !== initialRows) {
    setPrevInitial(initialRows)
    setSavedRows(initialRows)
    if (!editing) setDraft(toDraftRows(initialRows, unitPriceTaxInclusive))
  }

  const knownProducts = React.useMemo(() => {
    if (discoveredProducts.length === 0) return catalogProducts
    const byId = new Map(catalogProducts.map((p) => [p.id, p]))
    for (const p of discoveredProducts) {
      if (!byId.has(p.id)) byId.set(p.id, p)
    }
    return Array.from(byId.values())
  }, [catalogProducts, discoveredProducts])

  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(() => new Set())
  const [pickerState, setPickerState] = React.useState<
    | { open: false }
    | { open: true; mode: "multi" }
    | { open: true; mode: "single"; rowIndex: number }
  >({ open: false })
  const [bomSearch, setBomSearch] = React.useState("")
  const [bomCategory, setBomCategory] = React.useState<string>(ALL_CATEGORIES)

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

  const subaccountItems = React.useMemo(
    () => [
      { value: "__none__", label: "Default" },
      ...accountFamily.map((acc) => ({
        value: acc.id,
        label: acc.label ?? acc.name,
      })),
    ],
    [accountFamily]
  )

  const existingProductCounts = React.useMemo(() => {
    const counts: Record<string, number> = {}
    const source = editing ? draft : savedRows
    for (const row of source) {
      if (row.productId) {
        counts[row.productId] = (counts[row.productId] ?? 0) + 1
      }
    }
    return counts
  }, [editing, draft, savedRows])

  const bomCategoryCodes = React.useMemo(() => {
    const codes = new Set<string>()
    let hasUncategorized = false
    const source = editing ? draft : savedRows
    for (const row of source) {
      const catCode =
        row.productCode ??
        (row.productId
          ? knownProducts.find((p) => p.id === row.productId)?.productCode ?? null
          : null)
      if (catCode) codes.add(catCode)
      else hasUncategorized = true
    }
    return {
      codes: Array.from(codes),
      hasUncategorized,
    }
  }, [editing, draft, savedRows, knownProducts])

  const showBomFilter = editing ? draft.length >= 5 : savedRows.length >= 6
  const bomSearchTokens = React.useMemo(
    () =>
      bomSearch
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [bomSearch]
  )
  const isBomFiltered =
    showBomFilter &&
    (bomSearchTokens.length > 0 || bomCategory !== ALL_CATEGORIES)

  function matchesBomFilter(row: {
    productId: string | null
    productName?: string | null
    productCode?: string | null
    description: string
    uom?: string | null
    projectNatureCode?: string | null
  }): boolean {
    if (!showBomFilter) return true
    const product = row.productId
      ? knownProducts.find((p) => p.id === row.productId)
      : undefined
    const catCode = row.productCode ?? product?.productCode ?? null
    if (bomCategory !== ALL_CATEGORIES) {
      if (bomCategory === UNCATEGORIZED_CATEGORY) {
        if (catCode) return false
      } else if (catCode !== bomCategory) {
        return false
      }
    }
    if (bomSearchTokens.length === 0) return true
    const catLabel = resolveCategoryName(catCode, productCategories)
    const haystack = [
      row.description,
      row.productName,
      product?.name,
      catCode,
      catLabel,
      row.uom,
    ]
      .filter((part): part is string => Boolean(part))
      .join(" ")
      .toLowerCase()
    return bomSearchTokens.every((t) => haystack.includes(t))
  }

  function rememberProducts(items: ProductOption[]) {
    if (items.length === 0) return
    setDiscoveredProducts((prev) => {
      const byId = new Map(prev.map((p) => [p.id, p]))
      for (const item of items) byId.set(item.id, item)
      return Array.from(byId.values())
    })
  }

  function addCustomRow(initialDescription = "") {
    const newRow: EditableProductRow = {
      localKey: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      accountId: "",
      productId: "",
      productName: null,
      productCode: null,
      projectNatureCode: "",
      description: initialDescription,
      uom: "",
      quantity: "1",
      unitPrice: "0.00",
      discount: "0.00",
      totalPrice: "0.00",
    }
    if (!editing) {
      setDraft([...toDraftRows(savedRows, unitPriceTaxInclusive), newRow])
      setEditing(true)
    } else {
      setDraft((prev) => [...prev, newRow])
    }
  }

  function addCatalogProducts(selections: CatalogSelection[]) {
    if (selections.length === 0) return
    rememberProducts(selections.map((s) => s.product))
    const stamp = Date.now()
    const newRows: EditableProductRow[] = selections.map(({ product, quantity }, idx) => {
      const qtyStr = String(quantity)
      const priceStr = Number(product.standardPrice).toFixed(2)
      return {
        localKey: `new-${stamp}-${idx}-${product.id.slice(0, 8)}`,
        accountId: "",
        productId: product.id,
        productName: product.name,
        productCode: product.productCode ?? null,
        projectNatureCode: "",
        description: product.name,
        uom: product.uom ?? "",
        quantity: qtyStr,
        unitPrice: priceStr,
        discount: "0.00",
        totalPrice: computeRowNet(qtyStr, priceStr, "0.00"),
      }
    })
    if (!editing) {
      setDraft([...toDraftRows(savedRows, unitPriceTaxInclusive), ...newRows])
      setEditing(true)
    } else {
      setDraft((prev) => [...prev, ...newRows])
    }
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

  function selectProduct(index: number, product: ProductOption | null) {
    if (!product) {
      updateRow(index, {
        productId: "",
        productName: null,
        productCode: null,
      })
      return
    }
    rememberProducts([product])
    setDraft((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row
        const previousName = row.productId
          ? resolveProductLabel(
              { productId: row.productId, productName: row.productName },
              knownProducts
            )
          : null
        const unitPrice = Number(product.standardPrice).toFixed(2)
        const uom = product.uom ?? ""
        const description = nextDescriptionOnProductSelect(
          row.description,
          previousName,
          product.name
        )
        const nextTotal = computeRowNet(row.quantity, unitPrice, row.discount)
        return {
          ...row,
          productId: product.id,
          productName: product.name,
          productCode: product.productCode ?? null,
          description,
          uom,
          unitPrice,
          totalPrice: nextTotal,
          manualTotal: false,
        }
      })
    )
  }

  function resetBomFilter() {
    setBomSearch("")
    setBomCategory(ALL_CATEGORIES)
  }

  async function handleSave() {
    if (draft.some((r) => !r.description.trim())) {
      toast.error("Every product row needs a description.")
      return
    }
    setSaving(true)
    const payload: FunnelProductInput[] = draft.map((r) => ({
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
    let res: ActionResult<SaveFunnelProductsResult>
    if (onSave) {
      res = await onSave(funnelId, payload)
    } else {
      try {
        const data = await saveFunnelBom<SaveFunnelProductsResult>(funnelId, payload)
        res = { ok: true, data }
        router.refresh()
      } catch (err) {
        res = {
          ok: false,
          error: err instanceof Error ? err.message : "Could not save BOM.",
        }
      }
    }
    setSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setSavedRows(res.data.rows)
    setDraft(toDraftRows(res.data.rows, unitPriceTaxInclusive))
    setEditing(false)
    resetBomFilter()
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
    } else if (!hasAnyQuotation && canCreateQuote && res.data.rows.length > 0) {
      toast.success("BOM saved", {
        action: {
          label: "Create quotation",
          onClick: () => router.push(`/quotations/new?funnelId=${funnelId}`),
        },
      })
    } else {
      toast.success("BOM saved")
    }
  }

  const filteredDraftEntries = draft
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => matchesBomFilter(row))

  const filteredSavedRows = savedRows.filter((row) => matchesBomFilter(row))

  return (
    <div className="grid gap-3">
      {/* Unified header bar */}
      {editing ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPickerState({ open: true, mode: "multi" })}
              disabled={saving}
            >
              <PackagePlus className="size-4" />
              Add from catalog
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => addCustomRow()}
              disabled={saving}
            >
              <Plus className="size-4" />
              Custom item
            </Button>
            {(approvedQuoteNumbers?.length ?? 0) > 0 ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-bom-supersede-badge
                      className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                      Supersedes {approvedQuoteNumbers.join(", ")} → new Draft
                    </button>
                  }
                />
                <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                  Saving BOM changes creates a fresh Draft quotation while leaving existing approved quotations unchanged.
                </PopoverContent>
              </Popover>
            ) : null}
            {hasWonQuotation ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-bom-won-scope-hint
                      className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-info" aria-hidden />
                      New scope → Draft
                    </button>
                  }
                />
                <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                  Adding a new line item automatically creates a separate Draft quotation for the new scope without changing existing Won quotes or invoiced milestones.
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(toDraftRows(savedRows, unitPriceTaxInclusive))
                setEditing(false)
                resetBomFilter()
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
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              BOM total (excl. tax):{" "}
              <strong className="font-semibold text-foreground tabular-nums">
                {formatMoney((totalCents / 100).toFixed(2), currency)}
              </strong>
            </span>
            {savedRows.length > 0 ? (
              <span className="tabular-nums">
                · {savedRows.length} item{savedRows.length === 1 ? "" : "s"}
              </span>
            ) : null}
          </div>
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              {savedRows.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPickerState({ open: true, mode: "multi" })}
                >
                  <PackagePlus className="size-4" />
                  Add from catalog
                </Button>
              ) : null}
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
            </div>
          ) : null}
        </div>
      )}

      {/* Optional in-BOM search & category filter when list grows */}
      {showBomFilter ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[14rem] flex-1 max-w-sm">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={bomSearch}
              onChange={(e) => setBomSearch(e.target.value)}
              placeholder="Filter BOM items…"
              aria-label="Filter BOM items"
              className="h-8 pr-7 pl-8 text-xs"
            />
            {bomSearch ? (
              <button
                type="button"
                aria-label="Clear BOM filter"
                onClick={() => setBomSearch("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
          {bomCategoryCodes.codes.length > 0 || bomCategoryCodes.hasUncategorized ? (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setBomCategory(ALL_CATEGORIES)}
                className={cn(
                  "h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
                  bomCategory === ALL_CATEGORIES
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                All
              </button>
              {bomCategoryCodes.codes.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setBomCategory(code)}
                  className={cn(
                    "h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
                    bomCategory === code
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {resolveCategoryName(code, productCategories)}
                </button>
              ))}
              {bomCategoryCodes.hasUncategorized ? (
                <button
                  type="button"
                  onClick={() => setBomCategory(UNCATEGORIZED_CATEGORY)}
                  className={cn(
                    "h-7 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
                    bomCategory === UNCATEGORIZED_CATEGORY
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  Custom / Other
                </button>
              ) : null}
            </div>
          ) : null}
          {isBomFiltered ? (
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
              Showing {editing ? filteredDraftEntries.length : filteredSavedRows.length} of{" "}
              {editing ? draft.length : savedRows.length}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Main BOM content */}
      {activeRows.length === 0 ? (
        <div className="grid justify-items-center gap-3 rounded-lg border border-dashed px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">No BOM items yet</p>
          {canEdit ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPickerState({ open: true, mode: "multi" })}
              >
                <PackagePlus className="size-4" />
                Add from catalog
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => addCustomRow()}
              >
                <Plus className="size-4" />
                Custom item
              </Button>
            </div>
          ) : null}
        </div>
      ) : editing ? (
        <div
          className="overflow-hidden rounded-lg border bg-card/30"
          data-bom-editor="stacked"
        >
          <div className="divide-y">
            {filteredDraftEntries.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-muted-foreground">
                <span>No BOM items match your current filter.</span>
                <Button type="button" size="sm" variant="outline" onClick={resetBomFilter}>
                  Clear filter
                </Button>
              </div>
            ) : (
              filteredDraftEntries.map(({ row, index: idx }) => {
                const liveNetCents = toCents(row.totalPrice)
                const linkedProductLabel = row.productId
                  ? resolveProductLabel(
                      { productId: row.productId, productName: row.productName },
                      knownProducts
                    )
                  : null
                const rowCategoryCode =
                  row.productCode ??
                  (row.productId
                    ? knownProducts.find((p) => p.id === row.productId)?.productCode ?? null
                    : null)
                const rowCategoryLabel = resolveCategoryName(
                  rowCategoryCode,
                  productCategories
                )
                const selectedSubaccountLabel =
                  subaccountItems.find(
                    (opt) => opt.value === (row.accountId || "__none__")
                  )?.label ?? "Default"
                const catalogUom = row.productId
                  ? (knownProducts.find((p) => p.id === row.productId)?.uom ?? row.uom)
                  : null
                const rowLockedByWon = Boolean(row.wonQuoteNumber)

                return (
                  <div
                    key={row.localKey}
                    className="grid gap-2 px-3.5 py-3 transition-colors hover:bg-muted/15"
                  >
                    {/* Row 1: Line index + catalog source / category + unlink on left, Delete on right */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          aria-hidden
                          className="hidden h-5 w-5 shrink-0 items-center justify-center rounded bg-muted/60 text-[11px] font-medium text-muted-foreground tabular-nums sm:flex"
                        >
                          {idx + 1}
                        </span>
                        {row.productId ? (
                          <>
                            <button
                              type="button"
                              disabled={rowLockedByWon || saving}
                              onClick={() =>
                                setPickerState({
                                  open: true,
                                  mode: "single",
                                  rowIndex: idx,
                                })
                              }
                              aria-label={`Change catalog product for row ${idx + 1}`}
                              className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <Package className="size-3 shrink-0 text-muted-foreground" />
                              <span className="truncate">
                                {linkedProductLabel ?? "Catalog product"}
                              </span>
                              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                            </button>
                            {rowCategoryLabel ? (
                              <Badge
                                variant="secondary"
                                className="h-5 px-1.5 text-[10px] font-medium"
                              >
                                {rowCategoryLabel}
                              </Badge>
                            ) : null}
                            <button
                              type="button"
                              disabled={rowLockedByWon || saving}
                              aria-label="Unlink catalog product"
                              title="Unlink catalog product"
                              onClick={() => selectProduct(idx, null)}
                              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <X className="size-3" />
                            </button>
                          </>
                        ) : (
                          <>
                            <Badge
                              variant="outline"
                              className="h-5 px-1.5 text-[10px] font-normal text-muted-foreground"
                            >
                              Custom item
                            </Badge>
                            <button
                              type="button"
                              disabled={rowLockedByWon || saving}
                              onClick={() =>
                                setPickerState({
                                  open: true,
                                  mode: "single",
                                  rowIndex: idx,
                                })
                              }
                              className="text-[11px] font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Link catalog product
                            </button>
                          </>
                        )}
                        {row.wonQuoteNumber ? (
                          <Badge
                            variant="outline"
                            data-bom-won-lock
                            title="Linked to a Won quotation — substantive edits are blocked on save"
                            className="h-5 gap-1 px-1.5 text-[10px] font-medium text-muted-foreground"
                          >
                            <Lock className="size-2.5" aria-hidden />
                            Won · {row.wonQuoteNumber}
                          </Badge>
                        ) : null}
                      </div>

                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={rowLockedByWon || saving}
                        className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                        aria-label={`Remove product ${idx + 1}`}
                        onClick={() =>
                          setDraft((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>

                    {/* Row 2: Full-width Markdown line description */}
                    <div className="sm:pl-6.5">
                      <QuotationDescriptionEditor
                        value={row.description}
                        onChange={(next) =>
                          updateRow(idx, { description: next })
                        }
                        label={`Description for item ${idx + 1}`}
                        disabled={rowLockedByWon || saving}
                        defaultExpanded={!row.description.trim()}
                        placeholder="Item title & details (supports Markdown: # Heading, **bold**, ++underline++, lists…)"
                      />
                    </div>

                    {/* Row 3: Compact pricing equation strip + right-aligned Net */}
                    <div className="flex flex-wrap items-end gap-x-2 gap-y-2 sm:pl-6.5">
                      <div className="grid w-28 shrink-0 gap-1">
                        <label
                          htmlFor={`bom-qty-${row.localKey}`}
                          className="text-[11px] text-muted-foreground"
                        >
                          {catalogUom ? `Qty (${catalogUom})` : "Qty"}
                        </label>
                        <Input
                          id={`bom-qty-${row.localKey}`}
                          type="number"
                          step="0.001"
                          min="0.001"
                          disabled={rowLockedByWon || saving}
                          className="h-8 text-right text-xs tabular-nums"
                          value={row.quantity}
                          onChange={(e) =>
                            updateRow(idx, { quantity: e.target.value })
                          }
                        />
                      </div>

                      <span
                        aria-hidden
                        className="hidden h-8 items-center text-xs text-muted-foreground/60 select-none sm:flex"
                      >
                        ×
                      </span>

                      <div className="grid w-32 shrink-0 gap-1 sm:w-36">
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
                          disabled={rowLockedByWon || saving}
                          className="h-8 text-right text-xs tabular-nums"
                          value={row.unitPrice}
                          onChange={(e) =>
                            updateRow(idx, { unitPrice: e.target.value })
                          }
                        />
                      </div>

                      <span
                        aria-hidden
                        className="hidden h-8 items-center text-xs text-muted-foreground/60 select-none sm:flex"
                      >
                        −
                      </span>

                      <div className="grid w-28 shrink-0 gap-1 sm:w-32">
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
                          disabled={rowLockedByWon || saving}
                          className="h-8 text-right text-xs tabular-nums"
                          value={row.discount}
                          onChange={(e) =>
                            updateRow(idx, { discount: e.target.value })
                          }
                        />
                      </div>

                      {!row.productId ? (
                        <div className="grid w-24 shrink-0 gap-1">
                          <label
                            htmlFor={`bom-uom-${row.localKey}`}
                            className="text-[11px] text-muted-foreground"
                          >
                            UOM
                          </label>
                          <Input
                            id={`bom-uom-${row.localKey}`}
                            disabled={rowLockedByWon || saving}
                            className="h-8 text-xs"
                            value={row.uom}
                            onChange={(e) =>
                              updateRow(idx, { uom: e.target.value })
                            }
                            placeholder="Unit"
                          />
                        </div>
                      ) : null}

                      {hasSubaccounts ? (
                        <div className="grid min-w-[10rem] max-w-[13rem] flex-1 gap-1">
                          <label
                            htmlFor={`bom-sub-${row.localKey}`}
                            className="text-[11px] text-muted-foreground"
                          >
                            Subaccount
                          </label>
                          <Select
                            value={row.accountId || "__none__"}
                            items={subaccountItems}
                            disabled={rowLockedByWon || saving}
                            onValueChange={(next) =>
                              updateRow(idx, {
                                accountId: !next || next === "__none__" ? "" : next,
                              })
                            }
                          >
                            <SelectTrigger
                              id={`bom-sub-${row.localKey}`}
                              aria-label={`Subaccount ${idx + 1}`}
                              className="h-8 w-full text-xs"
                            >
                              <SelectValue>{selectedSubaccountLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              {subaccountItems.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}

                      <div className="ml-auto grid min-w-[7rem] shrink-0 gap-1 text-right">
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
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {/* Unified footer bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/30 px-3.5 py-2.5 text-sm">
            <span className="text-xs text-muted-foreground tabular-nums">
              {draft.length} item{draft.length === 1 ? "" : "s"}
            </span>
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
              {filteredSavedRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={5 + (hasSubaccounts ? 1 : 0) + (hasAnyDiscount ? 1 : 0)}
                    className="px-3 py-6 text-center text-xs text-muted-foreground"
                  >
                    No BOM items match your current filter.{" "}
                    <button type="button" onClick={resetBomFilter} className="link">
                      Clear filter
                    </button>
                  </td>
                </tr>
              ) : (
                filteredSavedRows.map((row) => {
                  const title = conciseProductLabel({ productName: row.productName, description: row.description })
                  const trimmedDesc = row.description.trim()
                  const hasMarkdownOrMultiline = trimmedDesc.includes("\n") || /[*_`#+~]/.test(trimmedDesc)
                  const hasDetailDesc =
                    trimmedDesc.length > 0 &&
                    (trimmedDesc.toLowerCase() !== title.toLowerCase() || hasMarkdownOrMultiline)
                  const canToggleExpand = hasDetailDesc && (trimmedDesc.length > 140 || trimmedDesc.includes("\n"))
                  const expanded = expandedIds.has(row.id)
                  const rowDiscountCents = effectiveRowDiscountCents(row, unitPriceTaxInclusive)
                  const catLabel = resolveCategoryName(row.productCode, productCategories)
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
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canOpenRecord(links, "product", row.productId) ? (
                            <Link href={`/products/${row.productId}`} className="font-medium link">
                              {title}
                            </Link>
                          ) : (
                            <span className="font-medium">{title}</span>
                          )}
                          {catLabel ? (
                            <Badge variant="secondary" className="h-5 px-1.5 text-[10px] font-medium">
                              {catLabel}
                            </Badge>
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
                            <QuotationDescription
                              value={trimmedDesc}
                              className={cn("text-xs text-muted-foreground", !expanded && "line-clamp-3")}
                            />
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
                })
              )}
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

      {/* Searchable, category-filterable Product Catalog Picker */}
      <ProductCatalogPicker
        open={pickerState.open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPickerState({ open: false })
        }}
        mode={pickerState.open ? pickerState.mode : "multi"}
        currency={currency}
        initialProducts={knownProducts}
        catalogTotal={catalogTotal}
        categories={productCategories}
        existingProductCounts={existingProductCounts}
        currentProductId={
          pickerState.open && pickerState.mode === "single"
            ? draft[pickerState.rowIndex]?.productId || undefined
            : undefined
        }
        onSearchCatalog={onSearchCatalog}
        onAddProducts={addCatalogProducts}
        onSelectProduct={(product) => {
          if (pickerState.open && pickerState.mode === "single") {
            selectProduct(pickerState.rowIndex, product)
          }
        }}
        onAddCustomItem={(initialDescription) => addCustomRow(initialDescription)}
      />
    </div>
  )
}
