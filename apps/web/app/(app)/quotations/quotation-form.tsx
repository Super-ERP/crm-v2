"use client"
import { StatusCallout } from "@/components/status-callout"
import { canEditQuotationAtStatus, isQuotationLapsed, returnToDraftBlocker } from "@/lib/quotation-role-rules"
import { useRecordTab } from "@/hooks/use-record-tab"

import { RecordHeaderActions } from "@/components/record-header-actions"
import { QuotationBomSelector } from "@/components/quotation-bom-selector"
import { DetailCardHeader } from "@/components/detail-page"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"

import { businessToday, toDateString } from "@/lib/dates"

import { QuotationDuplicateDialog } from "@/components/quotation-duplicate-dialog"
import { ProjectCodeLink } from "@/components/project-code-link"
import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { ArrowRight, HelpCircleIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Combobox } from "@/components/ui/combobox"
import { Badge } from "@/components/ui/badge"
import type { ProductOption } from "@/lib/lookups"
import { StatusBadge } from "@/components/status-badge"
import { RelatedQuickLinks } from "@/components/object-tile"
import { DocumentsSection, type SectionDocument } from "@/components/documents-section"
import { Separator } from "@/components/ui/separator"
import { MarkWonDialog, UndoWonDialog } from "./mark-won-dialog"
import { canSeeMarkAsWon, PENDING_WON_LOCK_MESSAGE } from "@/lib/quotation-won"
import { showActionError } from "@/lib/show-action-error"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { formatMoney, formatDate } from "@/lib/format"
import type { ActionResult } from "@/lib/action-result"
import { computeQuotation } from "@/server/services/quotation-math"
import { QUOTATION_CONTENT_LIMITS } from "@/lib/quotation-content"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { quotationActionsFor, type QuotationStatus } from "@/lib/quotation-transitions"
import { canCreateQuotationRevision } from "@/lib/quotation-revision-policy"
import { realisationKindLabel } from "@/lib/quotation-won"
import {
  getQuotationFormMeta,
  updateQuotation,
  createQuotationRevision,
  duplicateQuotation,
  submitQuotationForApproval,
  approveQuotation,
  rejectQuotation,
  returnApprovedQuotationToDraft,
  recallQuotation,
  rejectCustomerQuotation,
  type QuotationAccountFamilyOption,
  type QuotationBomItemOption,
  type QuotationContactOption,
  type QuotationDetail,
  type QuotationDocument,
} from "./actions"
import { QuotationDocumentView } from "./[id]/preview/quotation-document-view"
import { PrintButton } from "./[id]/preview/print-button"

const schema = z.object({
  quoteDate: z.string().min(1, "Quotation date is required"),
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

const NO_TAX = "__none__"
/** Sentinel for "no project nature" in the editable picker. */
const NO_PROJECT_NATURE = "__none__"
const NO_CONTACT = "__none__"

type TaxOption = { id: string; name: string; ratePercent: string; isDefault: boolean }
type ProjectNatureOption = { code: string; name: string }

/** Per-affordance permission gates for the quotation actions. */
export type QuotationPerms = {
  canUpdate: boolean
  canDirectApprove?: boolean
  canApprove: boolean
  canAccept: boolean
  canDelete: boolean
  canCreateProject: boolean
  canCreateRevision: boolean
  canMarkWon?: boolean
  canUndoWon?: boolean
  canManageAny?: boolean
}

const ALL_QUOTATION_PERMS: QuotationPerms = {
  canUpdate: true,
  canApprove: true,
  canAccept: true,
  canDelete: true,
  canCreateProject: true,
  canCreateRevision: true,
}

export function QuotationForm({
  detail,
  preview,
  taxOptions,
  taxInclusive,
  projectNatures = [],
  contacts = [],
  initialBillToAccounts = [],
  initialAccountFamily = [],
  bomItems: initialBomItems = [],
  newerQuote = null,
  project = null,
  documents = [],
  billingSchedule,
  billingScheduleCount = 0,
  funnelStatus,
  pendingWonRequest = false,
  perms = ALL_QUOTATION_PERMS,
  links,
}: {
  detail: QuotationDetail
  preview?: QuotationDocument | null
  taxOptions: TaxOption[]
  taxInclusive: boolean
  projectNatures?: ProjectNatureOption[]
  products?: ProductOption[]
  contacts?: QuotationContactOption[]
  initialBillToAccounts?: { id: string; name: string }[]
  initialAccountFamily?: QuotationAccountFamilyOption[]
  bomItems?: QuotationBomItemOption[]
  newerQuote?: { id: string; quoteNumber: string } | null
  project?: { id: string; projectCode: string } | null
  billingSchedule?: React.ReactNode
  billingScheduleCount?: number
  funnelCurrency?: string | null
  funnelStatus?: string | null
  pendingWonRequest?: boolean
  documents?: SectionDocument[]
  perms?: QuotationPerms
  links?: LinkAccess
}) {
  const router = useRouter()
  const { quotation, lines, opportunityName } = detail
  const isDraft = quotation.status === "draft"
  const isPendingApproval = quotation.status === "pending_approval"
  const isApproved = quotation.status === "approved"
  const isAccepted = quotation.status === "won"
  const quoteStatus = (quotation.status === "sent" ? "approved" : quotation.status) as QuotationStatus
  const lineItemsRef = React.useRef<HTMLDivElement>(null)
  const bomOutdated = quotation.bomSupersededAt !== null
  const [editing, setEditing] = React.useState(false)
  const isEditableStatus = canEditQuotationAtStatus(quotation.status, !!perms.canManageAny) && !bomOutdated
  const canEditDraft = isEditableStatus && perms.canUpdate && editing
  const isLive = isDraft || canEditDraft
  const lapsed = isQuotationLapsed(quotation.validUntil, businessToday())
  const createProjectHref = `/projects/new?funnelId=${quotation.funnelId}`
  const [busy, setBusy] = React.useState(false)
  const [confirmAction, setConfirmAction] = React.useState<
    | null
    | "submit"
    | "approve"
    | "reject_approval"
    | "customer_reject"
    | "reset_or_recall"
    | "revision"
  >(null)
  const [approvalReason, setApprovalReason] = React.useState("")
  const [view, setView] = useRecordTab<string>("build", billingSchedule ? ["build","preview","documents","milestones"] : ["build","preview","documents"])

  const quotationActions = quotationActionsFor(quoteStatus, {
    canUpdate: perms.canUpdate,
    canApprove: perms.canApprove,
    canAccept: perms.canAccept,
  })
  const hasQuotationAction = (action: (typeof quotationActions)[number]) =>
    quotationActions.includes(action)
  const showSubmit = hasQuotationAction("submit_for_approval")
  const showApproval =
    isPendingApproval && hasQuotationAction("approve")
  const showRecall = isPendingApproval && hasQuotationAction("recall")
  const showReset = isApproved && !bomOutdated && hasQuotationAction("return_to_draft") &&
    !returnToDraftBlocker(funnelStatus, !!perms.canManageAny)
  const showCustomerReject =
    isApproved && !bomOutdated && hasQuotationAction("reject_customer") && !pendingWonRequest
  const showCreateProject = isAccepted && !project && perms.canCreateProject
  const showDuplicate = perms.canCreateRevision && !quotation.deletedAt
  const showRevision =
    perms.canCreateRevision &&
    !bomOutdated &&
    canCreateQuotationRevision(quoteStatus, quotation.deletedAt)
  const showVoid = perms.canUpdate && !quotation.deletedAt
  const showMarkWon = !bomOutdated && !!perms.canMarkWon && !quotation.deletedAt && !pendingWonRequest &&
    canSeeMarkAsWon(quoteStatus, funnelStatus ?? "", !!perms.canManageAny, lapsed, bomOutdated)
  const showReopenFirst = !bomOutdated && !!perms.canMarkWon && !quotation.deletedAt && (funnelStatus === "lost" || funnelStatus === "on_hold") &&
    canSeeMarkAsWon(quoteStatus, "open", !!perms.canManageAny, lapsed, bomOutdated) && quotation.status !== "won"
  const showUndoWon = !!perms.canUndoWon && isAccepted && !quotation.deletedAt
  const hasAnyAction =
    showMarkWon || showReopenFirst || showUndoWon || showSubmit || showApproval || showRecall || showReset || showCustomerReject || showCreateProject || showDuplicate || showRevision

  const initialSelectedBomIds = React.useMemo(() => {
    const linked = lines.map((l) => l.opportunityProductId).filter((v): v is string => Boolean(v))
    if (linked.length > 0) return [...new Set(linked)]
    return initialBomItems.map((i) => i.id)
  }, [lines, initialBomItems])

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    mode: "onBlur",
    defaultValues: {
      taxSettingId: quotation.taxSettingId ?? NO_TAX,
      projectNatureCode: quotation.projectNatureCode ?? NO_PROJECT_NATURE,
      quoteDate: quotation.quoteDate ?? toDateString(new Date(quotation.createdAt)),
      validUntil: quotation.validUntil ?? "",
      notes: quotation.notes ?? "",
      delivery: quotation.delivery ?? "",
      paymentTerm: quotation.paymentTerm ?? "",
      billToAccountId: quotation.billToAccountId ?? "__funnel__",
      attentionContactId: quotation.attentionContactId ?? NO_CONTACT,
      selectedBomIds: initialSelectedBomIds,
    },
  })

  const watchedForm = useWatch({ control: form.control })
  const [savedValues, setSavedValues] = React.useState(() => form.getValues())
  const confirmDiscard = useUnsavedChanges(editing && JSON.stringify(watchedForm) !== JSON.stringify(savedValues), busy)
  function cancelEditing() {
    if (!confirmDiscard()) return
    form.reset(savedValues)
    setEditing(false)
  }

  const [bomItems, setBomItems] = React.useState<QuotationBomItemOption[]>(initialBomItems)
  const watchedBillToAccountId = useWatch({ control: form.control, name: "billToAccountId" })
  const [billToAccounts, setBillToAccounts] = React.useState<{ id: string; name: string }[]>(initialBillToAccounts)
  const [accountFamily, setAccountFamily] = React.useState<QuotationAccountFamilyOption[]>(initialAccountFamily)
  const [billingContacts, setBillingContacts] = React.useState(contacts)
  const attentionContact = contacts.find((contact) => contact.id === quotation.attentionContactId)
  const [billingAccount, setBillingAccount] = React.useState(preview?.account ?? null)
  const watchedAttentionContactId = useWatch({ control: form.control, name: "attentionContactId" })
  const [billingLoading, setBillingLoading] = React.useState(false)
  const hasSubaccounts = accountFamily.length > 1
  React.useEffect(() => {
    let active = true
    // eslint-disable-next-line react-hooks/set-state-in-effect -- marks the fetch this effect starts
    setBillingLoading(true)
    void getQuotationFormMeta(quotation.funnelId,
      watchedBillToAccountId === "__funnel__" ? null : watchedBillToAccountId, quotation.id).then(meta => {
      if (!active) return
      setBillingAccount(meta.billingAccount)
      setBillToAccounts(meta.billToAccounts)
      setAccountFamily(meta.accountFamily)
      setBillingContacts(meta.contacts)
      setBomItems(meta.bomItems)
    }).catch(() => { if (active) toast.error("Could not load billing contacts") })
      .finally(() => { if (active) setBillingLoading(false) })
    return () => { active = false }
  }, [quotation.id, quotation.funnelId, watchedBillToAccountId])

  const rawSelectedBomIds = useWatch({ control: form.control, name: "selectedBomIds" })
  const watchedSelectedBomIds = React.useMemo(() => rawSelectedBomIds ?? [], [rawSelectedBomIds])
  const selectedBomItems = React.useMemo(() => {
    const selectedSet = new Set(watchedSelectedBomIds)
    return bomItems.filter((item) => selectedSet.has(item.id))
  }, [bomItems, watchedSelectedBomIds])
  const watchedTaxId = useWatch({ control: form.control, name: "taxSettingId" })
  const watchedQuoteDate = useWatch({ control: form.control, name: "quoteDate" })
  const watchedValidUntil = useWatch({ control: form.control, name: "validUntil" })
  const watchedNotes = useWatch({ control: form.control, name: "notes" })
  const watchedDelivery = useWatch({ control: form.control, name: "delivery" })
  const watchedPaymentTerm = useWatch({ control: form.control, name: "paymentTerm" })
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

  const display = isLive
    ? {
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        taxTotal: totals.taxTotal,
        total: totals.total,
      }
    : {
        subtotal: Number(quotation.subtotal),
        discountTotal: Number(quotation.discountTotal),
        taxTotal: Number(quotation.taxTotal),
        total: Number(quotation.total),
      }

  const livePreview = preview && isLive
    ? {
        ...preview,
        account: billingAccount,
        contact: billingContacts.find(contact => contact.id === watchedAttentionContactId) ?? null,
        quotation: {
          ...preview.quotation,
          quoteDate: watchedQuoteDate,
          validUntil: watchedValidUntil || null,
          notes: watchedNotes || null,
          delivery: watchedDelivery || null,
          paymentTerm: watchedPaymentTerm || null,
          taxInclusive,
          taxRateSnapshot: ratePercent,
          subtotal: String(totals.subtotal),
          discountTotal: String(totals.discountTotal),
          taxTotal: String(totals.taxTotal),
          total: String(totals.total),
        },
        taxSetting: taxOptions.find((t) => t.id === watchedTaxId) ?? null,
        lines: selectedBomItems.map((line, index) => ({
          ...(preview.lines[index] ?? lines[index]),
          description: line.description,
          uom: line.uom,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountAmount: line.discountAmount,
          lineSubtotal: String(totals.lines[index]?.lineSubtotal ?? 0),
          lineTax: String(totals.lines[index]?.lineTax ?? 0),
          lineTotal: String(totals.lines[index]?.lineTotal ?? 0),
          sku: null,
        })),
      }
    : preview
  // A draft tracks the live tenant flag; a frozen quote shows the value snapshot
  // onto it at create/send time, so the label never drifts after a settings flip.
  const labelTaxInclusive = isLive ? taxInclusive : quotation.taxInclusive

  // Project-nature options for the picker. Include the quote's stored code even if
  // it's no longer in the tenant picklist, so a stale snapshot stays selectable.
  const projectNatureItems = React.useMemo(() => {
    const items = projectNatures.map((p) => ({ value: p.code, label: p.name }))
    const current = quotation.projectNatureCode
    if (current && !items.some((p) => p.value === current))
      items.push({ value: current, label: current })
    return items
  }, [projectNatures, quotation.projectNatureCode])
  const projectNatureName =
    projectNatureItems.find((p) => p.value === quotation.projectNatureCode)?.label ??
    quotation.projectNatureCode

  async function onSave(values: FormValues) {
    setBusy(true)
    const res = await updateQuotation(quotation.id, {
      taxSettingId:
        values.taxSettingId === NO_TAX ? null : values.taxSettingId,
      projectNatureCode:
        values.projectNatureCode === NO_PROJECT_NATURE
          ? null
          : values.projectNatureCode,
      quoteDate: values.quoteDate,
      validUntil: values.validUntil || null,
      notes: values.notes || null,
      delivery: values.delivery || null,
      paymentTerm: values.paymentTerm || null,
      billToAccountId: values.billToAccountId === "__funnel__" ? null : values.billToAccountId,
      attentionContactId:
        values.attentionContactId === NO_CONTACT
          ? null
          : values.attentionContactId || null,
      lines: values.selectedBomIds.map((id) => ({
        opportunityProductId: id,
      })),
    })
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    setSavedValues(values)
    form.reset(values)
    setEditing(false)
    toast.success("Quotation saved")
    setBusy(false)
  }

  async function onDuplicate(destination: {funnelId:string;billToAccountId:string|null;attentionContactId:string|null}) {
    setBusy(true)
    const res = await duplicateQuotation(quotation.id, destination)
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    if (res.data.attentionNeedsSelection) toast.warning("Draft created. Select Attention from the Bill To account or funnel customer.")
    else toast.success("Quotation duplicated as a new Draft")
    router.push(`/quotations/${res.data.id}`)
  }

  async function onCreateRevision() {
    setBusy(true)
    const res = await createQuotationRevision(quotation.id)
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    setConfirmAction(null)
    if (res.data.attentionNeedsSelection) toast.warning("Draft created. Select Attention from the Bill To account or funnel customer.")
    else toast.success("Revision created")
    router.push(`/quotations/${res.data.id}`)
  }

  async function submitAction<T>(
    fn: () => Promise<ActionResult<T>>,
    successMsg: string | ((data: T) => string),
    options?: { redirect?: string }
  ) {
    setBusy(true)
    const res = await fn()
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    setConfirmAction(null)
    toast.success(typeof successMsg === "function" ? successMsg(res.data) : successMsg)
    if (options?.redirect) router.push(options.redirect)
    setBusy(false)
  }

  return (
    <Tabs value={view} onValueChange={setView} className="gap-4">
      <TabsList>
        <TabsTrigger value="build">Build</TabsTrigger>
        <TabsTrigger value="preview">Preview</TabsTrigger>
        <TabsTrigger value="documents">Documents</TabsTrigger>
        {billingSchedule ? <TabsTrigger value="milestones">Payment milestones ({billingScheduleCount})</TabsTrigger> : null}
      </TabsList>

      {billingSchedule ? <TabsContent value="milestones">{billingSchedule}</TabsContent> : null}
      <TabsContent value="build" className="grid gap-6 lg:grid-cols-3">
      {/* Facts/Actions/Related sit on the LEFT (house record anatomy);
          the build form takes the wide right column. */}
      <div className="lg:order-2 lg:col-span-2">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSave)} className="grid gap-6">
            <fieldset disabled={busy} className="contents">
            {lapsed && !isAccepted && !bomOutdated ? (
              <StatusCallout tone={perms.canManageAny ? "warning" : "danger"}>
                {perms.canManageAny
                  ? `The Valid Until date (${formatDate(quotation.validUntil)}) has passed. You can still mark it won; this is recorded in the audit log.`
                  : `The Valid Until date (${formatDate(quotation.validUntil)}) has passed, so it can't be marked as won. ${quotation.status === "draft" ? "Set a new Valid Until date" : showReset ? "Use Return to Draft and set a new Valid Until date" : "Create a revision with a new Valid Until date"}, or ask Sales Admin.`}
              </StatusCallout>
            ) : null}
            {pendingWonRequest ? <StatusCallout tone="warning">{PENDING_WON_LOCK_MESSAGE}</StatusCallout> : null}
            {bomOutdated ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground">
                <span>
                  {newerQuote
                    ? `Newer version available — ${newerQuote.quoteNumber} reflects the latest BOM.`
                    : "The Funnel’s BOM was updated after this quotation was approved."}
                </span>
                {newerQuote ? (
                  <Link href={`/quotations/${newerQuote.id}`} className="inline-flex items-center gap-1 font-medium text-foreground hover:underline">
                    Open {newerQuote.quoteNumber}
                    <ArrowRight className="size-3.5" />
                  </Link>
                ) : null}
              </div>
            ) : !isLive ? (
              <div className="rounded-lg border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
                {isPendingApproval
                  ? "This quotation is pending approval and is now read-only."
                  : isApproved
                    ? "This quotation is approved and ready to be marked as Won."
                    : isAccepted
                      ? `This quotation was marked as Won${
                          quotation.acceptedAt
                            ? ` on ${formatDate(quotation.acceptedAt)}`
                            : ""
                        } and is now read-only.`
                      : "This quotation is read-only."}
              </div>
            ) : null}
            <Card>
              <CardHeader>
                <CardTitle>Quotation Information</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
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
                            disabled={!canEditDraft || billingLoading}
                            placeholder="Select client / billing account…"
                          />
                        </FormControl>
                        <p className="text-xs text-muted-foreground">Pick the parent or specific subaccount this quotation bills to.</p>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}
                <FormField
                  control={form.control}
                  name="taxSettingId"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-1.5">
                        <FormLabel>Tax setting</FormLabel>
                        <InfoHint label="How is tax applied to this quotation?">
                          {labelTaxInclusive
                            ? "Tax-inclusive: line prices already include tax, so the tax shown is extracted from the total rather than added on top."
                            : "Tax-exclusive: the selected rate is added on top of the line subtotal."}
                        </InfoHint>
                      </div>
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={!canEditDraft}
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
                {projectNatureItems.length > 0 ? (
                  <FormField
                    control={form.control}
                    name="projectNatureCode"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Project nature</FormLabel>
                        <Select
                          value={field.value}
                          onValueChange={field.onChange}
                          disabled={!canEditDraft}
                          items={[
                            { value: NO_PROJECT_NATURE, label: "None" },
                            ...projectNatureItems,
                          ]}
                        >
                          <FormControl>
                            <SelectTrigger width="full">
                              <SelectValue placeholder="None" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value={NO_PROJECT_NATURE}>None</SelectItem>
                            {projectNatureItems.map((p) => (
                              <SelectItem key={p.value} value={p.value}>
                                {p.label}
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
                  name="quoteDate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Quotation date</FormLabel>
                      <FormControl>
                        <Input type="date" disabled={!canEditDraft} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="validUntil"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Valid until</FormLabel>
                      <FormControl>
                        <Input type="date" disabled={!canEditDraft} {...field} />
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
                          disabled={!canEditDraft || billingLoading}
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
                        disabled={!canEditDraft}
                        items={[
                          { value: NO_CONTACT, label: "No contact" },
                          ...billingContacts.map((contact) => ({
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
                          {billingContacts.map((contact) => (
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
                          rows={3}
                          maxLength={QUOTATION_CONTENT_LIMITS.notes}
                          disabled={!canEditDraft}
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
                          disabled={!canEditDraft}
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
                          disabled={!canEditDraft}
                          placeholder="e.g. 30 days"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            <div ref={lineItemsRef}>
            <QuotationBomSelector
              funnelId={quotation.funnelId}
              currency={quotation.currency}
              taxInclusive={labelTaxInclusive}
              bomItems={bomItems}
              selectedIds={watchedSelectedBomIds}
              editable={canEditDraft}
              loading={billingLoading && bomItems.length === 0}
              error={form.formState.errors.selectedBomIds?.message}
              onToggle={toggleBomItem}
              onToggleAll={toggleAllBomItems}
              fallbackLines={preview?.lines ?? lines}
            />
            </div>

            </fieldset>
          </form>
        </Form>
      </div>

      <div className="grid h-fit gap-6 lg:order-1 lg:sticky lg:top-4 lg:self-start">
        <Card>
          <DetailCardHeader kind="quotation" eyebrow="Quotation" title={quotation.quoteNumber}
            actions={<div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge status={quotation.status} className="capitalize" />
              {pendingWonRequest ? <StatusBadge status="pending" tone="warning" label="Won — waiting for approval" /> : null}
              <RecordHeaderActions canEdit={isEditableStatus && perms.canUpdate && !pendingWonRequest} editing={editing} saving={busy || billingLoading}
                onEdit={() => setEditing(true)} onSave={form.handleSubmit(onSave)} onCancel={cancelEditing}
                voidTarget={showVoid ? { type: "quotation", id: quotation.id } : undefined} />
            </div>} />
          <CardContent className="grid gap-2 text-sm">
            <Row label="Subtotal (excl. tax)" value={formatMoney(display.subtotal, quotation.currency)} />
            <Row
              label="Discount"
              value={formatMoney(display.discountTotal, quotation.currency)}
            />
            <Row label="Net total (excl. tax)" value={formatMoney(Number(display.subtotal) - Number(display.discountTotal), quotation.currency)} />
            <Row
              label="Tax"
              value={formatMoney(display.taxTotal, quotation.currency)}
            />
            {quotation.taxRateSnapshot != null ? (
              <Row
                label="Tax rate (locked)"
                value={`${Number(quotation.taxRateSnapshot).toFixed(2)}%`}
              />
            ) : null}
            <Separator className="my-1" />
            <div className="flex items-center justify-between font-medium">
              <span>Total (incl. tax)</span>
              <span className="tabular-nums">
                {formatMoney(display.total, quotation.currency)}
              </span>
            </div>
            <Row
              label="Project nature"
              value={projectNatureName ?? "—"}
            />
            {(bomOutdated || quotation.status === "won") ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {bomOutdated ? (
                  <Badge variant="outline" className="w-fit font-normal text-muted-foreground">
                    Revised
                  </Badge>
                ) : null}
                {quotation.status === "won" ? (
                  <Badge variant="outline" className="w-fit">
                    {realisationKindLabel(quotation.realisationKind)}
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {hasAnyAction && !editing ? (
        <Card>
          <CardHeader>
            <CardTitle>Workflow actions</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {showSubmit ? (
              <AlertDialog
                open={confirmAction === "submit"}
                onOpenChange={(next) => !busy && setConfirmAction(next ? "submit" : null)}
              >
                <AlertDialogTrigger
                  render={
                    <Button variant="default" disabled={busy}>
                      {perms.canDirectApprove ? "Approve quotation" : "Submit for approval"}
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{perms.canDirectApprove ? "Approve this quotation?" : "Submit this quotation for approval?"}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {perms.canDirectApprove ? "Approval allows this quotation to satisfy Stage 4a and be marked as Won." : "Submission locks editing until an approver returns it to Draft or approves it."}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={(event) => {
                        event.preventDefault()
                        void submitAction(
                          () => submitQuotationForApproval(quotation.id),
                          data => data.status === "approved" ? "Quotation approved" : "Quotation submitted for approval"
                        )
                      }}
                    >
                      {busy
                        ? perms.canDirectApprove ? "Approving…" : "Submitting…"
                        : perms.canDirectApprove ? "Approve" : "Submit"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {showApproval ? (
              <>
                <AlertDialog
                  open={confirmAction === "approve"}
                  onOpenChange={(next) => !busy && setConfirmAction(next ? "approve" : null)}
                >
                  <AlertDialogTrigger
                    render={
                      <Button variant="default" disabled={busy}>
                        Approve
                      </Button>
                    }
                  />
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Approve this quotation?</AlertDialogTitle>
                      <AlertDialogDescription>
                        {quotation.quoteNumber} can satisfy Stage 4a and be marked as Won once approved.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        disabled={busy}
                        onClick={(event) => {
                          event.preventDefault()
                          void submitAction(
                            () => approveQuotation(quotation.id),
                            "Quotation approved"
                          )
                        }}
                      >
                        {busy ? "Approving…" : "Approve"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
                <AlertDialog
                  open={confirmAction === "reject_approval"}
                  onOpenChange={(next) => !busy && setConfirmAction(next ? "reject_approval" : null)}
                >
                  <AlertDialogTrigger
                    render={
                      <Button variant="outline" disabled={busy}>
                        Reject approval
                      </Button>
                    }
                  />
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Return quotation to Draft?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Rejection reason is required. The quotation owner can edit and resubmit after this decision.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <div className="grid gap-2">
                      <Label htmlFor={`reject-approval-reason-${quotation.id}`} required>
                        Reason for rejection
                      </Label>
                      <Textarea
                        id={`reject-approval-reason-${quotation.id}`}
                        value={approvalReason}
                        onChange={(event) => setApprovalReason(event.target.value)}
                        placeholder="Reason for rejection"
                        maxLength={2000}
                        disabled={busy}
                      />
                    </div>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={busy || !approvalReason.trim()}
                        onClick={(event) => {
                          event.preventDefault()
                          void submitAction(
                            () => rejectQuotation(quotation.id, approvalReason),
                            "Quotation returned to Draft"
                          )
                        }}
                      >
                        {busy ? "Rejecting…" : "Reject approval"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            ) : null}
            {showMarkWon ? (
              <MarkWonDialog
                quotationId={quotation.id}
                quoteNumber={quotation.quoteNumber}
                manageAny={!!perms.canManageAny}
                canCreateRevision={perms.canCreateRevision && canCreateQuotationRevision(quoteStatus, quotation.deletedAt)}
                canCreateProject={perms.canCreateProject}
                projectNatures={projectNatures}
              />
            ) : null}
            {showReopenFirst ? (
              <p className="text-sm text-muted-foreground">{funnelStatus === "lost"
                ? "This Funnel is Closed Lost and can’t be reopened. Clone the Funnel, then duplicate this quotation into the clone."
                : "Reopen the Funnel first to mark this quotation as Won."}</p>
            ) : null}
            {showUndoWon ? <UndoWonDialog quotationId={quotation.id} quoteNumber={quotation.quoteNumber} /> : null}
            {showCustomerReject ? (
              <>
                <AlertDialog
                  open={confirmAction === "customer_reject"}
                  onOpenChange={(next) => !busy && setConfirmAction(next ? "customer_reject" : null)}
                >
                  <AlertDialogTrigger
                    render={
                      <Button variant="outline" disabled={busy}>
                        Reject
                      </Button>
                    }
                  />
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Reject this quotation?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        Rejecting {quotation.quoteNumber} marks it as declined by the customer.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        disabled={busy}
                        onClick={(event) => {
                          event.preventDefault()
                          void submitAction(
                            () => rejectCustomerQuotation(quotation.id),
                            "Quotation rejected"
                          )
                        }}
                      >
                        {busy ? "Rejecting…" : "Reject"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            ) : null}
            {showReset || showRecall ? (
              <AlertDialog
                open={confirmAction === "reset_or_recall"}
                onOpenChange={(next) => !busy && setConfirmAction(next ? "reset_or_recall" : null)}
              >
                <AlertDialogTrigger
                  render={
                    <Button variant="outline" disabled={busy}>
                      {showRecall ? "Recall to Draft" : "Return to Draft to edit"}
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{showRecall ? "Recall quotation to Draft?" : "Return approved quotation to Draft?"}</AlertDialogTitle>
                    <AlertDialogDescription>
                      Approval metadata clears. Re-approval is required before Stage 4a or Mark as Won.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={(event) => {
                        event.preventDefault()
                        void submitAction(
                          () => showRecall ? recallQuotation(quotation.id) : returnApprovedQuotationToDraft(quotation.id),
                          "Quotation returned to Draft"
                        )
                      }}
                    >
                      {busy ? "Returning…" : "Return to Draft"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {showCreateProject ? (
              <Button
                variant="default"
                disabled={busy}
                nativeButton={false}
                render={<Link href={createProjectHref} />}
              >
                Create project
              </Button>
            ) : null}
            {showDuplicate ? (
              <QuotationDuplicateDialog disabled={busy} funnelId={quotation.funnelId} currency={quotation.currency}
                billToAccountId={quotation.billToAccountId} attentionContactId={quotation.attentionContactId} onCreate={onDuplicate}/>
            ) : null}
            {showRevision ? (
              <AlertDialog
                open={confirmAction === "revision"}
                onOpenChange={(next) => !busy && setConfirmAction(next ? "revision" : null)}
              >
                <AlertDialogTrigger
                  render={
                    <Button variant="outline" disabled={busy}>
                      Create revision
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Create a revision of {quotation.quoteNumber}?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      This copies the frozen quotation snapshot and line items into a new Draft. The source quotation remains unchanged.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={(event) => {
                        event.preventDefault()
                        void onCreateRevision()
                      }}
                    >
                      {busy ? "Creating…" : "Create revision"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </CardContent>
        </Card>
        ) : null}

        {/* Related quick links — same anatomy as the project/account pages. */}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Related</CardTitle>
          </CardHeader>
          <CardContent>
            <RelatedQuickLinks
              items={[
                ...(canOpenRecord(links, "funnel", quotation.funnelId)
                  ? [{ kind: "funnel" as const, label: opportunityName && detail.container?.name === opportunityName ? `Funnel: ${opportunityName}` : (opportunityName ?? "Funnel"), href: `/funnel/${quotation.funnelId}` }]
                  : []),
                ...(detail.container && canOpenRecord(links, "opportunity", detail.container.id)
                  ? [{ kind: "opportunity" as const, label: detail.container.name === opportunityName ? `Opportunity: ${detail.container.name}` : detail.container.name, href: `/opportunities/${detail.container.id}` }]
                  : []),
                ...(detail.accountId && canOpenRecord(links, "account", detail.accountId)
                  ? [
                      {
                        kind: "account" as const,
                        label: detail.accountName ?? "Account",
                        href: `/accounts/${detail.accountId}`,
                      },
                    ]
                  : []),
                ...(attentionContact && canOpenRecord(links, "person", attentionContact.id)
                  ? [{ kind: "contact" as const, label: `Attention: ${attentionContact.name}`, href: `/persons/${attentionContact.id}` }]
                  : []),
                ...(project && canOpenRecord(links, "project", project.id)
                  ? [{ kind: "project" as const, label: `Project ${project.projectCode}`, href: `/projects/${project.id}` }]
                  : []),
                ...(billingSchedule ? [{kind:"milestone" as const,label:"Payment milestones",count:billingScheduleCount,onSelect:()=>setView("milestones")}] : []),
                {
                  kind: "product" as const,
                  label: "Products",
                  count: lines.filter((l) => l.productId).length,
                  onSelect: () => lineItemsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
                },
              ]}
            />
          </CardContent>
        </Card>
      </div>
      </TabsContent>

      <TabsContent value="documents">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Documents</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <DocumentsSection
              uploadType="quotation"
              uploadId={quotation.id}
              documents={documents}
              revalidate={`/quotations/${quotation.id}`}
            />
            <p className="text-xs text-muted-foreground">
              Files attached here also appear on the funnel.
            </p>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="preview" className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            This is how your quotation prints as a PDF.
          </p>
          <PrintButton quotationId={quotation.id} quoteNumber={quotation.quoteNumber} />
        </div>

        <div className="grid gap-1 text-sm">
          <p><span className="text-muted-foreground">Project code: </span><ProjectCodeLink code={detail.projectCode} /></p>
          {detail.crossDealProjectCode && detail.crossDealProjectCode !== detail.projectCode ? <p><span className="text-muted-foreground">Cross-deal reference: </span><ProjectCodeLink code={detail.crossDealProjectCode} /></p> : null}
        </div>
        {/* PDF-style A4 document floating on a desk background. */}
        <div className="overflow-x-auto rounded-lg bg-muted/40 p-4 sm:p-6">
          {livePreview ? (
            <QuotationDocumentView doc={livePreview} />
          ) : (
            <p className="text-sm text-muted-foreground">The document can’t be shown right now. Reload the page to try again.</p>
          )}
        </div>
      </TabsContent>
    </Tabs>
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

/** A small "?" trigger that explains a domain concept inline, at the point of
 *  decision (tax mode, primary quotation, etc.). */
function InfoHint({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label}
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              <HelpCircleIcon className="size-3.5" />
            </button>
          }
        />
        <TooltipContent>{children}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
