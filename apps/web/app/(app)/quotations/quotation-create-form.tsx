"use client"

import * as React from "react"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { QuotationBomSelector } from "@/components/quotation-bom-selector"
import { showActionError } from "@/lib/show-action-error"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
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
import { computeQuotation } from "@/server/services/quotation-math"
import { QUOTATION_CONTENT_LIMITS } from "@/lib/quotation-content"
import type { ProductOption } from "@/lib/lookups"
import {
  createQuotation,
  getQuotationFormMeta,
  type QuotationAccountFamilyOption,
  type QuotationBomItemOption,
  type QuotationContactOption,
  type QuotationRow,
  type TaxOption,
} from "./actions"

const NO_TAX = "__none__"
/** Sentinel: leave project nature to the funnel's default (server inherits it). */
const INHERIT_PROJECT_NATURE = "__inherit__"
const NO_CONTACT = "__none__"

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
  selectedBomIds: z.array(z.string()).min(1, "Select at least one BOM item"),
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
  ]
  if (!stringFields.every((field) => typeof draft[field] === "string")) return false
  return Array.isArray(draft.selectedBomIds) && draft.selectedBomIds.every((id) => typeof id === "string")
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
  products: _products = [],
  funnels,
  funnelId,
  defaultOpportunityId,
  defaultBillToAccountId,
  initialBillToAccounts = [],
  initialAccountFamily = [],
  initialBomItems = [],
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
  /** Active catalog products (kept for caller compatibility). */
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
  initialBomItems?: QuotationBomItemOption[]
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
    selectedBomIds: initialBomItems.map((item) => item.id),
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

  const watchedFunnelId = useWatch({ control: form.control, name: "funnelId" })
  const watchedBillToAccountId = useWatch({ control: form.control, name: "billToAccountId" })
  const rawSelectedBomIds = useWatch({ control: form.control, name: "selectedBomIds" })
  const watchedSelectedBomIds = React.useMemo(() => rawSelectedBomIds ?? [], [rawSelectedBomIds])
  const [billToAccounts, setBillToAccounts] = React.useState<{ id: string; name: string }[]>(initialBillToAccounts)
  const [accountFamily, setAccountFamily] = React.useState<QuotationAccountFamilyOption[]>(initialAccountFamily)
  const [bomItems, setBomItems] = React.useState<QuotationBomItemOption[]>(initialBomItems)
  const [billingLoading, setBillingLoading] = React.useState(false)
  const [availableContacts, setAvailableContacts] = React.useState(contacts)
  const renderedContacts = watchedFunnelId ? availableContacts : []
  const hasSubaccounts = accountFamily.length > 1

  React.useEffect(() => {
    let active = true
    if (!watchedFunnelId) {
      form.setValue("attentionContactId", NO_CONTACT)
      form.setValue("selectedBomIds", [])
      setAccountFamily([])
      setBomItems([])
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
        setBomItems(meta.bomItems)
        if (meta.funnelCurrency) {
          form.setValue("currency", meta.funnelCurrency)
        }
        const currentIds = form.getValues("selectedBomIds")
        const validSet = new Set(meta.bomItems.map((i) => i.id))
        const retained = currentIds.filter((id) => validSet.has(id))
        form.setValue(
          "selectedBomIds",
          retained.length > 0 ? retained : meta.bomItems.map((i) => i.id),
          { shouldValidate: true }
        )
        const currentContactId = form.getValues("attentionContactId")
        if (!meta.contacts.some((contact) => contact.id === currentContactId)) {
          form.setValue("attentionContactId", meta.defaultAttentionContactId ?? NO_CONTACT)
        }
      }).catch(() => {
        if (active) {
          setAvailableContacts([])
          setAccountFamily([])
          setBomItems([])
          form.setValue("selectedBomIds", [])
          form.setValue("billToAccountId", "__funnel__")
          toast.error("Could not load Funnel details")
        }
      })
        .finally(() => { if (active) setBillingLoading(false) })
    })
    return () => { active = false }
  }, [form, watchedFunnelId, watchedBillToAccountId])

  const selectedBomItems = React.useMemo(() => {
    const selectedSet = new Set(watchedSelectedBomIds)
    return bomItems.filter((item) => selectedSet.has(item.id))
  }, [bomItems, watchedSelectedBomIds])

  const watchedTaxId = useWatch({ control: form.control, name: "taxSettingId" })
  const displayCurrency = useWatch({ control: form.control, name: "currency" }) || currency || ""
  const ratePercent =
    watchedTaxId && watchedTaxId !== NO_TAX
      ? taxOptions.find((t) => t.id === watchedTaxId)?.ratePercent ?? "0"
      : "0"

  const totals = React.useMemo(
    () =>
      computeQuotation({
        lines: selectedBomItems.map((l) => ({
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountAmount: l.discountAmount,
        })),
        ratePercent,
        headerDiscount: "0",
        taxInclusive,
      }),
    [selectedBomItems, ratePercent, taxInclusive]
  )

  function toggleBomItem(id: string, checked: boolean) {
    const current = new Set(form.getValues("selectedBomIds"))
    if (checked) current.add(id)
    else current.delete(id)
    form.setValue("selectedBomIds", [...current], { shouldDirty: true, shouldValidate: true })
  }

  function toggleAllBomItems(checked: boolean) {
    form.setValue(
      "selectedBomIds",
      checked ? bomItems.map((item) => item.id) : [],
      { shouldDirty: true, shouldValidate: true }
    )
  }

  async function onSubmit(values: FormValues) {
    if (values.selectedBomIds.length === 0) {
      toast.error("Select at least one BOM item.")
      return
    }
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
      opportunityProductIds: values.selectedBomIds,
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
                  disabled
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
                <p className="text-xs text-muted-foreground">Inherited from the Funnel&apos;s BOM.</p>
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
                Defaults are applied. Open to change tax, validity, contact, or customer terms.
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

          <QuotationBomSelector
            funnelId={watchedFunnelId}
            currency={displayCurrency}
            taxInclusive={taxInclusive}
            bomItems={bomItems}
            selectedIds={watchedSelectedBomIds}
            editable
            loading={billingLoading}
            error={form.formState.errors.selectedBomIds?.message}
            onToggle={toggleBomItem}
            onToggleAll={toggleAllBomItems}
          />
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
            <Button type="submit" disabled={busy || billingLoading || bomItems.length === 0 || selectedBomItems.length === 0}>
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
