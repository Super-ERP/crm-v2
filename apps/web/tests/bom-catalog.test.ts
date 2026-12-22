import { describe, expect, it } from "vitest"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import type { ProductOption } from "@/lib/lookups"
import {
  ALL_CATEGORIES,
  UNCATEGORIZED_CATEGORY,
  deriveCatalogCategories,
  filterCatalogProducts,
  nextDescriptionOnProductSelect,
  resolveProductLabel,
} from "@/lib/bom-catalog"

const categories: ProductCategory[] = [
  {
    code: "COACHING",
    name: "Coaching",
    subcategories: [{ code: "DATA_ANALYTICS", name: "Data Analytics" }],
  },
  {
    code: "PS",
    name: "Professional Services",
    subcategories: [
      { code: "ADVISORY", name: "Advisory" },
      { code: "MANAGED_SERVICES", name: "Managed Services" },
    ],
  },
]

const catalog: ProductOption[] = [
  {
    id: "p1",
    name: "Coaching - Business Intelligence",
    description: "Executive BI coaching",
    standardPrice: "15000.00",
    currency: "USD",
    uom: "Day",
    productCode: "COACHING",
    subcategory: "DATA_ANALYTICS",
  },
  {
    id: "p2",
    name: "Managed Cloud Operations",
    description: "24x7 monitoring and patching",
    standardPrice: "7000.00",
    currency: "USD",
    uom: "Month",
    productCode: "PS",
    subcategory: "MANAGED_SERVICES",
  },
  {
    id: "p3",
    name: "Custom Hardware Kit",
    description: "Misc accessories",
    standardPrice: "1200.00",
    currency: "USD",
    uom: "Unit",
    productCode: "HW",
    subcategory: null,
  },
  {
    id: "p4",
    name: "Legacy Consulting",
    description: null,
    standardPrice: "3000.00",
    currency: "USD",
    uom: "Day",
    productCode: null,
    subcategory: null,
  },
]

describe("bom-catalog helpers", () => {
  it("preserves configured categories and appends unknown productCode entries", () => {
    const merged = deriveCatalogCategories(catalog, categories)
    expect(merged.map((c) => c.code)).toEqual(["COACHING", "PS", "HW"])
    expect(merged[1].name).toBe("Professional Services")
    expect(merged[2]).toEqual({ code: "HW", name: "HW", subcategories: [] })
  })

  it("filters by name, multi-token category+name search, category, subcategory, and uncategorized", () => {
    expect(
      filterCatalogProducts(catalog, { search: "intelligence" }, categories).map((p) => p.id)
    ).toEqual(["p1"])

    // Multi-word across resolved category name + product name
    expect(
      filterCatalogProducts(catalog, { search: "professional cloud" }, categories).map((p) => p.id)
    ).toEqual(["p2"])

    expect(
      filterCatalogProducts(catalog, { category: "PS" }, categories).map((p) => p.id)
    ).toEqual(["p2"])

    expect(
      filterCatalogProducts(
        catalog,
        { category: "PS", subcategory: "MANAGED_SERVICES" },
        categories
      ).map((p) => p.id)
    ).toEqual(["p2"])

    expect(
      filterCatalogProducts(
        catalog,
        { category: "PS", subcategory: "ADVISORY" },
        categories
      )
    ).toEqual([])

    expect(
      filterCatalogProducts(
        catalog,
        { category: UNCATEGORIZED_CATEGORY },
        categories
      ).map((p) => p.id)
    ).toEqual(["p4"])

    expect(
      filterCatalogProducts(catalog, { category: ALL_CATEGORIES }, categories)
    ).toHaveLength(4)
  })

  it("resolves human-readable product labels without leaking raw UUIDs", () => {
    expect(resolveProductLabel({ productId: "p1", productName: "Fallback" }, catalog)).toBe(
      "Coaching - Business Intelligence"
    )
    expect(
      resolveProductLabel(
        { productId: "1542ebbf-f306-5713-96de-b037d978cc67", productName: "Saved Name" },
        catalog
      )
    ).toBe("Saved Name")
    expect(
      resolveProductLabel(
        { productId: "1542ebbf-f306-5713-96de-b037d978cc67", productName: null },
        catalog
      )
    ).toBeNull()
  })

  it("updates auto-filled descriptions when swapping products while preserving custom text", () => {
    expect(nextDescriptionOnProductSelect("", null, "Product B")).toBe("Product B")
    expect(nextDescriptionOnProductSelect("Product A", "Product A", "Product B")).toBe(
      "Product B"
    )
    expect(nextDescriptionOnProductSelect("Custom scope note", "Product A", "Product B")).toBe(
      "Custom scope note"
    )
  })
})
