"use client"
import { StatusCallout } from "@/components/status-callout"
import { formatQuantity } from "@/lib/quotation-quantity"
import { canEditQuotationAtStatus, isQuotationLapsed, returnToDraftBlocker } from "@/lib/quotation-role-rules"
import { LineMoveButtons } from "@/components/line-move-buttons"
import { useRecordTab } from "@/hooks/use-record-tab"

import { RecordHeaderActions } from "@/components/record-header-actions"
import { SetPrimaryQuotationButton } from "./set-primary-quotation-button"
import { DetailCardHeader } from "@/components/detail-page"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"

import { canSetQuotationPrimary } from "@/lib/quotation-primary"
import { businessToday, toDateString } from "@/lib/dates"

import { QuotationDuplicateDialog } from "@/components/quotation-duplicate-dialog"
import { ProjectCodeLink } from "@/components/project-code-link"
import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useForm, useFieldArray, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { Plus, Trash2, HelpCircleIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { QuotationDescriptionEditor } from "@/components/quotation-description"
import { QuotationDescription } from "@/components/quotation-description-view"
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { formatMoney, formatDate } from "@/lib/format"
import type { ActionResult } from "@/lib/action-result"
import {
  quotationLineSchema,
  headerDiscountSchema,
} from "@/lib/validation-quotation"
import { computeQuotation } from "@/server/services/quotation-math"
import {
  QUOTATION_CONTENT_LIMITS,
  snapshotQuotationLineDescription,
} from "@/lib/quotation-content"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { quotationActionsFor } from "@/lib/quotation-transitions"
import { canCreateQuotationRevision } from "@/lib/quotation-revision-policy"
import { realisationKindLabel } from "@/lib/quotation-won"
import {
  getQuotationFormMeta,
  getFunnelProductsForQuotationImport,
  updateQuotation,
  createQuotationRevision,
  duplicateQuotation,
  submitQuotationForApproval,
  approveQuotation,
  rejectQuotation,
  returnApprovedQuotationToDraft,
  recallQuotation,
  sendQuotation,
  rejectCustomerQuotation,
  setPrimaryQuotation,
  type QuotationAccountFamilyOption,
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
  headerDiscount: headerDiscountSchema,
  lines: z.array(quotationLineSchema).min(1, "Add at least one line item"),
})

type FormValues = z.infer<typeof schema>

const NO_TAX = "__none__"
/** Sentinel for "no project nature" in the editable picker. */
const NO_PROJECT_NATURE = "__none__"
const NO_CONTACT = "__none__"
const NO_SUBACCOUNT = "__header__"

type TaxOption = { id: string; name: string; ratePercent: string; isDefault: boolean }
type ProjectNatureOption = { code: string; name: string }

/** Per-affordance permission gates for the quotation actions. Defaults to fully
 * permitted so the component stays drop-in for any caller that omits them. */
export type QuotationPerms = {
  canUpdate: boolean
  canDirectApprove?: boolean
  canApprove: boolean
  canSend: boolean
  canAccept: boolean
  canDelete: boolean
  canCreateProject: boolean
  canCreateRevision: boolean
  /** `quotation.accept`: Mark as Won (which statuses depends on canManageAny, see canSeeMarkAsWon). */
  canMarkWon?: boolean
  /** Owner / Admin / Sales Admin: Undo Won while nothing is invoiced and no Project is linked. */
  canUndoWon?: boolean
  /** Owner / Admin / Sales Admin: edit approved and sent quotations, skip approval, act past Valid Until (JIE-114). */
  canManageAny?: boolean
}

const ALL_QUOTATION_PERMS: QuotationPerms = {
  canUpdate: true,
  canApprove: true,
  canSend: true,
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
  products = [],
  contacts = [],
  initialBillToAccounts = [],
  initialAccountFamily = [],
  project = null,
  documents = [],
  billingSchedule,
  billingScheduleCount = 0,
  funnelCurrency,
  funnelStatus,
  hasExistingPrimary = false,
  pendingWonRequest = false,
  perms = ALL_QUOTATION_PERMS,
  links,
}: {
  detail: QuotationDetail
  preview?: QuotationDocument | null
  taxOptions: TaxOption[]
  taxInclusive: boolean
  /** Tenant project-nature picklist; empty hides the picker. */
  projectNatures?: ProjectNatureOption[]
  /** Active catalog products for the line-item picker. */
  products?: ProductOption[]
  /** Customer and Bill To contacts available for the Attention snapshot. */
  contacts?: QuotationContactOption[]
  initialBillToAccounts?: { id: string; name: string }[]
  initialAccountFamily?: QuotationAccountFamilyOption[]
  /** The delivery project created from this quotation, if any. */
  project?: { id: string; projectCode: string } | null
  /** Files attached to this quotation (shown in the Documents tab). */
  billingSchedule?: React.ReactNode
  billingScheduleCount?: number
  funnelCurrency?: string | null
  funnelStatus?: string | null
  hasExistingPrimary?: boolean
  /** A Won request for this quotation waits for the manager's approval. */
  pendingWonRequest?: boolean
  documents?: SectionDocument[]
  perms?: QuotationPerms
  /** Related records this viewer can open. */
  links?: LinkAccess
}) {
  const router = useRouter()
  const { quotation, lines, opportunityName } = detail
  const isDraft = quotation.status === "draft"
  const isPendingApproval = quotation.status === "pending_approval"
  const isApproved = quotation.status === "approved"
  const isSent = quotation.status === "sent"
  const isAccepted = quotation.status === "won"
  // A draft is only editable when the user also holds the update permission.
  const [editing, setEditing] = React.useState(false)
  const isEditableStatus = canEditQuotationAtStatus(quotation.status, !!perms.canManageAny)
  const canEditDraft = isEditableStatus && perms.canUpdate && editing
  // Live totals while drafting or while Sales Admin edits an approved/sent quote.
  const isLive = isDraft || canEditDraft
  const lapsed = isQuotationLapsed(quotation.validUntil, businessToday())
  const createProjectHref = `/projects/new?funnelId=${quotation.funnelId}`
  const [busy, setBusy] = React.useState(false)
  const [confirmAction, setConfirmAction] = React.useState<
    | null
    | "submit"
    | "approve"
    | "reject_approval"
    | "send"
    | "customer_reject"
    | "reset_or_recall"
    | "revision"
  >(null)
  const [approvalReason, setApprovalReason] = React.useState("")
  // "Build" = the editor; "Preview" = the finished quotation document (toggle
  // like the funnel board/list).
  const [view, setView] = useRecordTab<string>("build", billingSchedule ? ["build","preview","documents","milestones"] : ["build","preview","documents"])

  // Whether the Actions card has anything to show for this user/status.
  const quotationActions = quotationActionsFor(quotation.status, {
    canUpdate: perms.canUpdate,
    canApprove: perms.canApprove,
    canSend: perms.canSend,
    canAccept: perms.canAccept,
  })
  const hasQuotationAction = (action: (typeof quotationActions)[number]) =>
    quotationActions.includes(action)
  const showSubmit = hasQuotationAction("submit_for_approval")
  const showApproval =
    isPendingApproval && hasQuotationAction("approve")
  const showSend = isApproved && hasQuotationAction("send")
  const showRecall = isPendingApproval && hasQuotationAction("recall")
  const showReset = isApproved && hasQuotationAction("return_to_draft") &&
    !returnToDraftBlocker(funnelStatus, !!perms.canManageAny)
  // Accept is now Mark as Won (below); the customer can still reject a sent quotation.
  const showCustomerReject =
    isSent && hasQuotationAction("reject_customer") && !pendingWonRequest
  const showCreateProject = isAccepted && !project && perms.canCreateProject
  const showDuplicate = perms.canCreateRevision && !quotation.deletedAt
  const showRevision =
    perms.canCreateRevision &&
    canCreateQuotationRevision(quotation.status, quotation.deletedAt)
  const showSetPrimary = canSetQuotationPrimary(quotation, perms.canUpdate, {
    funnelCurrency,
    funnelStatus,
  })
  const showVoid = perms.canUpdate && !quotation.deletedAt
  const showMarkWon = !!perms.canMarkWon && !quotation.deletedAt && !pendingWonRequest &&
    canSeeMarkAsWon(quotation.status, funnelStatus ?? "", !!perms.canManageAny, lapsed)
  // Lost / On Hold Funnel: the button is hidden; say why.
  const showReopenFirst = !!perms.canMarkWon && !quotation.deletedAt && (funnelStatus === "lost" || funnelStatus === "on_hold") &&
    canSeeMarkAsWon(quotation.status, "open", !!perms.canManageAny, lapsed) && quotation.status !== "won"
  const showUndoWon = !!perms.canUndoWon && isAccepted && !quotation.deletedAt
  const hasAnyAction =
    showMarkWon || showReopenFirst || showUndoWon || showSubmit || showApproval || showSend || showRecall || showReset || showCustomerReject || showCreateProject || showDuplicate || showRevision || showSetPrimary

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
      headerDiscount: quotation.headerDiscount ?? "0",
      lines:
        lines.length > 0
          ? lines.map((l) => ({
              lineId: l.id,
              accountId: l.accountId ?? "",
              productId: l.productId ?? "",
              projectNatureCode: l.projectNatureCode ?? "",
              uom: l.uom ?? "",
              description: l.description,
              quantity: formatQuantity(l.quantity),
              unitPrice: l.unitPrice,
              discountAmount: l.discountAmount,
            }))
          : [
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

  // Product picker items + a helper that fills a line from the chosen product.
  const NO_PRODUCT = "__custom__"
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
        { shouldValidate: true }
      )
      form.setValue(`lines.${index}.unitPrice`, Number(p.standardPrice).toString(), {
        shouldValidate: true,
      })
      form.setValue(`lines.${index}.uom`, p.uom ?? "")
    },
    [products, form]
  )

  const watchedBillToAccountId = useWatch({ control: form.control, name: "billToAccountId" })
  const [billToAccounts, setBillToAccounts] = React.useState<{ id: string; name: string }[]>(initialBillToAccounts)
  const [accountFamily, setAccountFamily] = React.useState<QuotationAccountFamilyOption[]>(initialAccountFamily)
  const [billingContacts, setBillingContacts] = React.useState(contacts)
  const lineItemsRef = React.useRef<HTMLDivElement>(null)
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
    }).catch(() => { if (active) toast.error("Could not load billing contacts") })
      .finally(() => { if (active) setBillingLoading(false) })
    return () => { active = false }
  }, [quotation.id, quotation.funnelId, watchedBillToAccountId])

  const { fields, append, remove, move } = useFieldArray({
    control: form.control,
    name: "lines",
  })

  // Live totals: watch lines + tax selection and recompute with the shared formula.
  const watchedLines = useWatch({ control: form.control, name: "lines" })
  const watchedTaxId = useWatch({ control: form.control, name: "taxSettingId" })
  const watchedQuoteDate = useWatch({ control: form.control, name: "quoteDate" })
  const watchedValidUntil = useWatch({ control: form.control, name: "validUntil" })
  const watchedNotes = useWatch({ control: form.control, name: "notes" })
  const watchedDelivery = useWatch({ control: form.control, name: "delivery" })
  const watchedPaymentTerm = useWatch({ control: form.control, name: "paymentTerm" })
  const watchedHeaderDiscount = useWatch({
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
        headerDiscount: watchedHeaderDiscount || "0",
        taxInclusive,
      }),
    [watchedLines, ratePercent, watchedHeaderDiscount, taxInclusive]
  )

  // A draft live-previews from the form; a sent/Won/etc. quote is a frozen
  // document — render the stored snapshot totals/line breakdown so editing a tax
  // rate later never retro-alters it.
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
  /** Before tax and header discount, so the column adds up to the subtotal. */
  const lineAmountAt = (i: number): number | string =>
    isLive ? totals.lines[i]?.lineSubtotal ?? 0 : lines[i]?.lineSubtotal ?? 0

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
        lines: (watchedLines ?? []).map((line, index) => ({
          ...(preview.lines[index] ?? lines[index]),
          ...line,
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
      headerDiscount: values.headerDiscount || "0",
      lines: values.lines.map((l) => ({
        lineId: l.lineId,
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
    const saved = { ...values, lines: values.lines.map((line,index)=>({...line,lineId:res.data.lineIds[index]})) }
    setSavedValues(saved)
    form.reset(saved)
    setEditing(false)
    toast.success("Quotation saved")
    setBusy(false)
  }

  async function onSetPrimary() {
    setBusy(true)
    const res = await setPrimaryQuotation(quotation.id)
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    const previousId = res.data.previousPrimaryId
    // Set-primary re-values the funnel + shifts the forecast, so make it
    // reversible: offer an Undo that restores the prior primary quote.
    toast.success("Set as primary quotation", {
      description: "This re-values the funnel and shifts the forecast.",
      ...(previousId
        ? {
            action: {
              label: "Undo",
              onClick: async () => {
                const undo = await setPrimaryQuotation(previousId)
                if (!undo.ok) {
                  showActionError(undo)
                  return
                }
                toast.success("Primary quotation restored")
              },
            },
          }
        : {}),
    })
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
            {lapsed && !isAccepted ? (
              <StatusCallout tone={perms.canManageAny ? "warning" : "danger"}>
                {perms.canManageAny
                  ? `The Valid Until date (${formatDate(quotation.validUntil)}) has passed. You can still send it or mark it won; this is recorded in the audit log.`
                  : `The Valid Until date (${formatDate(quotation.validUntil)}) has passed, so it can't be sent or won. ${quotation.status === "draft" ? "Set a new Valid Until date" : showReset ? "Use Return to Draft and set a new Valid Until date" : "Create a revision with a new Valid Until date"}, or ask Sales Admin.`}
              </StatusCallout>
            ) : null}
            {pendingWonRequest ? <StatusCallout tone="warning">{PENDING_WON_LOCK_MESSAGE}</StatusCallout> : null}
            {!isLive ? (
              <div className="rounded-lg border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
                {isPendingApproval
                  ? "This quotation is pending approval and is now read-only."
                  : isApproved
                    ? "This quotation is approved and read-only. Return it to Draft explicitly before editing; approval is required again before sending."
                    : isSent
                  ? `This quotation was sent${
                      quotation.sentAt
                        ? ` on ${formatDate(quotation.sentAt)}`
                        : ""
                    } and is now read-only.`
                  : isAccepted
                    ? `This quotation was marked as Won${
                        quotation.acceptedAt
                          ? ` on ${formatDate(quotation.acceptedAt)}`
                          : ""
                      } and is now read-only.`
                    : "This quotation is read-only."}
                {!isPendingApproval && !isApproved
                  ? " Create a revision from the funnel to change pricing."
                  : null}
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
                <FormField
                  control={form.control}
                  name="headerDiscount"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Header discount ({quotation.currency})</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={!canEditDraft}
                          placeholder="0.00"
                          {...field}
                        />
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

            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                <CardTitle>Quotation Line Items</CardTitle>
                {canEditDraft ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        const res = await getFunnelProductsForQuotationImport(quotation.funnelId)
                        if (!res.ok) {
                          showActionError(res)
                          return
                        }
                        if (res.data.length === 0) {
                          toast.info("Deal Scope is empty.")
                          return
                        }
                        append(
                          res.data.map((r) => ({
                            accountId: r.accountId ?? "",
                            productId: r.productId ?? "",
                            projectNatureCode: r.projectNatureCode ?? "",
                            uom: r.uom ?? "",
                            description: r.description,
                            quantity: Number(r.quantity).toString(),
                            unitPrice: Number(r.unitPrice).toString(),
                            discountAmount: Number(r.discountAmount || 0).toString(),
                          }))
                        )
                        toast.success(
                          `Imported ${res.data.length} item${res.data.length === 1 ? "" : "s"} from Deal Scope`
                        )
                      }}
                    >
                      Import from Deal Scope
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
                ) : null}
              </CardHeader>
              <CardContent ref={lineItemsRef} className="grid scroll-mt-20 gap-3">
                {form.formState.errors.lines?.root ? (
                  <p className="text-sm text-destructive">
                    {form.formState.errors.lines.root.message}
                  </p>
                ) : null}
                {fields.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No line items.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b text-left text-xs text-muted-foreground">
                          <th className="w-8 py-2 pr-2 font-medium">#</th>
                          <th className="py-2 pr-2 font-medium">Product</th>
                          {hasSubaccounts ? <th className="py-2 pr-2 font-medium">Subaccount</th> : null}
                          <th className="w-14 py-2 pr-2 font-medium">UOM</th>
                          <th className="w-20 py-2 pr-2 text-right font-medium">
                            Quantity
                          </th>
                          <th className="w-28 py-2 pr-2 text-right font-medium">
                            Unit price{labelTaxInclusive ? " (incl. tax)" : ""}
                          </th>
                          <th className="w-28 py-2 pr-2 text-right font-medium">Discount ({quotation.currency})</th>
                          <th className="w-28 py-2 pr-2 text-right font-medium">Amount (excl. tax)</th>
                          {canEditDraft ? <th className="w-8 py-2" /> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map((f, i) => {
                          const line = watchedLines?.[i]
                          return (
                            <React.Fragment key={f.id}>
                            <tr className="align-top">
                              <td className="py-1.5 pr-2 text-muted-foreground tabular-nums">
                                {i + 1}
                              </td>
                              <td className="py-1.5 pr-2">
                                {!canEditDraft && canOpenRecord(links, "product", line?.productId) ? (
                                  <span className="inline-block min-w-44">
                                    <RecordReference
                                      href={`/products/${line?.productId}`}
                                      label={products.find((product) => product.id === line?.productId)?.name ?? "View product"}
                                    />
                                  </span>
                                ) : products.length > 0 ? (
                                  <Combobox
                                    value={line?.productId || NO_PRODUCT}
                                    onChange={(v) =>
                                      applyProduct(i, v || NO_PRODUCT)
                                    }
                                    options={productItems}
                                    disabled={!canEditDraft}
                                    placeholder="Pick a product…"
                                    searchPlaceholder="Search products…"
                                    emptyMessage="No products found."
                                    className="min-w-44"
                                  />
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </td>
                              {hasSubaccounts ? (
                                <td className="py-1.5 pr-2">
                                  {canEditDraft ? (
                                    <Select
                                      value={line?.accountId || NO_SUBACCOUNT}
                                      onValueChange={(v) =>
                                        form.setValue(`lines.${i}.accountId`, !v || v === NO_SUBACCOUNT ? "" : v)
                                      }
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
                                  ) : (
                                    <span className="text-xs text-muted-foreground">
                                      {(() => {
                                        const sub = accountFamily.find((acc) => acc.id === line?.accountId)
                                        return sub ? (sub.code ? `${sub.code} — ${sub.name}` : sub.name) : "Same as quotation"
                                      })()}
                                    </span>
                                  )}
                                </td>
                              ) : null}
                              <td className="py-1.5 pr-2">
                                {canEditDraft ? (
                                  <Input
                                    className="w-24"
                                    placeholder="UOM"
                                    aria-label={`Line ${i + 1} UOM`}
                                    {...form.register(`lines.${i}.uom`)}
                                  />
                                ) : (
                                  <span className="text-muted-foreground">{line?.uom || "—"}</span>
                                )}
                              </td>
                              <td className="py-1.5 pr-2">
                                <Input
                                  type="number"
                                  step="0.001"
                                  min="0"
                                  className="w-20 text-right tabular-nums"
                                  disabled={!canEditDraft}
                                  {...form.register(`lines.${i}.quantity`)}
                                />
                              </td>
                              <td className="py-1.5 pr-2">
                                {canEditDraft ? (
                                  <Input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    className="w-26 text-right tabular-nums"
                                    aria-label={`Line ${i + 1} unit price`}
                                    {...form.register(`lines.${i}.unitPrice`)}
                                  />
                                ) : (
                                  <span className="block text-right tabular-nums text-muted-foreground">
                                    {formatMoney(line?.unitPrice ?? 0, quotation.currency)}
                                  </span>
                                )}
                              </td>
                              <td className="py-1.5 pr-2">
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  className="w-24 text-right tabular-nums"
                                  disabled={!canEditDraft}
                                  {...form.register(`lines.${i}.discountAmount`)}
                                />
                              </td>
                              <td className="py-1.5 pr-2 text-right font-medium tabular-nums">
                                {formatMoney(lineAmountAt(i), quotation.currency)}
                              </td>
                              {canEditDraft ? (
                                <td className="py-1.5 text-right">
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
                              ) : null}
                            </tr>
                            <tr className="border-b last:border-0">
                              <td colSpan={(canEditDraft ? 8 : 7) + (hasSubaccounts ? 1 : 0)} className="px-3 pb-4 pt-1">
                                {canEditDraft ? (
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
                                ) : (
                                  <QuotationDescription value={line?.description ?? ""} className="py-2" />
                                )}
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
                )}
              </CardContent>
            </Card>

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
            {(quotation.isPrimary || quotation.status === "won") ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {quotation.isPrimary ? (
                  <>
                    <Badge variant="secondary" className="w-fit">
                      Primary quotation
                    </Badge>
                    <InfoHint label="What is the primary quotation?">
                      The primary quotation supplies the Funnel’s quoted net value.
                      Deal value and forecast use Deal Scope or primary quotation net; manual estimate if neither exists.
                    </InfoHint>
                  </>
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
                      {perms.canDirectApprove ? "Approval locks editing and allows this quotation to be sent." : "Submission locks editing until an approver returns it to Draft or approves it."}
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
                        {quotation.quoteNumber} can be sent once it is approved.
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
            {showSend ? (
              <AlertDialog
                open={confirmAction === "send"}
                onOpenChange={(next) => !busy && setConfirmAction(next ? "send" : null)}
              >
                <AlertDialogTrigger
                  render={
                    <Button variant="default" disabled={busy}>
                      Send
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Send this quotation?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Sending freezes {quotation.quoteNumber}: it becomes
                      read-only and its pricing, line items and tax rate are
                      locked in. To change anything afterwards you’ll need to
                      create a revision from the funnel.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={busy}
                      onClick={(event) => {
                        event.preventDefault()
                        void submitAction(
                          () => sendQuotation(quotation.id),
                          "Quotation sent"
                        )
                      }}
                    >
                      {busy ? "Sending…" : "Send"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {showMarkWon ? (
              <MarkWonDialog
                quotationId={quotation.id}
                quoteNumber={quotation.quoteNumber}
                manageAny={!!perms.canManageAny}
                canCreateRevision={perms.canCreateRevision && canCreateQuotationRevision(quotation.status, quotation.deletedAt)}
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
                        Rejecting {quotation.quoteNumber} drops it from the
                        funnel’s value. If it’s the primary quotation, another live
                        quotation is promoted in its place.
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
                      Approval metadata clears. Any later send requires approval again.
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
            {showSetPrimary ? (
              <SetPrimaryQuotationButton
                disabled={busy}
                onSetPrimary={onSetPrimary}
                quoteNumber={quotation.quoteNumber}
                netLabel={formatMoney(Number(quotation.subtotal) - Number(quotation.discountTotal), quotation.currency)}
                hasExistingPrimary={hasExistingPrimary}
              />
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
                  ? [{ kind: "funnel" as const, label: opportunityName ?? "Funnel", href: `/funnel/${quotation.funnelId}` }]
                  : []),
                ...(detail.container && canOpenRecord(links, "opportunity", detail.container.id)
                  ? [{ kind: "opportunity" as const, label: detail.container.name, href: `/opportunities/${detail.container.id}` }]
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
