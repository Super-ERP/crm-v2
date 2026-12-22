
import { notFound } from "next/navigation"

import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { listProductCodes, listCurrencies } from "@/lib/lookups"
import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { InlineTitle } from "@/components/inline-field"
import { Badge } from "@/components/ui/badge"
import { getProduct, listProductUsage, listProductDeals, updateProduct } from "../actions"
import { ProductDetailBody } from "../product-detail-body"

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [product, productCodes, currencies, usage, deals, ctx] = await Promise.all([
    getProduct(id),
    listProductCodes(),
    listCurrencies(),
    listProductUsage(id),
    listProductDeals(id),
    requireContext(),
  ])
  if (!product) notFound()

  const canUpdate = ctx.can(PERMISSIONS.PRODUCT_UPDATE)
  const codeName =
    productCodes.find((c) => c.code === product.productCode)?.name ?? null
  const productInput = {
    name: product.name,
    productCode: product.productCode,
    subcategory: product.subcategory,
    uom: product.uom,
    currency: product.currency,
    standardPrice: product.standardPrice,
    description: product.description,
    isActive: product.isActive,
  }

  async function renameProduct(next: string) {
    "use server"
    return updateProduct(id, { ...productInput, name: next })
  }

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Products", href: "/products" },
            { label: product.name },
          ]}
          title={product.name}
          titleSlot={
            <InlineTitle
              value={product.name}
              editable={canUpdate}
              label="product name"
              onSave={renameProduct}
            />
          }
          badges={
            <Badge variant={product.isActive ? "secondary" : "outline"}>
              {product.isActive ? "Active" : "Inactive"}
            </Badge>
          }
        />
        <ProductDetailBody
          product={product}
          codeName={codeName}
          usage={usage}
          deals={deals}
          productCodes={productCodes}
          currencies={currencies}
          canEdit={canUpdate}
        />
      </PageBody>
    </>
  )
}
