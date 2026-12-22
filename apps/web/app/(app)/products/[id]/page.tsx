
import { notFound } from "next/navigation"

import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { listProductCodes, listCurrencies } from "@/lib/lookups"
import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { Badge } from "@/components/ui/badge"
import { formatMoney } from "@/lib/format"
import { getProduct, listProductUsage, listProductDeals } from "../actions"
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

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Products", href: "/products" },
            { label: product.name },
          ]}
          title={product.name}
          badges={
            <Badge variant={product.isActive ? "secondary" : "outline"}>
              {product.isActive ? "Active" : "Inactive"}
            </Badge>
          }
          meta={
            <>
              {product.productCode ? (
                <span>
                  <span className="font-mono">{product.productCode}</span>
                  {codeName ? ` · ${codeName}` : ""}
                </span>
              ) : null}
              <span className="tabular-nums">
                {formatMoney(product.standardPrice, product.currency)}
                {product.uom ? ` / ${product.uom}` : ""}
              </span>
            </>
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
