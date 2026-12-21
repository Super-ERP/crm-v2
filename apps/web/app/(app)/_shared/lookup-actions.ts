"use server"

import {
  searchAccountOptions,
  searchCatalogProducts,
  searchProductOptions,
  type Option,
  type ProductOption,
  type SearchCatalogProductsFilter,
} from "@/lib/lookups"

export async function searchAccountOptionsAction(
  search?: string
): Promise<Option[]> {
  return searchAccountOptions(search)
}

export async function searchProductOptionsAction(
  search?: string
): Promise<ProductOption[]> {
  return searchProductOptions(search)
}

export async function searchCatalogProductsAction(
  filter?: SearchCatalogProductsFilter
): Promise<{ items: ProductOption[]; total: number }> {
  return searchCatalogProducts(filter)
}
