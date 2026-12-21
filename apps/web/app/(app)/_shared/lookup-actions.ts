"use server"

import {
  searchAccountOptions,
  searchProductOptions,
  type Option,
  type ProductOption,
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
