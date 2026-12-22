"use client"

import { CRM_TERMS } from "@/lib/crm-terminology"
import * as React from "react"
import { useDirectRecord } from "@/hooks/use-direct-record"
import { RecordHeaderActions } from "@/components/record-header-actions"
import {
  InlineComboboxField,
  InlineSelectField,
  InlineTextField,
} from "@/components/inline-field"
import { DEFAULT_CURRENCIES } from "@/lib/tenant-defaults"
import Link from "next/link"
import { toast } from "sonner"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { TabsContent, TabsList } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  rightHeader,
  moneyCell,
  linkCell,
} from "@/components/data-table"
import { StatusBadge } from "@/components/status-badge"
import {
  DetailAside,
  DetailCardHeader,
  DetailTabs,
  RelatedCard,
  CountTab,
  FieldRow,
} from "@/components/detail-page"
import { formatMoney } from "@/lib/format"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import {
  listProductUsagePage,
  updateProduct,
  type ProductRow,
  type ProductUsageRow,
  type ProductDealRow,
} from "./actions"

// Status pill: rendered by the app-wide <StatusBadge> tone map.

/**
 * Salesperson-friendly product detail: a left column with the price and key
 * facts in plain language, and a right column with tabs for the full details
 * and the quotations this product appears in (top 5, searchable).
 */
export function ProductDetailBody({
  product: initialProduct,
  codeName: initialCodeName,
  usage,
  deals,
  productCodes,
  currencies = DEFAULT_CURRENCIES,
  canEdit,
}: {
  product: ProductRow
  codeName: string | null
  usage: ProductUsageRow[]
  deals: ProductDealRow[]
  /** Product-line picker options for the inline category combobox. */
  productCodes: ProductCategory[]
  /** Tenant currency picklist for inline currency editing. */
  currencies?: string[]
  /** Gates every inline editor (PRODUCT_UPDATE, resolved server-side). */
  canEdit: boolean
}) {
  const direct = useDirectRecord<ProductRow>({
    initial: initialProduct,
    onSave: (draft) => updateProduct(initialProduct.id, draft),
  })
  const product = direct.record
  const inUse = usage.length > 0 || deals.length > 0
  const currencyItems = React.useMemo(
    () => (currencies.includes(product.currency) ? currencies : [...currencies, product.currency]).map((c) => ({ value: c, label: c })),
    [currencies, product.currency]
  )
  const codeName = productCodes.find(category => category.code === product.productCode)?.name ?? initialCodeName
  const saveField = (patch: Partial<ProductRow>) => direct.savePatch(patch)
  async function toggleActive(next: boolean) {
    const ok = await saveField({ isActive: next })
    if (ok) {
      toast.success(
        next
          ? "Product reactivated for quotations"
          : "Product retired from new quotations"
      )
    }
  }
  const loadUsage = React.useCallback((query:import("@/lib/table-pagination").ServerTableQuery)=>listProductUsagePage(initialProduct.id,query),[initialProduct.id])
  const [tab, setTab] = React.useState("usage")

  const codeOptions = React.useMemo(
    () => productCodes.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` })),
    [productCodes]
  )
  const subcategoryOptions = React.useMemo(() => {
    const category = productCodes.find((candidate) => candidate.code === product.productCode)
    return (category?.subcategories ?? []).map((subcategory) => ({
      value: subcategory.code,
      label: `${subcategory.code} · ${subcategory.name}`,
    }))
  }, [product.productCode, productCodes])
  const subcategoryName = React.useMemo(
    () =>
      productCodes
        .find((category) => category.code === product.productCode)
        ?.subcategories.find((subcategory) => subcategory.code === product.subcategory)
        ?.name ?? null,
    [product.productCode, product.subcategory, productCodes]
  )

  const dealColumns = React.useMemo<ColumnDef<ProductDealRow>[]>(
    () => [
      {
        accessorKey: "opportunityName",
        header: ({ column }) => <SortableHeader column={column} title="Opportunity" />,
        cell: ({ row }) =>
          row.original.opportunityId ? (
            <Link
              href={`/opportunities/${row.original.opportunityId}`}
              className="font-medium link"
            >
              {row.original.opportunityName ?? "—"}
            </Link>
          ) : (
            "—"
          ),
      },
      {
        accessorKey: "funnelName",
        header: "Funnel",
        cell: ({ row }) => (
          <Link href={`/funnel/${row.original.funnelId}`} className="link">
            {row.original.funnelName}
          </Link>
        ),
      },
      {
        accessorKey: "quantity",
        header: rightHeader("Qty"),
        cell: ({ row }) => (
          <div className="text-right tabular-nums">{Number(row.original.quantity)}</div>
        ),
      },
      {
        accessorKey: "unitPrice",
        header: rightHeader("Unit price"),
        cell: moneyCell<ProductDealRow>(
          (r) => r.unitPrice,
          (r) => r.currency
        ),
      },
    ],
    []
  )

  // Distinct pipelines this product appears in (via its quotations).
  const pipelines = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const u of usage) map.set(u.funnelId, u.funnelName)
    return [...map.entries()].map(([id, name]) => ({ id, name }))
  }, [usage])

  const usageColumns = React.useMemo<ColumnDef<ProductUsageRow>[]>(
    () => [
      {
        accessorKey: "quoteNumber",
        header: ({ column }) => <SortableHeader column={column} title="Quotation" />,
        cell: linkCell<ProductUsageRow>(
          (r) => `/quotations/${r.quotationId}`,
          (r) => r.quoteNumber
        ),
      },
      {
        accessorKey: "funnelName",
        header: "Funnel",
        cell: ({ row }) => (
          <Link
            href={`/funnel/${row.original.funnelId}`}
            className="link"
          >
            {row.original.funnelName}
          </Link>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "subtotal",
        accessorFn: (r) => r.netValue,
        header: rightHeader("Net total (excl. tax)"),
        cell: moneyCell<ProductUsageRow>(
          (r) => r.netValue,
          (r) => r.currency
        ),
      },
      {
        accessorKey: "total",
        header: rightHeader("Total (incl. tax)"),
        cell: moneyCell<ProductUsageRow>(
          (r) => r.total,
          (r) => r.currency
        ),
      },
    ],
    []
  )

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left column — single consolidated Details card */}
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="product"
            eyebrow="Product"
            title="Details"
            actions={
              <RecordHeaderActions
                canEdit={canEdit}
                saving={direct.saving}
                voidTarget={canEdit ? { type: "product", id: initialProduct.id } : undefined}
                allowVoid={canEdit && !inUse}
                menuItems={
                  canEdit ? (
                    <DropdownMenuItem onClick={() => { void toggleActive(!product.isActive) }}>
                      {product.isActive ? "Retire product" : "Reactivate product"}
                    </DropdownMenuItem>
                  ) : undefined
                }
              />
            }
          />
          {direct.error ? <p role="alert" className="px-6 text-sm text-destructive">{direct.error}</p> : null}
          <CardContent className="grid gap-4 text-sm">
            <div className="grid gap-1">
              <InlineTextField
                value={product.standardPrice}
                display={
                  <span className="text-2xl font-semibold tabular-nums">
                    {formatMoney(product.standardPrice, product.currency)}
                  </span>
                }
                editable={canEdit}
                type="number"
                label="standard price"
                onSave={(next) => saveField({ standardPrice: next })}
              />
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>{product.uom ? `per ${product.uom}` : "Standard price"}</span>
                <span>·</span>
                <InlineSelectField
                  value={product.currency}
                  editable={canEdit}
                  label="Currency"
                  options={currencyItems}
                  className="w-auto min-h-6 py-0 text-xs"
                  onSave={(next) => { if (next) return saveField({ currency: next }) }}
                />
              </div>
            </div>

            <Separator />

            <div className="grid gap-3">
              <FieldRow label="Active">
                {canEdit ? (
                  <Switch
                    checked={product.isActive}
                    disabled={direct.saving}
                    onCheckedChange={(v) => { void toggleActive(v) }}
                    aria-label="Active"
                  />
                ) : product.isActive ? (
                  "Yes"
                ) : (
                  "No"
                )}
              </FieldRow>
              <FieldRow label="Description">
                <InlineTextField
                  value={product.description ?? ""}
                  display={
                    <span className="whitespace-pre-wrap text-muted-foreground">
                      {product.description || "No description added."}
                    </span>
                  }
                  editable={canEdit}
                  multiline
                  label="description"
                  placeholder="Add description…"
                  emptyText="No description added."
                  onSave={(next) => saveField({ description: next || null })}
                />
              </FieldRow>
              <FieldRow label={CRM_TERMS.productCategory}>
                <InlineComboboxField
                  value={product.productCode ?? ""}
                  display={
                    product.productCode ? (
                      <span>
                        <span className="font-mono text-xs">{product.productCode}</span>
                        {codeName ? (
                          <span className="text-muted-foreground"> · {codeName}</span>
                        ) : null}
                      </span>
                    ) : undefined
                  }
                  editable={canEdit}
                  label="product category"
                  options={[{ value: "", label: "None" }, ...codeOptions]}
                  onSave={(next) => saveField({ productCode: next || null, subcategory: null })}
                  placeholder="—"
                  searchPlaceholder="Search product categories…"
                  emptyMessage="No product categories configured."
                />
              </FieldRow>
              <FieldRow label={CRM_TERMS.productSubcategory}>
                <InlineComboboxField
                  value={product.subcategory ?? ""}
                  display={
                    product.subcategory ? (
                      <span>
                        {product.subcategory}
                        {subcategoryName ? (
                          <span className="text-muted-foreground"> · {subcategoryName}</span>
                        ) : null}
                      </span>
                    ) : undefined
                  }
                  editable={canEdit}
                  label="product subcategory"
                  options={[{ value: "", label: "None" }, ...subcategoryOptions]}
                  searchPlaceholder="Search subcategories…"
                  emptyMessage="No product subcategories configured for this category."
                  onSave={(next) => saveField({ subcategory: next || null })}
                  placeholder="—"
                />
              </FieldRow>
              <FieldRow label={CRM_TERMS.unitOfMeasure}>
                <InlineTextField
                  value={product.uom ?? ""}
                  editable={canEdit}
                  label="unit"
                  onSave={(next) => saveField({ uom: next || null })}
                />
              </FieldRow>
            </div>
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            {
              kind: "quotation",
              label: "Used in quotations",
              count: usage.length,
              onSelect: () => setTab("usage"),
            },
            {
              kind: "funnel",
              label: "Funnels",
              count: pipelines.length,
              onSelect: () => setTab("usage"),
            },
          ]}
        />
      </DetailAside>

      {/* Right column — tabbed full details */}
      <DetailTabs value={tab} onValueChange={setTab}>
        <TabsList>
          <CountTab value="usage" count={usage.length}>
            Used in quotations
          </CountTab>
          <CountTab value="deals" count={deals.length}>
            On opportunities
          </CountTab>
        </TabsList>

        <TabsContent value="usage" className="mt-4">
          <DataTable
            columns={usageColumns}
            data={usage}
            tableId="product-usage"
            server={{total:usage.length,loadPage:loadUsage}}
            searchColumn="quoteNumber"
            searchPlaceholder="Search quotations…"
            emptyMessage="This product isn't on any quotations yet."
            pageSize={5}
          />
        </TabsContent>

        <TabsContent value="deals" className="mt-4">
          <DataTable
            columns={dealColumns}
            data={deals}
            tableId="product-deals"
            searchColumn="opportunityName"
            searchPlaceholder="Search opportunities…"
            emptyMessage="This product isn't on any opportunities yet."
            pageSize={5}
          />
        </TabsContent>
      </DetailTabs>
    </div>
  )
}
