/** Shared by manual primary-quote sync and the historical importer. */
export type QuoteProductLine = {
  productId: string | null
  description: string | null
  quantity: string
  unitPrice: string
  lineTotal: string
  netTotal?: string | null
  discount?: string | null
  accountId?: string | null
  quotationId?: string | null
  quotationLineItemId?: string | null
  projectNatureCode?: string | null
  uom: string | null
  productCategory: string | null
  sortOrder: number
}

export function projectQuoteProduct(
  line: QuoteProductLine,
  tenantId: string,
  funnelId: string
) {
  return {
    tenantId,
    funnelId,
    accountId: line.accountId ?? null,
    quotationId: line.quotationId ?? null,
    quotationLineItemId: line.quotationLineItemId ?? null,
    productId: line.productId,
    projectNatureCode: line.projectNatureCode ?? null,
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    discount: line.discount ?? "0",
    totalPrice: line.netTotal ?? line.lineTotal,
    uom: line.uom,
    productCategory: line.productCategory,
    sortOrder: line.sortOrder,
  }
}
