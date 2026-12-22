import type { ProductCategory } from "@/app/(app)/settings/constants"
import type { ProductOption } from "@/lib/lookups"

export const ALL_CATEGORIES = "__all__"
export const UNCATEGORIZED_CATEGORY = "__uncategorized__"

/**
 * Merges tenant-configured product categories with any unconfigured productCode
 * values observed on loaded products, preserving configured order and subcategories.
 */
export function deriveCatalogCategories(
  products: ProductOption[],
  configuredCategories: ProductCategory[] = []
): ProductCategory[] {
  const seen = new Set(configuredCategories.map((c) => c.code))
  const result: ProductCategory[] = configuredCategories.map((c) => ({
    code: c.code,
    name: c.name,
    subcategories: [...(c.subcategories ?? [])],
  }))

  for (const product of products) {
    const code = product.productCode?.trim()
    if (!code || seen.has(code)) continue
    seen.add(code)
    result.push({ code, name: code, subcategories: [] })
  }

  return result
}

export function resolveCategoryName(
  code: string | null | undefined,
  categories: ProductCategory[] = []
): string | null {
  if (!code) return null
  return categories.find((c) => c.code === code)?.name ?? code
}

export function resolveSubcategoryName(
  categoryCode: string | null | undefined,
  subcategoryCode: string | null | undefined,
  categories: ProductCategory[] = []
): string | null {
  if (!subcategoryCode) return null
  const category = categoryCode
    ? categories.find((c) => c.code === categoryCode)
    : undefined
  return (
    category?.subcategories?.find((s) => s.code === subcategoryCode)?.name ??
    subcategoryCode
  )
}

/**
 * Client-side multi-token search + category/subcategory filter for product catalogs.
 * Every whitespace-separated token must match at least one searchable field.
 */
export function filterCatalogProducts(
  products: ProductOption[],
  query: {
    search?: string
    category?: string
    subcategory?: string
  },
  categories: ProductCategory[] = []
): ProductOption[] {
  const categoryFilter = query.category?.trim() ?? ""
  const subcategoryFilter = query.subcategory?.trim() ?? ""
  const tokens = (query.search ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  const categoryMap = new Map<string, ProductCategory>()
  for (const cat of categories) categoryMap.set(cat.code, cat)

  return products.filter((p) => {
    const code = p.productCode?.trim() || null
    if (categoryFilter && categoryFilter !== ALL_CATEGORIES) {
      if (categoryFilter === UNCATEGORIZED_CATEGORY) {
        if (code) return false
      } else if (code !== categoryFilter) {
        return false
      }
    }

    if (subcategoryFilter && subcategoryFilter !== ALL_CATEGORIES) {
      if ((p.subcategory?.trim() || null) !== subcategoryFilter) return false
    }

    if (tokens.length === 0) return true

    const cat = code ? categoryMap.get(code) : undefined
    const sub =
      cat && p.subcategory
        ? cat.subcategories?.find((s) => s.code === p.subcategory)
        : undefined
    const haystack = [
      p.name,
      p.description,
      code,
      cat?.name,
      p.subcategory,
      sub?.name,
      p.uom,
    ]
      .filter((part): part is string => Boolean(part))
      .join(" ")
      .toLowerCase()

    return tokens.every((token) => haystack.includes(token))
  })
}

/**
 * Resolves a human-readable product label from loaded catalog products or row snapshot.
 * Never returns a raw UUID.
 */
export function resolveProductLabel(
  row: { productId: string; productName?: string | null },
  catalogProducts: ProductOption[]
): string | null {
  return (
    catalogProducts.find((p) => p.id === row.productId)?.name ??
    row.productName?.trim() ??
    null
  )
}

/**
 * Updates auto-filled descriptions when swapping catalog products,
 * while preserving custom user-edited descriptions.
 */
export function nextDescriptionOnProductSelect(
  currentDescription: string,
  previousProductName: string | null,
  nextProductName: string
): string {
  const trimmedCurrent = currentDescription.trim()
  if (!trimmedCurrent) return nextProductName
  if (
    previousProductName &&
    trimmedCurrent.toLowerCase() === previousProductName.trim().toLowerCase()
  ) {
    return nextProductName
  }
  return currentDescription
}
