"use client"

import { LineMoveButtons } from "@/components/line-move-buttons"
import * as React from "react"
import { useForm, useFieldArray, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { showActionError } from "@/lib/show-action-error"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { QuotationDescriptionEditor } from "@/components/quotation-description"
import { Separator } from "@/components/ui/separator"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Combobox } from "@/components/ui/combobox"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { formatMoney } from "@/lib/format"
import { toDateString } from "@/lib/dates"
import {
  quotationLineSchema,
  headerDiscountSchema,
} from "@/lib/validation-quotation"
import { computeQuotation } from "@/server/services/quotation-math"
import {
  QUOTATION_CONTENT_LIMITS,
  snapshotQuotationLineDescription,
} from "@/lib/quotation-content"
import type { ProductOption } from "@/lib/lookups"
import {
  createQuotation,
  getQuotationFormMeta,
  getFunnelProductsForQuotationImport,
  type QuotationAccountFamilyOption,
  type QuotationContactOption,
  type QuotationRow,
  type TaxOption,
} from "./actions"

const NO_TAX = "__none__"
/** Sentinel: leave project nature to the funnel's default (server inherits it). */
const INHERIT_PROJECT_NATURE = "__inherit__"
/** Sentinel: a free-text line with no linked product. */
const NO_PRODUCT = "__custom__"
const NO_CONTACT = "__none__"
const NO_SUBACCOUNT = "__header__"

const schema = z.object({
  funnelId: z.string().trim().min(1, "Select a funnel"),
  currency: z.string().min(1, "Currency is required"),
  taxSettingId: z.string(),
  projectNatureCode: z.string(),
  validUntil: z.string(),
  notes: z.string().max(QUOTATION_CONTENT_LIMITS.notes, "Notes must be 2000 characters or fewer"),
  delivery: z.string().max(QUOTATION_CONTENT_LIMITS.delivery, "Delivery must be 500 characters or fewer"),
  paymentTerm: z.string().max(QUOTATION_CONTENT_LIMITS.paymentTerm, "Payment term must be 120 characters or fewer"),
  billToAccountId: z.string(),
  attentionContactId: z.string(),
  headerDiscount: headerDiscountSchema,
  lines: z.array(quotationLineSchema).min(1, "Add at least one line item"),
})

type FormValues = z.infer<typeof schema>

function isFormDraft(value: unknown): value is FormValues {
  if (!value || typeof value !== "object") return false
  const draft = value as Record<string, unknown>
  const stringFields = [
    "funnelId",
    "currency",
    "taxSettingId",
    "projectNatureCode",
    "validUntil",
    "notes",
    "delivery",
    "paymentTerm",
    "billToAccountId",
    "attentionContactId",
    "headerDiscount",
  ]
  if (!stringFields.every((field) => typeof draft[field] === "string")) return false
  if (!Array.isArray(draft.lines)) return false

  return draft.lines.every((line) => {
    if (!line || typeof line !== "object") return false
    const item = line as Record<string, unknown>
    return [
      "productId",
      "projectNatureCode",
      "uom",
      "description",
      "quantity",
      "unitPrice",
      "discountAmount",
    ].every((field) => typeof item[field] === "string")
  })
}

export type OpportunityOption = { id: string; name: string; currency?: string }
export type ProjectNatureOption = { code: string; name: string }

/**
 * Shared quotation CREATE form with the full line-item table. Rendered on the
 * `/quotations/new` page (reached from the Quotations list and the funnel's
 * "New quotation", the latter passing `?funnelId=` to pre-bind the funnel).
 * When `funnelId` is fixed the funnel picker is hidden and bound.
 */
export function QuotationCreateForm({
  taxOptions,
  taxInclusive,
  projectNatures = [],
  products = [],
  funnels,
  funnelId,
  defaultOpportunityId,
  defaultBillToAccountId,
  initialBillToAccounts = [],
  initialAccountFamily = [],
  draftNamespace,
  currency,
  currencies = [],
  defaultValidUntil,
  contacts = [],
  defaultAttentionContactId = null,
  quoteDefaults = { notes: null, delivery: null, paymentTerm: null },
  submitLabel = "Create quotation",
  onCancel,
  onCreated,
}: {
  taxOptions: TaxOption[]
  taxInclusive: boolean
  /** Tenant project-nature picklist; empty hides the picker. */
  projectNatures?: ProjectNatureOption[]
  /** Active catalog products for the line-item picker. */
  products?: ProductOption[]
  /** Picker options. Omit/empty when `funnelId` is fixed. */
  funnels?: OpportunityOption[]
  /** Pre-bound funnel; when set the picker is hidden. */
  funnelId?: string
  /** Pre-selected funnel in the picker (picker stays visible/editable). */
  defaultOpportunityId?: string
  defaultBillToAccountId?: string
  initialBillToAccounts?: { id: string; name: string }[]
  initialAccountFamily?: QuotationAccountFamilyOption[]
  /** Tenant/user scope for keeping resumable form values separate. */
  draftNamespace: string
  currency?: string
  currencies?: string[]
  /** Prefill for "Valid until" (tenant default validity), YYYY-MM-DD. */
  defaultValidUntil?: string | null
  contacts?: QuotationContactOption[]
  defaultAttentionContactId?: string | null
  quoteDefaults?: { notes: string | null; delivery: string | null; paymentTerm: string | null }
  submitLabel?: string
  onCancel?: () => void
  onCreated?: (quotation: QuotationRow) => void
}) {
  const fixedOpportunity = !!funnelId
  const [busy, setBusy] = React.useState(false)
  const [draftReady, setDraftReady] = React.useState(false)
  const [draftStatus, setDraftStatus] = React.useState("")
  const draftKey = `crm:quotation-create:draft:${draftNamespace}:${funnelId ?? defaultOpportunityId ?? "new"}`

  const defaultTaxId =
    taxOptions.find((t) => t.isDefault)?.id ?? NO_TAX

  const defaultValues: FormValues = {
    funnelId: funnelId ?? defaultOpportunityId ?? "",
    currency:
      funnels?.find((funnel) => funnel.id === (funnelId ?? defaultOpportunityId))?.currency ??
      currency ??
      currencies[0] ??
      "MYR",
    taxSettingId: defaultTaxId,
    projectNatureCode: INHERIT_PROJECT_NATURE,
    validUntil: defaultValidUntil ?? "",
    notes: quoteDefaults.notes ?? "",
    delivery: quoteDefaults.delivery ?? "",
    paymentTerm: quoteDefaults.paymentTerm ?? "",
    billToAccountId: defaultBillToAccountId ?? "__funnel__",
    attentionContactId: defaultAttentionContactId ?? NO_CONTACT,
    headerDiscount: "0",
    lines: [
      {
        accountId: "",
        productId: "",
        projectNatureCode: "",
        uom: "",
        description: "",
        quantity: "1",
        unitPrice: "0",
        discountAmount: "0",
      },
    ],
  }

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    mode: "onBlur",
    defaultValues,
  })

  React.useEffect(() => {
    try {
      const rawDraft = window.sessionStorage.getItem(draftKey)
      if (rawDraft) {
        const parsed: unknown = JSON.parse(rawDraft)
        if (isFormDraft(parsed)) {
          form.reset(parsed)
          setDraftStatus("Unsaved quotation progress restored from this tab.")
        } else {
          window.sessionStorage.removeItem(draftKey)
        }
      }
    } catch {
      setDraftStatus("This tab could not restore saved quotation progress.")
    }
    setDraftReady(true)
  }, [draftKey, form])

  React.useEffect(() => {
    if (!draftReady) return
    const subscription = form.watch((values) => {
      try {
        window.sessionStorage.setItem(draftKey, JSON.stringify(values))
        setDraftStatus("Progress is saved in this tab as you work.")
      } catch {
        setDraftStatus("Progress could not be saved in this tab.")
      }
    })
    return () => subscription.unsubscribe()
  }, [draftKey, draftReady, form])

  const { fields, append, remove, move } = useFieldArray({
    control: form.control,
    name: "lines",
  })

  const watchedFunnelId = useWatch({ control: form.control, name: "funnelId" })
  const watchedBillToAccountId = useWatch({ control: form.control, name: "billToAccountId" })
  const [billToAccounts, setBillToAccounts] = React.useState<{ id: string; name: string }[]>(initialBillToAccounts)
  const [accountFamily, setAccountFamily] = React.useState<QuotationAccountFamilyOption[]>(initialAccountFamily)
  const [billingLoading, setBillingLoading] = React.useState(false)
  const [availableContacts, setAvailableContacts] = React.useState(contacts)
  const renderedContacts = watchedFunnelId ? availableContacts : []
  const hasSubaccounts = accountFamily.length > 1

  React.useEffect(() => {
    let active = true
    if (!watchedFunnelId) {
      form.setValue("attentionContactId", NO_CONTACT)
      setAccountFamily([])
      return () => {
        active = false
      }
    }
    setBillingLoading(true)
    React.startTransition(() => {
      void getQuotationFormMeta(watchedFunnelId, watchedBillToAccountId === "__funnel__" ? null : watchedBillToAccountId).then((meta) => {
        if (!active) return
        setBillToAccounts(meta.billToAccounts)
        setAccountFamily(meta.accountFamily)
        setAvailableContacts(meta.contacts)
        const currentContactId = form.getValues("attentionContactId")
        if (!meta.contacts.some((contact) => contact.id === currentContactId)) {
          form.setValue("attentionContactId", meta.defaultAttentionContactId ?? NO_CONTACT)
        }
      }).catch(() => { if (active) { setAvailableContacts([]); setAccountFamily([]); form.setValue("billToAccountId", "__funnel__"); toast.error("Could not load billing contacts") } })
        .finally(() => { if (active) setBillingLoading(false) })
    })
    return () => { active = false }
  }, [form, watchedFunnelId, watchedBillToAccountId])

  const [importingProducts, setImportingProducts] = React.useState(false)

  async function onImportFromFunnelProducts() {
    if (!watchedFunnelId) {
      toast.error("Select a funnel first.")
      return
    }
    setImportingProducts(true)
    const res = await getFunnelProductsForQuotationImport(watchedFunnelId)
    setImportingProducts(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    if (res.data.length === 0) {
      toast.info("Deal Scope is empty.")
      return
    }
    const mapped = res.data.map((r) => ({
      accountId: r.accountId ?? "",
      productId: r.productId ?? "",
      projectNatureCode: r.projectNatureCode ?? "",
      uom: r.uom ?? "",
      description: r.description,
      quantity: Number(r.quantity).toString(),
      unitPrice: Number(r.unitPrice).toString(),
      discountAmount: Number(r.discountAmount || 0).toString(),
    }))
    const current = form.getValues("lines")
    const onlyEmptyStub =
      current.length === 1 &&
      !current[0].description.trim() &&
      !current[0].productId &&
      Number(current[0].unitPrice || 0) === 0
    if (onlyEmptyStub) {
      form.setValue("lines", mapped, { shouldDirty: true, shouldValidate: true })
    } else {
      append(mapped)
    }
    toast.success(`Imported ${mapped.length} item${mapped.length === 1 ? "" : "s"} from Deal Scope`)
  }

  // Product picker items + a helper that fills a line from the chosen product.
  const productItems = React.useMemo(
    () => [
      { value: NO_PRODUCT, label: "Custom line (no product)" },
      ...products.map((p) => ({ value: p.id, label: p.name })),
    ],
    [products]
  )
  const applyProduct = React.useCallback(
    (index: number, productId: string) => {
      if (productId === NO_PRODUCT) {
        form.setValue(`lines.${index}.productId`, "")
        return
      }
      const p = products.find((x) => x.id === productId)
      if (!p) return
      form.setValue(`lines.${index}.productId`, p.id)
      form.setValue(
        `lines.${index}.description`,
        snapshotQuotationLineDescription({ productDescription: p.description, productName: p.name }),
        {
        shouldValidate: true,
        }
      )
      form.setValue(
        `lines.${index}.unitPrice`,
        Number(p.standardPrice).toString(),
        { shouldValidate: true }
      )
      form.setValue(`lines.${index}.uom`, p.uom ?? "")
    },
    [products, form]
  )

  const watchedLines = useWatch({ control: form.control, name: "lines" })
  const watchedTaxId = useWatch({ control: form.control, name: "taxSettingId" })
  // The form currency (picked or inherited from the Funnel); the `currency` prop is only a default.
  const displayCurrency = useWatch({ control: form.control, name: "currency" }) || currency || ""
  const watchedDiscount = useWatch({
    control: form.control,
    name: "headerDiscount",
  })
  const ratePercent =
    watchedTaxId && watchedTaxId !== NO_TAX
      ? taxOptions.find((t) => t.id === watchedTaxId)?.ratePercent ?? "0"
      : "0"

  const totals = React.useMemo(
    () =>
      computeQuotation({
        lines: (watchedLines ?? []).map((l) => ({
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountAmount: l.discountAmount,
        })),
        ratePercent,
        headerDiscount: watchedDiscount || "0",
        taxInclusive,
      }),
    [watchedLines, ratePercent, watchedDiscount, taxInclusive]
  )

  async function onSubmit(values: FormValues) {
    setBusy(true)
    const res = await createQuotation({
      funnelId: values.funnelId,
      currency: values.currency,
      taxSettingId:
        values.taxSettingId === NO_TAX ? null : values.taxSettingId,
      projectNatureCode:
        values.projectNatureCode === INHERIT_PROJECT_NATURE
          ? null
          : values.projectNatureCode,
      validUntil: values.validUntil || null,
      notes: values.notes || null,
      delivery: values.delivery || null,
      paymentTerm: values.paymentTerm || null,
      billToAccountId: values.billToAccountId === "__funnel__" ? null : values.billToAccountId,
      attentionContactId:
        values.attentionContactId === NO_CONTACT
          ? null
          : values.attentionContactId || null,
      headerDiscount: values.headerDiscount || "0",
      lines: values.lines.map((l) => ({
        accountId: l.accountId || null,
        productId: l.productId || null,
        projectNatureCode: l.projectNatureCode || null,
        uom: l.uom || null,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount || "0",
      })),
    })
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    try {
      window.sessionStorage.removeItem(draftKey)
    } catch {
      // A saved browser draft is optional; quote creation has already succeeded.
    }
    setDraftStatus("")
    toast.success("Quotation created")
    onCreated?.(res.data)
  }

  return (
    <Form {...form}>
      {/* Record-page anatomy (same as the quotation detail): wide left column
          for details + the line table, right rail for totals + actions. */}
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className="grid items-start gap-6 lg:grid-cols-4"
      >
        <div className="grid min-w-0 gap-6 lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
          {!fixedOpportunity ? (
            <FormField
              control={form.control}
              name="funnelId"
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel required>Funnel</FormLabel>
                  <FormControl>
                    <Combobox
                      value={field.value}
                      onChange={(value) => {
                        field.onChange(value)
                        if (!form.formState.dirtyFields.currency) {
                          form.setValue(
                            "currency",
                            funnels?.find((funnel) => funnel.id === value)?.currency ??
                              currencies[0] ??
                              "MYR"
                          )
                        }
                      }}
                      options={(funnels ?? []).map((o) => ({
                        value: o.id,
                        label: o.name,
                      }))}
                      placeholder="Select a funnel…"
                      searchPlaceholder="Search funnels…"
                      emptyMessage="No funnels found."
                      aria-invalid={!!fieldState.error}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}

          <FormField
            control={form.control}
            name="currency"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Currency</FormLabel>
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  items={currencies.map((value) => ({ value, label: value }))}
                >
                  <FormControl>
                    <SelectTrigger width="full">
                      <SelectValue placeholder="Pick a currency…" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {currencies.map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />

          {hasSubaccounts ? (
            <FormField
              control={form.control}
              name="billToAccountId"
              render={({ field }) => (
                <FormItem className="sm:col-span-2">
                  <FormLabel>Client / Bill To account</FormLabel>
                  <FormControl>
                    <Combobox
                      value={field.value}
                      onChange={(value) => { field.onChange(value); form.setValue("attentionContactId", NO_CONTACT) }}
                      options={[{ value: "__funnel__", label: "Parent account (same as funnel)" }, ...billToAccounts.map(account => ({ value: account.id, label: account.name }))]}
                      disabled={!watchedFunnelId || billingLoading}
                      placeholder="Select client / billing account…"
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Pick the parent or specific subaccount this quotation bills to (updates quotation code when billed to a subaccount).</p>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}

          <details className="rounded-md border px-4 py-3 sm:col-span-2">
            <summary className="cursor-pointer font-medium marker:text-muted-foreground">
              Optional quotation settings
              <span className="mt-1 block text-xs font-normal text-muted-foreground">
                Defaults are applied. Open to change tax, validity, contact, discount, or customer terms.
              </span>
            </summary>
            <div className="grid gap-4 pt-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="taxSettingId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Tax setting</FormLabel>
                <Select
                  value={field.value}
                  onValueChange={(v) => field.onChange(v ?? NO_TAX)}
                  items={[
                    { value: NO_TAX, label: "No tax" },
                    ...taxOptions.map((t) => ({
                      value: t.id,
                      label: `${t.name} (${Number(t.ratePercent).toFixed(2)}%)`,
                    })),
                  ]}
                >
                  <FormControl>
                    <SelectTrigger width="full">
                      <SelectValue placeholder="No tax" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value={NO_TAX}>No tax</SelectItem>
                    {taxOptions.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name} ({Number(t.ratePercent).toFixed(2)}%)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />

          {projectNatures.length > 0 ? (
            <FormField
              control={form.control}
              name="projectNatureCode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Project nature</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={(v) =>
                      field.onChange(v ?? INHERIT_PROJECT_NATURE)
                    }
                    items={[
                      {
                        value: INHERIT_PROJECT_NATURE,
                        label: "Use funnel default",
                      },
                      ...projectNatures.map((p) => ({
                        value: p.code,
                        label: p.name,
                      })),
                    ]}
                  >
                    <FormControl>
                      <SelectTrigger width="full">
                        <SelectValue placeholder="Use funnel default" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value={INHERIT_PROJECT_NATURE}>
                        Use funnel default
                      </SelectItem>
                      {projectNatures.map((p) => (
                        <SelectItem key={p.code} value={p.code}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          ) : null}

          <FormField
            control={form.control}
            name="validUntil"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Valid until</FormLabel>
                <FormControl>
                  <Input type="date" min={toDateString()} {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

                {!hasSubaccounts ? (
                <FormField
                  control={form.control}
                  name="billToAccountId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Bill To</FormLabel>
                      <FormControl>
                        <Combobox
                          value={field.value}
                          onChange={(value) => { field.onChange(value); form.setValue("attentionContactId", NO_CONTACT) }}
                          options={[{ value: "__funnel__", label: "End-user account (same as funnel)" }, ...billToAccounts.map(account => ({ value: account.id, label: account.name }))]}
                          disabled={!watchedFunnelId || billingLoading}
                          placeholder="Select billing account…"
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">Select the reseller when they receive and pay this quotation. The funnel stays under the end user.</p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                ) : null}
          <FormField
            control={form.control}
            name="attentionContactId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Attention</FormLabel>
                <Select
                  value={field.value}
                  onValueChange={(value) => field.onChange(value ?? NO_CONTACT)}
                  items={[
                    { value: NO_CONTACT, label: "No contact" },
                    ...renderedContacts.map((contact) => ({
                      value: contact.id,
                      label: `${contact.name}${contact.companyName ? ` — ${contact.companyName}` : ""}${contact.isPrimary ? " (Primary)" : ""}`,
                    })),
                  ]}
                >
                  <FormControl>
                    <SelectTrigger width="full">
                      <SelectValue placeholder="Select contact…" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value={NO_CONTACT}>No contact</SelectItem>
                    {renderedContacts.map((contact) => (
                      <SelectItem key={contact.id} value={contact.id}>
                        {contact.name}{contact.companyName ? ` — ${contact.companyName}` : ""}{contact.isPrimary ? " (Primary)" : ""}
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
            name="headerDiscount"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Header discount ({displayCurrency})</FormLabel>
                <FormControl>
                  <Input type="number" step="0.01" min="0" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="notes"
            render={({ field }) => (
              <FormItem className="sm:col-span-2">
                <FormLabel>Notes</FormLabel>
                <FormControl>
                  <Textarea
                    rows={2}
                    maxLength={QUOTATION_CONTENT_LIMITS.notes}
                    placeholder="Optional notes for the customer…"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="delivery"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Delivery</FormLabel>
                <FormControl>
                  <Input
                    maxLength={QUOTATION_CONTENT_LIMITS.delivery}
                    placeholder="e.g. 14 days"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="paymentTerm"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Payment term</FormLabel>
                <FormControl>
                  <Input
                    maxLength={QUOTATION_CONTENT_LIMITS.paymentTerm}
                    placeholder="e.g. 30 days"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
            </div>
          </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="text-base">Line items</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!watchedFunnelId || importingProducts}
                  onClick={onImportFromFunnelProducts}
                >
                  {importingProducts ? "Importing…" : "Import from Deal Scope"}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      append({
                        accountId: "",
                        productId: "",
                        projectNatureCode: "",
                        uom: "",
                        description: "",
                        quantity: "1",
                        unitPrice: "0",
                        discountAmount: "0",
                      })
                    }
                  >
                    <Plus /> Add line
                </Button>
              </div>
            </CardHeader>
            <CardContent className="grid gap-3">
          {form.formState.errors.lines?.root ? (
            <p className="text-sm text-destructive">
              {form.formState.errors.lines.root.message}
            </p>
          ) : null}
          {/* Line-to-line billing table — same anatomy as the quotation edit page. */}
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                  <th className="w-8 py-2 pr-2 pl-2 font-medium">#</th>
                  {products.length > 0 ? (
                    <th className="py-2 pr-2 font-medium">Product</th>
                  ) : null}
                  {hasSubaccounts ? (
                    <th className="py-2 pr-2 font-medium">Subaccount</th>
                  ) : null}
                  <th className="w-20 py-2 pr-2 text-right font-medium">Qty</th>
                  <th className="w-14 py-2 pr-2 font-medium">UOM</th>
                  <th className="w-28 py-2 pr-2 text-right font-medium">
                    Unit price{taxInclusive ? " (incl. tax)" : ""}
                  </th>
                  <th className="w-28 py-2 pr-2 text-right font-medium">
                    Disc ({displayCurrency})
                  </th>
                  <th className="w-28 py-2 pr-2 text-right font-medium">
                    Amount (excl. tax)
                  </th>
                  <th className="w-8 py-2 pr-2" />
                </tr>
              </thead>
              <tbody>
                {fields.map((f, i) => {
                  const line = totals.lines[i]
                  const watched = watchedLines?.[i]
                  return (
                    <React.Fragment key={f.id}>
                    <tr className="align-top">
                      <td className="py-1.5 pr-2 pl-2 text-muted-foreground tabular-nums">
                        {i + 1}
                      </td>
                      {products.length > 0 ? (
                        <td className="py-1.5 pr-2">
                          <Combobox
                            value={watched?.productId || NO_PRODUCT}
                            onChange={(v) => applyProduct(i, v || NO_PRODUCT)}
                            options={productItems}
                            placeholder="Pick a product…"
                            searchPlaceholder="Search products…"
                            emptyMessage="No products found."
                            className="min-w-44"
                          />
                        </td>
                      ) : null}
                      {hasSubaccounts ? (
                        <td className="py-1.5 pr-2">
                          <Select
                            value={watched?.accountId || NO_SUBACCOUNT}
                            onValueChange={(v) => form.setValue(`lines.${i}.accountId`, !v || v === NO_SUBACCOUNT ? "" : v)}
                            items={[
                              { value: NO_SUBACCOUNT, label: "Same as quotation" },
                              ...accountFamily.map((acc) => ({
                                value: acc.id,
                                label: acc.code ? `${acc.code} — ${acc.name}` : acc.name,
                              })),
                            ]}
                          >
                            <SelectTrigger className="min-w-36">
                              <SelectValue placeholder="Same as quotation" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NO_SUBACCOUNT}>Same as quotation</SelectItem>
                              {accountFamily.map((acc) => (
                                <SelectItem key={acc.id} value={acc.id}>
                                  {acc.code ? `${acc.code} — ${acc.name}` : acc.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                      ) : null}
                      <td className="py-1.5 pr-2">
                        <Input
                          type="number"
                          step="0.001"
                          min="0"
                          className="w-20 text-right tabular-nums"
                          {...form.register(`lines.${i}.quantity`)}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          className="w-24"
                          placeholder="UOM"
                          aria-label={`Line ${i + 1} UOM`}
                          {...form.register(`lines.${i}.uom`)}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          className="w-26 text-right tabular-nums"
                          {...form.register(`lines.${i}.unitPrice`)}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          className="w-24 text-right tabular-nums"
                          {...form.register(`lines.${i}.discountAmount`)}
                        />
                      </td>
                      <td className="py-1.5 pr-2 text-right font-medium tabular-nums">
                        {formatMoney(line?.lineSubtotal ?? 0, displayCurrency)}
                      </td>
                      <td className="py-1.5 pr-2 text-right">
                        <div className="flex items-center justify-end gap-0.5">
                        <LineMoveButtons index={i} count={fields.length} onMove={move} />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={fields.length === 1}
                          onClick={() => remove(i)}
                          aria-label="Remove line"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                        </div>
                      </td>
                    </tr>
                    <tr className="border-b last:border-0">
                      <td colSpan={(products.length > 0 ? 8 : 7) + (hasSubaccounts ? 1 : 0)} className="px-3 pb-4 pt-1">
                        <FormField
                          control={form.control}
                          name={`lines.${i}.description`}
                          render={({ field }) => (
                            <QuotationDescriptionEditor
                              value={field.value}
                              onChange={field.onChange}
                              onBlur={field.onBlur}
                              label={`Line ${i + 1} description`}
                            />
                          )}
                        />
                        {form.formState.errors.lines?.[i]?.description ? (
                          <p className="mt-0.5 text-xs text-destructive">Required</p>
                        ) : null}
                      </td>
                    </tr>
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
            </CardContent>
          </Card>
        </div>

        {/* Right rail: live totals + actions, like the detail page sidebar. */}
        <div className="grid h-fit min-w-0 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Summary</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm">
              <Row
                label="Subtotal (excl. tax)"
                value={formatMoney(totals.subtotal, displayCurrency)}
              />
              <Row
                label="Discount"
                value={formatMoney(totals.discountTotal, displayCurrency)}
              />
              <Row
                label="Net total (excl. tax)"
                value={formatMoney(totals.subtotal - totals.discountTotal, displayCurrency)}
              />
              <Row
                label={`Tax (${Number(
                  ratePercent
                ).toFixed(2)}%)`}
                value={formatMoney(totals.taxTotal, displayCurrency)}
              />
              <Separator className="my-1" />
              <div className="flex items-center justify-between font-medium">
                <span>Total (incl. tax)</span>
                <span className="tabular-nums">
                  {formatMoney(totals.total, displayCurrency)}
                </span>
              </div>
              <p className="text-xs text-muted-foreground" role="status">
                {draftStatus || "Your unfinished progress is saved in this tab."}
              </p>
              {draftStatus ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-self-start px-0"
                  onClick={() => {
                    form.reset(defaultValues)
                    try {
                      window.sessionStorage.removeItem(draftKey)
                    } catch {
                      // Resetting the form remains available when storage is blocked.
                    }
                    setDraftStatus("Saved progress cleared.")
                  }}
                >
                  Clear saved progress
                </Button>
              ) : null}
            </CardContent>
          </Card>

          <div className="grid gap-2">
            <Button type="submit" disabled={busy || billingLoading}>
              {busy ? "Creating…" : submitLabel}
            </Button>
            {onCancel ? (
              <Button type="button" variant="outline" onClick={onCancel}>
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      </form>
    </Form>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-muted-foreground">
      <span>{label}</span>
      <span className="tabular-nums text-foreground">{value}</span>
    </div>
  )
}
