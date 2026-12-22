"use client"

import { CRM_TERMS } from "@/lib/crm-terminology"
import * as React from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"
import { showActionError } from "@/lib/show-action-error"
import { useDialogOpen } from "@/hooks/use-dialog-open"

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DIALOG_FORM_BODY_CLASS,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { Combobox } from "@/components/ui/combobox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { createProduct, updateProduct, type ProductRow } from "./actions"
import { DEFAULT_CURRENCIES } from "@/lib/tenant-defaults"
import type { ProductCategory } from "@/app/(app)/settings/constants"

const schema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  productCode: z.string().optional(),
  subcategory: z.string().optional(),
  uom: z.string().optional(),
  currency: z
    .string()
    .trim()
    .min(1, "Required")
    .max(3, "3-letter code")
    .regex(/^[A-Za-z]{3}$/, "3-letter code"),
  standardPrice: z
    .string()
    .refine((v) => v === "" || Number(v) >= 0, "Enter a valid price"),
  description: z.string().optional(),
  isActive: z.boolean(),
})

type FormValues = z.infer<typeof schema>

function defaults(product?: ProductRow, currencies: string[] = DEFAULT_CURRENCIES): FormValues {
  return {
    name: product?.name ?? "",
    productCode: product?.productCode ?? "",
    subcategory: product?.subcategory ?? "",
    uom: product?.uom ?? "",
    currency: product?.currency ?? currencies[0] ?? "MYR",
    standardPrice: product?.standardPrice ?? "",
    description: product?.description ?? "",
    isActive: product?.isActive ?? true,
  }
}

type ProductFormProps = {
  product?: ProductRow
  /** Tenant product taxonomy (category + dependent subcategories). */
  productCodes: ProductCategory[]
  /** Tenant currency picklist (Settings → General); first = default. */
  currencies?: string[]
  trigger?: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onSaved?: () => void
}

export function ProductForm(props: ProductFormProps) {
  const [open, setOpen] = useDialogOpen(props.open, props.onOpenChange)
  const [busy, setBusy] = React.useState(false)
  const editing = !!props.product

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      {props.trigger ? <DialogTrigger render={props.trigger as React.ReactElement} /> : null}
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit product" : "New product"}</DialogTitle>
        </DialogHeader>
        {open ? (
          <ProductFormInner
            key={props.product?.id ?? "new"}
            {...props}
            setBusy={setBusy}
            setOpen={setOpen}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function ProductFormInner({
  product,
  productCodes,
  currencies = DEFAULT_CURRENCIES,
  onSaved,
  setBusy,
  setOpen,
}: ProductFormProps & {
  setBusy: (busy: boolean) => void
  setOpen: (open: boolean) => void
}) {
  const formId = React.useId()
  const editing = !!product

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: defaults(product, currencies),
  })
  const selectedProductCode = form.watch("productCode")

  // Include the product's stored code even if it's no longer in the picklist so
  // a stale value stays selectable.
  const codeItems = React.useMemo(() => {
    const items = [
      { value: "", label: "None" },
      ...productCodes.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` })),
    ]
    const current = product?.productCode
    if (current && !items.some((c) => c.value === current)) {
      items.push({ value: current, label: current })
    }
    return items
  }, [productCodes, product?.productCode])

  const subcategoryItems = React.useMemo(() => {
    const category = productCodes.find((candidate) => candidate.code === selectedProductCode)
    const items = [
      { value: "", label: "None" },
      ...(category?.subcategories ?? []).map((subcategory) => ({
        value: subcategory.code,
        label: `${subcategory.code} · ${subcategory.name}`,
      })),
    ]
    const current = product?.subcategory
    if (
      current &&
      selectedProductCode === product?.productCode &&
      !items.some((item) => item.value === current)
    ) {
      items.push({ value: current, label: current })
    }
    return items
  }, [productCodes, product?.productCode, product?.subcategory, selectedProductCode])

  const hasSubcategories = subcategoryItems.length > 1

  // Include the product's stored currency even if it's no longer in the
  // tenant picklist so a stale value stays selectable.
  const currencyItems = React.useMemo(() => {
    const current = product?.currency
    if (current && !currencies.includes(current)) return [...currencies, current]
    return currencies
  }, [currencies, product?.currency])

  async function onSubmit(values: FormValues) {
    const payload = {
      name: values.name,
      productCode: values.productCode?.trim() || null,
      subcategory: values.subcategory?.trim() || null,
      uom: values.uom?.trim() || null,
      currency: values.currency.toUpperCase(),
      standardPrice: values.standardPrice || "0",
      description: values.description?.trim() || null,
      isActive: values.isActive,
    }
    setBusy(true)
    try {
      const res = editing
        ? await updateProduct(product!.id, payload)
        : await createProduct(payload)
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(editing ? "Product updated" : "Product created")
      setOpen(false)
      onSaved?.()
    } finally {
      setBusy(false)
    }
  }

  const busy = form.formState.isSubmitting

  return (
    <>
      <Form {...form}>
        <form
          id={formId}
          onSubmit={form.handleSubmit(onSubmit)}
          className={DIALOG_FORM_BODY_CLASS}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Product name</FormLabel>
                <FormControl>
                  <Input
                    autoFocus
                    placeholder="e.g. Coaching – Business Intelligence"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="productCode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{CRM_TERMS.productCategory}</FormLabel>
                  <FormControl>
                    <Combobox
                      value={field.value ?? ""}
                      onChange={(value) => {
                        field.onChange(value)
                        form.setValue("subcategory", "", { shouldDirty: true })
                      }}
                      options={codeItems}
                      placeholder="Select category…"
                      searchPlaceholder="Search categories…"
                      emptyMessage="No categories found."
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="subcategory"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{CRM_TERMS.productSubcategory}</FormLabel>
                  <FormControl>
                    <Combobox
                      value={field.value ?? ""}
                      onChange={field.onChange}
                      options={subcategoryItems}
                      disabled={!selectedProductCode || !hasSubcategories}
                      placeholder={
                        !selectedProductCode
                          ? "Pick a category first"
                          : hasSubcategories
                            ? "Optional"
                            : "No subcategories"
                      }
                      searchPlaceholder="Search subcategories…"
                      emptyMessage="No subcategories found."
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField
              control={form.control}
              name="currency"
              render={({ field }) => (
                <FormItem>
                  <FormLabel required>Currency</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    items={currencyItems.map((c) => ({ value: c, label: c }))}
                  >
                    <FormControl>
                      <SelectTrigger width="full">
                        <SelectValue placeholder="Currency…" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {currencyItems.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="standardPrice"
              render={({ field }) => (
                <FormItem>
                  <FormLabel required>Standard price</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="0.00"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="uom"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{CRM_TERMS.unitOfMeasure}</FormLabel>
                  <FormControl>
                    <Input placeholder="Day, Month, Unit…" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <FormField
            control={form.control}
            name="description"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Description</FormLabel>
                <FormControl>
                  <Textarea
                    rows={3}
                    placeholder="Scope or deliverables…"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="isActive"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center justify-between gap-2 border-t pt-3">
                <FormLabel className="font-normal">Active</FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </FormItem>
            )}
          />
        </form>
      </Form>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={busy} />}>
          Cancel
        </DialogClose>
        <Button type="submit" form={formId} disabled={busy}>
          {busy ? "Saving…" : editing ? "Save changes" : "Create product"}
        </Button>
      </DialogFooter>
    </>
  )
}
