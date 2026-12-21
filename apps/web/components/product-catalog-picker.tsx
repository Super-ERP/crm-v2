"use client"

import * as React from "react"
import { Check, Package, Plus, Search, Unlink, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { formatMoney } from "@/lib/format"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import type { ProductOption, SearchCatalogProductsFilter } from "@/lib/lookups"
import {
  ALL_CATEGORIES,
  UNCATEGORIZED_CATEGORY,
  deriveCatalogCategories,
  filterCatalogProducts,
  resolveCategoryName,
  resolveSubcategoryName,
} from "@/lib/bom-catalog"

export type CatalogSelection = {
  product: ProductOption
  quantity: number
}

function parseQty(raw: string): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 1
  return Math.max(0.001, n)
}

export function ProductCatalogPicker({
  open,
  onOpenChange,
  mode,
  currency,
  initialProducts,
  catalogTotal,
  categories = [],
  existingProductCounts,
  currentProductId,
  onSearchCatalog,
  onAddProducts,
  onSelectProduct,
  onAddCustomItem,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "multi" | "single"
  currency: string
  initialProducts: ProductOption[]
  catalogTotal?: number
  categories?: ProductCategory[]
  existingProductCounts?: Record<string, number>
  currentProductId?: string
  onSearchCatalog?: (
    filter: SearchCatalogProductsFilter
  ) => Promise<{ items: ProductOption[]; total: number }>
  onAddProducts?: (items: CatalogSelection[]) => void
  onSelectProduct?: (product: ProductOption | null) => void
  onAddCustomItem?: (initialDescription?: string) => void
}) {
  const [search, setSearch] = React.useState("")
  const [category, setCategory] = React.useState<string>(ALL_CATEGORIES)
  const [subcategory, setSubcategory] = React.useState<string>(ALL_CATEGORIES)
  const [selected, setSelected] = React.useState<Map<string, CatalogSelection>>(
    () => new Map()
  )
  const [serverItems, setServerItems] = React.useState<ProductOption[] | null>(null)
  const [serverTotal, setServerTotal] = React.useState<number | null>(null)
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const requestIdRef = React.useRef(0)
  const searchInputRef = React.useRef<HTMLInputElement>(null)

  const useServerSearch = Boolean(
    onSearchCatalog &&
      catalogTotal != null &&
      catalogTotal > initialProducts.length
  )

  const allCategories = React.useMemo(
    () => deriveCatalogCategories(initialProducts, categories),
    [initialProducts, categories]
  )

  const hasUncategorized = React.useMemo(
    () =>
      useServerSearch ||
      initialProducts.some((p) => !p.productCode?.trim()),
    [initialProducts, useServerSearch]
  )

  const activeCategoryObj = React.useMemo(
    () =>
      category !== ALL_CATEGORIES && category !== UNCATEGORIZED_CATEGORY
        ? allCategories.find((c) => c.code === category) ?? null
        : null,
    [allCategories, category]
  )

  const [prevOpen, setPrevOpen] = React.useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) {
      setSearch("")
      setCategory(ALL_CATEGORIES)
      setSubcategory(ALL_CATEGORIES)
      setSelected(new Map())
      setServerItems(null)
      setServerTotal(null)
      setSearchError(null)
      setSearching(false)
    }
  }

  React.useEffect(() => {
    if (!open) {
      requestIdRef.current += 1
      return
    }
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open])

  React.useEffect(() => {
    if (!open || !useServerSearch || !onSearchCatalog) return
    const reqId = ++requestIdRef.current
    const timer = window.setTimeout(async () => {
      if (requestIdRef.current !== reqId) return
      setSearching(true)
      setSearchError(null)
      try {
        const res = await onSearchCatalog({
          search: search.trim() || undefined,
          productCode: category === ALL_CATEGORIES ? undefined : category,
          subcategory: subcategory === ALL_CATEGORIES ? undefined : subcategory,
          limit: 80,
        })
        if (requestIdRef.current !== reqId) return
        setServerItems(res.items)
        setServerTotal(res.total)
        setSearching(false)
      } catch (err) {
        if (requestIdRef.current !== reqId) return
        setSearchError(
          err instanceof Error ? err.message : "Could not search products."
        )
        setSearching(false)
      }
    }, 200)
    return () => window.clearTimeout(timer)
  }, [open, useServerSearch, onSearchCatalog, search, category, subcategory])

  const localFiltered = React.useMemo(
    () =>
      filterCatalogProducts(
        initialProducts,
        { search, category, subcategory },
        allCategories
      ),
    [initialProducts, search, category, subcategory, allCategories]
  )

  const displayedProducts = useServerSearch && serverItems !== null
    ? serverItems
    : localFiltered

  const effectiveTotal = useServerSearch
    ? (serverTotal ?? catalogTotal ?? displayedProducts.length)
    : localFiltered.length

  const hasFilters =
    search.trim().length > 0 ||
    category !== ALL_CATEGORIES ||
    subcategory !== ALL_CATEGORIES

  const selectedCount = selected.size
  const selectedTotal = React.useMemo(() => {
    let sum = 0
    for (const entry of selected.values()) {
      const price = Number(entry.product.standardPrice)
      if (Number.isFinite(price)) {
        sum += Math.round(price * entry.quantity * 100)
      }
    }
    return (sum / 100).toFixed(2)
  }, [selected])

  function handleCategoryChange(next: string) {
    setCategory(next)
    setSubcategory(ALL_CATEGORIES)
  }

  function clearFilters() {
    setSearch("")
    setCategory(ALL_CATEGORIES)
    setSubcategory(ALL_CATEGORIES)
    searchInputRef.current?.focus()
  }

  function toggleProduct(product: ProductOption) {
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(product.id)) {
        next.delete(product.id)
      } else {
        next.set(product.id, { product, quantity: 1 })
      }
      return next
    })
  }

  function updateQuantity(productId: string, raw: string) {
    const qty = parseQty(raw)
    setSelected((prev) => {
      const existing = prev.get(productId)
      if (!existing) return prev
      const next = new Map(prev)
      next.set(productId, { ...existing, quantity: qty })
      return next
    })
  }

  function handleConfirmAdd() {
    if (selected.size === 0) return
    onAddProducts?.(Array.from(selected.values()))
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide" className="gap-0 overflow-hidden p-0">
        {/* Sticky search & category header */}
        <div className="grid gap-3 border-b px-5 pt-5 pb-3.5">
          <DialogHeader className="gap-1">
            <DialogTitle>
              {mode === "multi"
                ? "Add products from catalog"
                : "Select catalog product"}
            </DialogTitle>
            <DialogDescription>
              {mode === "multi"
                ? "Search and filter by category, pick one or more items, and set quantities before adding."
                : "Search the catalog to link or swap this BOM line item."}
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by product name, category, subcategory, or UOM…"
              aria-label="Search catalog products"
              className="h-9 pr-8 pl-8 text-sm"
            />
            {search ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearch("")
                  searchInputRef.current?.focus()
                }}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          {allCategories.length > 0 || hasUncategorized ? (
            <div className="grid gap-2">
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Filter by product category"
              >
                <CategoryPill
                  active={category === ALL_CATEGORIES}
                  onClick={() => handleCategoryChange(ALL_CATEGORIES)}
                >
                  All
                </CategoryPill>
                {allCategories.map((cat) => (
                  <CategoryPill
                    key={cat.code}
                    active={category === cat.code}
                    onClick={() => handleCategoryChange(cat.code)}
                  >
                    {cat.name}
                  </CategoryPill>
                ))}
                {hasUncategorized ? (
                  <CategoryPill
                    active={category === UNCATEGORIZED_CATEGORY}
                    onClick={() => handleCategoryChange(UNCATEGORIZED_CATEGORY)}
                  >
                    Uncategorized
                  </CategoryPill>
                ) : null}
              </div>

              {activeCategoryObj &&
              activeCategoryObj.subcategories &&
              activeCategoryObj.subcategories.length > 0 ? (
                <div
                  className="flex flex-wrap items-center gap-1.5 pl-0.5"
                  role="group"
                  aria-label="Filter by subcategory"
                >
                  <span className="mr-0.5 text-[11px] font-medium text-muted-foreground">
                    Subcategory:
                  </span>
                  <CategoryPill
                    size="xs"
                    active={subcategory === ALL_CATEGORIES}
                    onClick={() => setSubcategory(ALL_CATEGORIES)}
                  >
                    All {activeCategoryObj.name}
                  </CategoryPill>
                  {activeCategoryObj.subcategories.map((sub) => (
                    <CategoryPill
                      key={sub.code}
                      size="xs"
                      active={subcategory === sub.code}
                      onClick={() => setSubcategory(sub.code)}
                    >
                      {sub.name}
                    </CategoryPill>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {searching
                ? "Searching catalog…"
                : searchError
                  ? searchError
                  : useServerSearch && effectiveTotal > displayedProducts.length
                    ? `Showing ${displayedProducts.length} of ${effectiveTotal} — refine search or category`
                    : `${effectiveTotal} product${effectiveTotal === 1 ? "" : "s"}`}
            </span>
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs font-medium text-primary hover:underline"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </div>

        {/* Scrollable product list */}
        <div className="max-h-[46svh] divide-y overflow-y-auto">
          {mode === "single" && currentProductId ? (
            <button
              type="button"
              onClick={() => {
                onSelectProduct?.(null)
                onOpenChange(false)
              }}
              className="flex w-full items-center gap-2.5 px-5 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Unlink className="size-3.5 shrink-0" />
              <span>Use as custom item (unlink from catalog)</span>
            </button>
          ) : null}

          {displayedProducts.length === 0 ? (
            <div className="grid justify-items-center gap-3 px-6 py-10 text-center">
              <div className="grid gap-1">
                <p className="text-sm font-medium text-foreground">
                  {searching ? "Searching…" : "No products match your search."}
                </p>
                <p className="text-xs text-muted-foreground">
                  Try clearing filters or add a one-off custom item to the BOM.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {hasFilters ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                ) : null}
                {mode === "multi" && onAddCustomItem ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      onAddCustomItem(search.trim() || undefined)
                      onOpenChange(false)
                    }}
                  >
                    <Plus className="size-3.5" />
                    {search.trim()
                      ? `Add "${search.trim()}" as custom item`
                      : "Add custom item"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            displayedProducts.map((product) => {
              const catLabel = resolveCategoryName(
                product.productCode,
                allCategories
              )
              const subLabel = resolveSubcategoryName(
                product.productCode,
                product.subcategory,
                allCategories
              )
              const inBomCount = existingProductCounts?.[product.id] ?? 0
              const selection = selected.get(product.id)
              const isSelected = Boolean(selection)
              const isCurrent = mode === "single" && currentProductId === product.id
              const trimmedDesc = product.description?.trim() ?? ""
              const showDesc =
                trimmedDesc.length > 0 &&
                trimmedDesc.toLowerCase() !== product.name.trim().toLowerCase()

              return (
                <div
                  key={product.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (mode === "single") {
                      onSelectProduct?.(product)
                      onOpenChange(false)
                    } else {
                      toggleProduct(product)
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      if (mode === "single") {
                        onSelectProduct?.(product)
                        onOpenChange(false)
                      } else {
                        toggleProduct(product)
                      }
                    }
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 px-5 py-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/50",
                    (isSelected || isCurrent) && "bg-primary/5"
                  )}
                >
                  {mode === "multi" ? (
                    <Checkbox
                      checked={isSelected}
                      aria-label={`Select ${product.name}`}
                      onCheckedChange={() => toggleProduct(product)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <div className="flex size-5 shrink-0 items-center justify-center">
                      {isCurrent ? (
                        <Check className="size-4 text-primary" />
                      ) : (
                        <Package className="size-4 text-muted-foreground/70" />
                      )}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 grid gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">
                        {product.name}
                      </span>
                      {catLabel ? (
                        <Badge
                          variant="secondary"
                          className="h-5 px-1.5 text-[10px] font-medium"
                        >
                          {catLabel}
                        </Badge>
                      ) : null}
                      {subLabel ? (
                        <Badge
                          variant="outline"
                          className="h-5 px-1.5 text-[10px] font-normal text-muted-foreground"
                        >
                          {subLabel}
                        </Badge>
                      ) : null}
                      {inBomCount > 0 ? (
                        <Badge
                          variant="outline"
                          className="h-5 border-primary/30 bg-primary/10 px-1.5 text-[10px] font-medium text-primary"
                        >
                          In BOM ×{inBomCount}
                        </Badge>
                      ) : null}
                    </div>
                    {showDesc ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {trimmedDesc}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {mode === "multi" && isSelected && selection ? (
                      <div
                        className="flex items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <label
                          htmlFor={`picker-qty-${product.id}`}
                          className="text-[11px] text-muted-foreground"
                        >
                          Qty
                        </label>
                        <Input
                          id={`picker-qty-${product.id}`}
                          type="number"
                          min="0.001"
                          step="1"
                          value={String(selection.quantity)}
                          onChange={(e) =>
                            updateQuantity(product.id, e.target.value)
                          }
                          className="h-7 w-16 text-right text-xs tabular-nums"
                        />
                      </div>
                    ) : null}

                    <div className="min-w-[6.5rem] text-right tabular-nums">
                      <div className="text-sm font-medium text-foreground">
                        {formatMoney(
                          product.standardPrice,
                          product.currency || currency
                        )}
                      </div>
                      {product.uom ? (
                        <div className="text-[11px] text-muted-foreground">
                          per {product.uom}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Sticky footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/40 px-5 py-3">
          <div>
            {mode === "multi" && onAddCustomItem ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onAddCustomItem(search.trim() || undefined)
                  onOpenChange(false)
                }}
              >
                <Plus className="size-3.5" />
                Custom item
              </Button>
            ) : mode === "single" && currentProductId ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onSelectProduct?.(null)
                  onOpenChange(false)
                }}
              >
                <Unlink className="size-3.5" />
                Use as custom item
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {mode === "multi" && selectedCount > 0 ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                <strong className="font-semibold text-foreground">
                  {selectedCount} selected
                </strong>{" "}
                · {formatMoney(selectedTotal, currency)}
              </span>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            {mode === "multi" ? (
              <Button
                type="button"
                size="sm"
                disabled={selectedCount === 0}
                onClick={handleConfirmAdd}
              >
                {selectedCount === 0
                  ? "Add products"
                  : `Add ${selectedCount} product${selectedCount === 1 ? "" : "s"}`}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function CategoryPill({
  active,
  onClick,
  size = "sm",
  children,
}: {
  active: boolean
  onClick: () => void
  size?: "sm" | "xs"
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center rounded-full border font-medium transition-colors",
        size === "sm" ? "h-7 px-2.5 text-xs" : "h-6 px-2 text-[11px]",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
    >
      {children}
    </button>
  )
}
