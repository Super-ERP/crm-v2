"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { ArrowRight, HelpCircleIcon } from "lucide-react"
import { RecordPageHeader } from "@/components/record-page-header"
import { toast } from "sonner"

import { StagePathView, type PathNote, type PathStep } from "@/components/stage-path-view"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { RecordApprovalBanner } from "@/components/record-approval-banner"
import { canEditQuotationAtStatus, isQuotationLapsed, returnToDraftBlocker } from "@/lib/quotation-role-rules"
import { useRecordTab } from "@/hooks/use-record-tab"
import { QuotationBomSelector } from "@/components/quotation-bom-selector"
import { CountTab } from "@/components/detail-page"
import { RecordVoidButton } from "@/components/record-void-button"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import { useAppQuery } from "@/hooks/use-app-query"
import { businessToday, toDateString } from "@/lib/dates"
import { QuotationDuplicateDialog } from "@/components/quotation-duplicate-dialog"
import { ProjectCodeLink } from "@/components/project-code-link"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Combobox } from "@/components/ui/combobox"
import { Badge } from "@/components/ui/badge"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import type { ProductOption } from "@/lib/lookups"
import { StatusBadge } from "@/components/status-badge"
import { RelatedQuickLinks } from "@/components/object-tile"
import { DocumentsSection, type SectionDocument } from "@/components/documents-section"
import { Separator } from "@/components/ui/separator"
import { MarkWonDialog, SwapWonDialog, UndoWonDialog } from "./mark-won-dialog"
import { requestReversalAction } from "@/app/(app)/approvals/reversal-actions"
import { canSeeMarkAsWon, PENDING_WON_LOCK_MESSAGE, realisationKindLabel } from "@/lib/quotation-won"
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
import { buildQuotationSteps, type QuotationStep } from "@/lib/quotation-stepper"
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
  deleteQuotation,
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
  bomDescriptions: z.record(z.string(), z.string()),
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
  project: _project = null,
  documents = [],
  billingSchedule,
  billingScheduleCount = 0,
  funnelStatus,
  pendingWonRequest = false,
  pendingWonRequestInfo = null,
  pendingUndoWonRequest = null,
  swapCandidates = [],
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
  pendingWonRequestInfo?: { id: string; requesterMemberId: string; canApprove: boolean; canCancel: boolean } | null
  pendingUndoWonRequest?: { id: string; reason: string } | null
  swapCandidates?: { id: string; quoteNumber: string }[]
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
  const [busy, setBusy] = React.useState(false)
  const [duplicateOpen, setDuplicateOpen] = React.useState(false)
  const [undoWonOpen, setUndoWonOpen] = React.useState(false)
  const [requestUndoWonOpen, setRequestUndoWonOpen] = React.useState(false)
  const [requestUndoWonReason, setRequestUndoWonReason] = React.useState("")
  const [swapWonOpen, setSwapWonOpen] = React.useState(false)
  const [confirmAction, setConfirmAction] = React.useState<
    | null
    | "submit"
    | "approve"
    | "reject_approval"
    | "customer_reject"
    | "reset_or_recall"
    | "revision"
    | "delete_draft"
  >(null)
  const [approvalReason, setApprovalReason] = React.useState("")
  const [view, setView] = useRecordTab<string>(
    "build",
    billingSchedule ? ["build", "preview", "documents", "milestones"] : ["build", "preview", "documents"]
  )

  const quotationActions = quotationActionsFor(quoteStatus, {
    canUpdate: perms.canUpdate,
    canApprove: perms.canApprove,
    canAccept: perms.canAccept,
  })
  const hasQuotationAction = (action: (typeof quotationActions)[number]) =>
    quotationActions.includes(action)
  const showSubmit = hasQuotationAction("submit_for_approval") && !pendingWonRequest && !bomOutdated
  const showApproval = isPendingApproval && hasQuotationAction("approve")
  const showRecall = isPendingApproval && hasQuotationAction("recall") && !pendingWonRequest
  const showReset =
    isApproved &&
    !bomOutdated &&
    !pendingWonRequest &&
    hasQuotationAction("return_to_draft") &&
    !returnToDraftBlocker(funnelStatus, !!perms.canManageAny)
  const showCustomerReject =
    isApproved && !bomOutdated && hasQuotationAction("reject_customer") && !pendingWonRequest
  const showDuplicate = perms.canCreateRevision && !quotation.deletedAt
  const showRevision =
    perms.canCreateRevision &&
    !bomOutdated &&
    canCreateQuotationRevision(quoteStatus, quotation.deletedAt)
  const showDeleteDraft = isDraft && perms.canUpdate && !pendingWonRequest && !quotation.deletedAt
  const showVoid = !isDraft && perms.canUpdate && !quotation.deletedAt
  const showMarkWon =
    !bomOutdated &&
    !!perms.canMarkWon &&
    !quotation.deletedAt &&
    !pendingWonRequest &&
    canSeeMarkAsWon(quoteStatus, funnelStatus ?? "", !!perms.canManageAny, lapsed, bomOutdated)
  const showReopenFirst =
    !bomOutdated &&
    !!perms.canMarkWon &&
    !quotation.deletedAt &&
    (funnelStatus === "lost" || funnelStatus === "on_hold") &&
    canSeeMarkAsWon(quoteStatus, "open", !!perms.canManageAny, lapsed, bomOutdated) &&
    quotation.status !== "won"
  const showUndoWon = !!perms.canUndoWon && isAccepted && !quotation.deletedAt
  const showRequestUndoWon = !perms.canUndoWon && perms.canUpdate && isAccepted && !quotation.deletedAt && !pendingUndoWonRequest
  const showSwapWon = showUndoWon && perms.canAccept && swapCandidates.length > 0 && !pendingWonRequest
  const hasCopyGroup = showDuplicate || showRevision
  const hasReversalGroup = showRecall || showReset || showCustomerReject || showUndoWon || showRequestUndoWon || showSwapWon || showDeleteDraft
  const hasMoreMenu = hasCopyGroup || hasReversalGroup || showVoid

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
      bomDescriptions: {},
    },
  })

  const watchedForm = useWatch({ control: form.control })
  const [savedValues, setSavedValues] = React.useState(() => form.getValues())
  const confirmDiscard = useUnsavedChanges(
    editing && JSON.stringify(watchedForm) !== JSON.stringify(savedValues),
    busy
  )
  function cancelEditing() {
    if (!confirmDiscard()) return
    form.reset(savedValues)
    setEditing(false)
  }

  const watchedBillToAccountId = useWatch({ control: form.control, name: "billToAccountId" })
  const metaQuery = useAppQuery({
    queryKey: ["quotation-form-meta", quotation.id, quotation.funnelId, watchedBillToAccountId],
    queryFn: async () => {
      try {
        return await getQuotationFormMeta(
          quotation.funnelId,
          watchedBillToAccountId === "__funnel__" ? null : watchedBillToAccountId,
          quotation.id
        )
      } catch (err) {
        toast.error("Could not load billing contacts")
        throw err
      }
    },
    staleTime: 15_000,
    retry: false,
  })
  const bomItems = metaQuery.data?.bomItems ?? initialBomItems
  const billToAccounts = metaQuery.data?.billToAccounts ?? initialBillToAccounts
  const accountFamily = metaQuery.data?.accountFamily ?? initialAccountFamily
  const billingContacts = metaQuery.data?.contacts ?? contacts
  const attentionContact =
    billingContacts.find((contact) => contact.id === quotation.attentionContactId) ??
    contacts.find((contact) => contact.id === quotation.attentionContactId)
  const billingAccount = metaQuery.data?.billingAccount ?? preview?.account ?? null
  const watchedAttentionContactId = useWatch({ control: form.control, name: "attentionContactId" })
  const billingLoading = metaQuery.isFetching
  const hasSubaccounts = accountFamily.length > 1

  const rawSelectedBomIds = useWatch({ control: form.control, name: "selectedBomIds" })
  const watchedSelectedBomIds = React.useMemo(() => rawSelectedBomIds ?? [], [rawSelectedBomIds])
  const watchedBomDescriptions = useWatch({ control: form.control, name: "bomDescriptions" })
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
  const hasDiscount = Number(display.discountTotal) !== 0
  const effectiveTaxRate = isLive
    ? Number(ratePercent) > 0
      ? Number(ratePercent)
      : null
    : quotation.taxRateSnapshot != null
      ? Number(quotation.taxRateSnapshot)
      : null
  const taxSummaryLabel =
    effectiveTaxRate != null ? `Tax (${effectiveTaxRate.toFixed(2)}%)` : "Tax"

  const livePreview =
    preview && isLive
      ? {
          ...preview,
          account: billingAccount,
          contact: billingContacts.find((contact) => contact.id === watchedAttentionContactId) ?? null,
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
            description: watchedBomDescriptions?.[line.id] ?? line.description,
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
    if (current && !items.some((p) => p.value === current)) {
      items.push({ value: current, label: current })
    }
    return items
  }, [projectNatures, quotation.projectNatureCode])
  const projectNatureName =
    projectNatureItems.find((p) => p.value === quotation.projectNatureCode)?.label ??
    quotation.projectNatureCode

  const taxSelectItems = React.useMemo(
    () => [
      { value: NO_TAX, label: "No tax" },
      ...taxOptions.map((t) => ({
        value: t.id,
        label: `${t.name} (${Number(t.ratePercent).toFixed(2)}%)`,
      })),
    ],
    [taxOptions]
  )
  const projectNatureSelectItems = React.useMemo(
    () => [{ value: NO_PROJECT_NATURE, label: "None" }, ...projectNatureItems],
    [projectNatureItems]
  )
  const attentionSelectItems = React.useMemo(
    () => [
      { value: NO_CONTACT, label: "No contact" },
      ...billingContacts.map((contact) => ({
        value: contact.id,
        label: `${contact.name}${contact.companyName ? ` — ${contact.companyName}` : ""}${contact.isPrimary ? " (Primary)" : ""}`,
      })),
    ],
    [billingContacts]
  )

  const selectedTaxOption = quotation.taxSettingId
    ? taxOptions.find((t) => t.id === quotation.taxSettingId) ?? null
    : null
  const readonlyTaxLabel = selectedTaxOption
    ? `${selectedTaxOption.name} (${Number(selectedTaxOption.ratePercent).toFixed(2)}%)`
    : quotation.taxRateSnapshot != null && Number(quotation.taxRateSnapshot) > 0
      ? `${Number(quotation.taxRateSnapshot).toFixed(2)}%`
      : "No tax"

  const billToId = quotation.billToAccountId
  const funnelAccountId = detail.funnelAccountId ?? detail.accountId
  const isSeparateBillTo = Boolean(billToId && funnelAccountId && billToId !== funnelAccountId)
  const resolvedBillToName = billToId
    ? billToAccounts.find((a) => a.id === billToId)?.name ??
      accountFamily.find((a) => a.id === billToId)?.name ??
      (preview?.account?.name && detail.accountId === billToId ? preview.account.name : null) ??
      detail.accountName ??
      "—"
    : detail.funnelAccountName ?? detail.accountName ?? "—"
  const billToRoleLabel = isSeparateBillTo
    ? accountFamily.some((m) => m.id === billToId)
      ? "Subaccount"
      : "Reseller"
    : null

  const steps = buildQuotationSteps({
    status: quoteStatus,
    bomOutdated,
    pendingWonRequest,
  })
  const showHeaderEdit = isEditableStatus && perms.canUpdate && !pendingWonRequest
  const showLapsedNotice = lapsed && !isAccepted && !bomOutdated

  async function onSave(values: FormValues) {
    setBusy(true)
    const res = await updateQuotation(quotation.id, {
      taxSettingId: values.taxSettingId === NO_TAX ? null : values.taxSettingId,
      projectNatureCode:
        values.projectNatureCode === NO_PROJECT_NATURE ? null : values.projectNatureCode,
      quoteDate: values.quoteDate,
      validUntil: values.validUntil || null,
      notes: values.notes || null,
      delivery: values.delivery || null,
      paymentTerm: values.paymentTerm || null,
      billToAccountId: values.billToAccountId === "__funnel__" ? null : values.billToAccountId,
      attentionContactId:
        values.attentionContactId === NO_CONTACT ? null : values.attentionContactId || null,
      lines: values.selectedBomIds.map((id) => {
        const editedDesc = values.bomDescriptions?.[id]?.trim()
        return {
          opportunityProductId: id,
          ...(editedDesc ? { description: editedDesc } : {}),
        }
      }),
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

  async function onDuplicate(destination: {
    funnelId: string
    billToAccountId: string | null
    attentionContactId: string | null
  }) {
    setBusy(true)
    const res = await duplicateQuotation(quotation.id, destination)
    if (!res.ok) {
      showActionError(res)
      setBusy(false)
      return
    }
    setDuplicateOpen(false)
    if (res.data.attentionNeedsSelection) {
      toast.warning("Draft created. Select Attention from the Bill To account or funnel customer.")
    } else {
      toast.success("Quotation duplicated as a new Draft")
    }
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
    if (res.data.attentionNeedsSelection) {
      toast.warning("Draft created. Select Attention from the Bill To account or funnel customer.")
    } else {
      toast.success("Revision created")
    }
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
    setApprovalReason("")
    toast.success(typeof successMsg === "function" ? successMsg(res.data) : successMsg)
    if (options?.redirect) router.push(options.redirect)
    setBusy(false)
  }

  return (
    <div className="grid gap-4">
      <RecordPageHeader
        breadcrumbs={[
          { label: "Quotations", href: "/quotations" },
          ...(canOpenRecord(links, "funnel", quotation.funnelId)
            ? [{ label: opportunityName ?? "Funnel", href: `/funnel/${quotation.funnelId}` }]
            : []),
          { label: quotation.quoteNumber },
        ]}
        title={quotation.quoteNumber}
        badges={
          <>
            <StatusBadge status={quotation.status} className="capitalize" />
            {pendingWonRequest ? (
              <StatusBadge
                status="pending"
                tone="warning"
                label="Won — waiting for approval"
              />
            ) : null}
            {bomOutdated ? (
              <Badge variant="outline" className="w-fit font-normal text-muted-foreground">
                Superseded
              </Badge>
            ) : null}
            {quotation.status === "won" ? (
              <Badge variant="outline" className="w-fit">
                {realisationKindLabel(quotation.realisationKind)}
              </Badge>
            ) : null}
            {showLapsedNotice ? (
              <StatusBadge
                status="expired"
                tone={perms.canManageAny ? "warning" : "danger"}
                label="Expired"
              />
            ) : null}
          </>
        }
        actionsAriaLabel="Quotation actions"
        actions={
          editing ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || billingLoading}
                onClick={cancelEditing}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={busy || billingLoading}
                onClick={form.handleSubmit(onSave)}
              >
                {busy ? "Saving…" : "Save changes"}
              </Button>
            </>
          ) : (
            <>
              {showSubmit ? (
                <Button
                  variant="default"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirmAction("submit")}
                >
                  {perms.canDirectApprove ? "Approve quotation" : "Submit for approval"}
                </Button>
              ) : showMarkWon ? (
                <MarkWonDialog
                  quotationId={quotation.id}
                  quoteNumber={quotation.quoteNumber}
                  manageAny={!!perms.canManageAny}
                  canCreateRevision={
                    perms.canCreateRevision &&
                    canCreateQuotationRevision(quoteStatus, quotation.deletedAt)
                  }
                  canCreateProject={perms.canCreateProject}
                  projectNatures={projectNatures}
                />
              ) : null}
              <PrintButton quotationId={quotation.id} quoteNumber={quotation.quoteNumber} />
              {showHeaderEdit ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEditing(true)}
                >
                  Edit
                </Button>
              ) : null}
              {hasMoreMenu ? (
                <RecordVoidButton
                  target={{ type: "quotation", id: quotation.id }}
                  allowVoid={showVoid}
                  allowRelated={false}
                  actionLabel="More actions"
                  menuItems={
                    hasCopyGroup || hasReversalGroup ? (
                      <>
                        {showDuplicate ? (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => setDuplicateOpen(true)}
                          >
                            Duplicate
                          </DropdownMenuItem>
                        ) : null}
                        {showRevision ? (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => setConfirmAction("revision")}
                          >
                            Create revision
                          </DropdownMenuItem>
                        ) : null}
                        {hasCopyGroup && hasReversalGroup ? <DropdownMenuSeparator /> : null}
                        {showRecall ? (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => setConfirmAction("reset_or_recall")}
                          >
                            Recall to Draft
                          </DropdownMenuItem>
                        ) : null}
                        {showReset ? (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => setConfirmAction("reset_or_recall")}
                          >
                            Return to Draft
                          </DropdownMenuItem>
                        ) : null}
                        {showCustomerReject ? (
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setConfirmAction("customer_reject")}
                          >
                            Customer declined
                          </DropdownMenuItem>
                        ) : null}
                        {showSwapWon ? (
                          <DropdownMenuItem
                            disabled={busy}
                            onClick={() => setSwapWonOpen(true)}
                          >
                            Replace with approved quote…
                          </DropdownMenuItem>
                        ) : null}
                        {showUndoWon ? (
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setUndoWonOpen(true)}
                          >
                            Undo Won
                          </DropdownMenuItem>
                        ) : null}
                        {showRequestUndoWon ? (
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setRequestUndoWonOpen(true)}
                          >
                            Request Undo Won…
                          </DropdownMenuItem>
                        ) : null}
                        {showDeleteDraft ? (
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={busy}
                            onClick={() => setConfirmAction("delete_draft")}
                          >
                            Delete draft
                          </DropdownMenuItem>
                        ) : null}
                      </>
                    ) : undefined
                  }
                />
              ) : null}
            </>
          )
        }
      />

      <QuotationStepper
        steps={steps}
        status={quoteStatus}
        bomOutdated={bomOutdated}
        newerQuoteNumber={newerQuote?.quoteNumber ?? null}
      />

      {isPendingApproval ? (
        <RecordApprovalBanner
          tone="warning"
          data-quotation-approval-bar
          title={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium text-foreground">Pending approval</span>
              <span className="tabular-nums text-muted-foreground">
                {formatMoney(display.total, quotation.currency)}
              </span>
            </div>
          }
          actions={
            (showApproval || showRecall) && !editing ? (
              <>
                {showApproval ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirmAction("reject_approval")}
                    >
                      Return to Draft
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirmAction("approve")}
                    >
                      Approve
                    </Button>
                  </>
                ) : showRecall ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setConfirmAction("reset_or_recall")}
                  >
                    Recall to Draft
                  </Button>
                ) : null}
              </>
            ) : undefined
          }
        />
      ) : null}

      {bomOutdated || showLapsedNotice || showReopenFirst ? (
        <div data-quotation-status-hints className="flex flex-wrap items-center gap-2">
          {bomOutdated ? (
            <div className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-xs">
              <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
              <span className="font-medium text-foreground">BOM updated</span>
              {newerQuote ? (
                <Link
                  href={`/quotations/${newerQuote.id}`}
                  className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                >
                  Open {newerQuote.quoteNumber}
                  <ArrowRight className="size-3" aria-hidden />
                </Link>
              ) : null}
            </div>
          ) : null}

          {showLapsedNotice ? (
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-quotation-lapsed-hint
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        perms.canManageAny ? "bg-warning" : "bg-destructive"
                      )}
                      aria-hidden
                    />
                    Expired · {formatDate(quotation.validUntil)}
                  </button>
                }
              />
              <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                {perms.canManageAny
                  ? "Marking as Won is recorded in the audit log."
                  : isDraft
                    ? "Update Valid until before sending or winning."
                    : showReset
                      ? "Return to Draft to extend Valid until."
                      : "Create a revision to extend Valid until."}
              </PopoverContent>
            </Popover>
          ) : null}

          {showReopenFirst ? (
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-quotation-reopen-hint
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                    {funnelStatus === "lost" ? "Funnel Closed Lost" : "Funnel closed"}
                  </button>
                }
              />
              <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                {funnelStatus === "lost"
                  ? "Clone the Funnel and duplicate this quotation into it."
                  : "Reopen the Funnel before marking this quotation as Won."}
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
      ) : null}

      {pendingWonRequest ? (
        <RecordApprovalBanner
          tone="warning"
          title={PENDING_WON_LOCK_MESSAGE}
          href={
            pendingWonRequestInfo
              ? `/approvals?tab=${pendingWonRequestInfo.canApprove ? "incoming" : "mine"}&kind=stage&id=${pendingWonRequestInfo.id}`
              : undefined
          }
          linkLabel={pendingWonRequestInfo?.canApprove ? "Review Won request" : "View request"}
        />
      ) : null}

      {pendingUndoWonRequest ? (
        <RecordApprovalBanner
          tone="warning"
          title="An Undo Won reversal request is awaiting review."
          href={`/approvals?tab=mine&kind=reversal&id=${pendingUndoWonRequest.id}`}
          linkLabel="View request"
        />
      ) : null}

      {quotation.rejectionReason && (isDraft || quoteStatus === "rejected") ? (
        <RecordApprovalBanner
          tone="danger"
          title={
            <>
              <span className="font-medium">{quoteStatus === "rejected" ? "Rejected:" : "Previous rejection reason:"}</span>{" "}
              {quotation.rejectionReason}
            </>
          }
        />
      ) : null}

      <Tabs
        value={view}
        onValueChange={setView}
        className={cn(
          "gap-4",
          "[&>[data-slot=tabs-list]]:w-full [&>[data-slot=tabs-list]]:justify-start [&>[data-slot=tabs-list]]:gap-1 [&>[data-slot=tabs-list]]:rounded-none [&>[data-slot=tabs-list]]:border-b [&>[data-slot=tabs-list]]:bg-transparent [&>[data-slot=tabs-list]]:px-0 [&>[data-slot=tabs-list]]:py-0",
          "[&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:h-auto [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:flex-none [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:rounded-none [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-0 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-b-2 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:bg-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:px-3 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:py-2.5 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:shadow-none",
          "[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:border-primary [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:bg-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:text-foreground [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:shadow-none",
          "dark:[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:border-primary dark:[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:bg-transparent"
        )}
      >
        <TabsList>
          <TabsTrigger value="build">Build</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <CountTab value="documents" count={documents.length}>
            Documents
          </CountTab>
          {billingSchedule ? (
            <CountTab value="milestones" count={billingScheduleCount}>
              Payment milestones
            </CountTab>
          ) : null}
        </TabsList>

        {billingSchedule ? (
          <TabsContent value="milestones">{billingSchedule}</TabsContent>
        ) : null}

        <TabsContent value="build">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSave)} className="grid gap-6">
              {editing ? <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true" /> : null}
              <div className="grid items-start gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
                <div className="grid h-fit gap-6 lg:order-1">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-sm">Financial Summary</CardTitle>
                    </CardHeader>
                    <CardContent className="grid gap-2 text-sm">
                      <Row
                        label="Subtotal (excl. tax)"
                        value={formatMoney(display.subtotal, quotation.currency)}
                      />
                      {hasDiscount ? (
                        <>
                          <Row
                            label="Discount"
                            value={formatMoney(display.discountTotal, quotation.currency)}
                          />
                          <Row
                            label="Net total (excl. tax)"
                            value={formatMoney(
                              Number(display.subtotal) - Number(display.discountTotal),
                              quotation.currency
                            )}
                          />
                        </>
                      ) : null}
                      <Row
                        label={taxSummaryLabel}
                        value={formatMoney(display.taxTotal, quotation.currency)}
                      />
                      <Separator className="my-1" />
                      <div className="flex items-center justify-between font-medium">
                        <span>Total (incl. tax)</span>
                        <span className="tabular-nums">
                          {formatMoney(display.total, quotation.currency)}
                        </span>
                      </div>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle className="text-sm">Related</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <RelatedQuickLinks
                        items={[
                          ...(canOpenRecord(links, "funnel", quotation.funnelId)
                            ? [
                                {
                                  kind: "funnel" as const,
                                  label: opportunityName ?? "Funnel",
                                  meta: "Funnel",
                                  href: `/funnel/${quotation.funnelId}`,
                                },
                              ]
                            : []),
                          ...(detail.container && canOpenRecord(links, "opportunity", detail.container.id)
                            ? [
                                {
                                  kind: "opportunity" as const,
                                  label: detail.container.name,
                                  meta: "Opportunity",
                                  href: `/opportunities/${detail.container.id}`,
                                },
                              ]
                            : []),
                          ...(detail.accountId && canOpenRecord(links, "account", detail.accountId)
                            ? [
                                {
                                  kind: "account" as const,
                                  label: detail.accountName ?? "Account",
                                  meta: "Account",
                                  href: `/accounts/${detail.accountId}`,
                                },
                              ]
                            : []),
                          ...(attentionContact && canOpenRecord(links, "person", attentionContact.id)
                            ? [
                                {
                                  kind: "contact" as const,
                                  label: attentionContact.name,
                                  meta: "Attention",
                                  href: `/persons/${attentionContact.id}`,
                                },
                              ]
                            : []),
                          ...(billingSchedule
                            ? [
                                {
                                  kind: "milestone" as const,
                                  label: "Payment milestones",
                                  count: billingScheduleCount,
                                  onSelect: () => setView("milestones"),
                                },
                              ]
                            : []),
                          {
                            kind: "product" as const,
                            label: "Products",
                            count: lines.filter((l) => l.productId).length,
                            onSelect: () =>
                              lineItemsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
                          },
                        ]}
                      />
                    </CardContent>
                  </Card>
                </div>

                <div className="min-w-0 lg:order-2">
                  <fieldset disabled={busy} className="contents">
                    <Card>
                      <CardHeader>
                        <CardTitle>Quotation Information</CardTitle>
                      </CardHeader>
                    <CardContent>
                      {!canEditDraft ? (
                        <div
                          data-quotation-facts="readonly"
                          className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2"
                        >
                          <FactItem
                            label="Quotation date"
                            value={quotation.quoteDate ? formatDate(quotation.quoteDate) : "—"}
                          />
                          <FactItem
                            label="Valid until"
                            value={
                              quotation.validUntil ? (
                                <span className="inline-flex flex-wrap items-center gap-1.5">
                                  <span>{formatDate(quotation.validUntil)}</span>
                                  {showLapsedNotice ? (
                                    <StatusBadge
                                      status="expired"
                                      tone={perms.canManageAny ? "warning" : "danger"}
                                      label="Expired"
                                    />
                                  ) : null}
                                </span>
                              ) : (
                                "—"
                              )
                            }
                          />
                          <FactItem
                            label="Tax"
                            value={
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span>{readonlyTaxLabel}</span>
                                <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">
                                  {labelTaxInclusive ? "incl." : "excl."}
                                </Badge>
                              </span>
                            }
                          />
                          <FactItem
                            label="Bill To"
                            value={
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span>{resolvedBillToName}</span>
                                {billToRoleLabel ? (
                                  <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">
                                    {billToRoleLabel}
                                  </Badge>
                                ) : null}
                              </span>
                            }
                          />
                          <FactItem
                            label="Attention"
                            value={
                              attentionContact ? (
                                canOpenRecord(links, "person", attentionContact.id) ? (
                                  <Link
                                    href={`/persons/${attentionContact.id}`}
                                    className="font-medium text-primary hover:underline"
                                  >
                                    {attentionContact.name}
                                  </Link>
                                ) : (
                                  attentionContact.name
                                )
                              ) : (
                                "—"
                              )
                            }
                          />
                          {projectNatureName ? (
                            <FactItem label="Project nature" value={projectNatureName} />
                          ) : null}
                          {quotation.delivery?.trim() ? (
                            <FactItem label="Delivery" value={quotation.delivery} />
                          ) : null}
                          {quotation.paymentTerm?.trim() ? (
                            <FactItem label="Payment term" value={quotation.paymentTerm} />
                          ) : null}
                          {quotation.notes?.trim() ? (
                            <FactItem
                              label="Notes"
                              value={<span className="whitespace-pre-wrap">{quotation.notes}</span>}
                              className="sm:col-span-2"
                            />
                          ) : null}
                        </div>
                      ) : (
                        <div className="grid gap-4 sm:grid-cols-2">
                          <FormField
                            control={form.control}
                            name="billToAccountId"
                            render={({ field }) => (
                              <FormItem className={hasSubaccounts ? "sm:col-span-2" : undefined}>
                                <FormLabel>Bill To (Reseller / Account)</FormLabel>
                                <FormControl>
                                  <Combobox
                                    value={field.value}
                                    onChange={(value) => {
                                      field.onChange(value)
                                      form.setValue("attentionContactId", NO_CONTACT)
                                    }}
                                    options={[
                                      {
                                        value: "__funnel__",
                                        label: hasSubaccounts
                                          ? "Parent account (same as funnel)"
                                          : "End-user account (same as funnel)",
                                      },
                                      ...billToAccounts.map((account) => ({
                                        value: account.id,
                                        label: account.name,
                                      })),
                                    ]}
                                    disabled={billingLoading}
                                    placeholder="Select billing account…"
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name="taxSettingId"
                            render={({ field }) => (
                              <FormItem>
                                <div className="flex items-center gap-1.5">
                                  <FormLabel>Tax setting</FormLabel>
                                  <InfoHint label="How is tax applied to this quotation?">
                                    {labelTaxInclusive
                                      ? "Tax-inclusive: line prices already include tax."
                                      : "Tax-exclusive: tax is added on top of the subtotal."}
                                  </InfoHint>
                                </div>
                                <Select
                                  value={field.value}
                                  onValueChange={field.onChange}
                                  items={taxSelectItems}
                                >
                                  <FormControl>
                                    <SelectTrigger width="full">
                                      <SelectValue placeholder="No tax">
                                        {taxSelectItems.find((i) => i.value === field.value)?.label ?? "No tax"}
                                      </SelectValue>
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent>
                                    {taxSelectItems.map((item) => (
                                      <SelectItem key={item.value} value={item.value}>
                                        {item.label}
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
                                    items={projectNatureSelectItems}
                                  >
                                    <FormControl>
                                      <SelectTrigger width="full">
                                        <SelectValue placeholder="None">
                                          {projectNatureSelectItems.find((i) => i.value === field.value)?.label ?? "None"}
                                        </SelectValue>
                                      </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                      {projectNatureSelectItems.map((item) => (
                                        <SelectItem key={item.value} value={item.value}>
                                          {item.label}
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
                                  <Input type="date" {...field} />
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
                                  <Input type="date" {...field} />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name="attentionContactId"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Attention</FormLabel>
                                <Select
                                  value={field.value}
                                  onValueChange={(value) => field.onChange(value ?? NO_CONTACT)}
                                  items={attentionSelectItems}
                                >
                                  <FormControl>
                                    <SelectTrigger width="full">
                                      <SelectValue placeholder="Select contact…">
                                        {attentionSelectItems.find((i) => i.value === field.value)?.label ?? "No contact"}
                                      </SelectValue>
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent>
                                    {attentionSelectItems.map((item) => (
                                      <SelectItem key={item.value} value={item.value}>
                                        {item.label}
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
                                    placeholder="Optional notes for the customer…"
                                    {...field}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>
                      )}
                    </CardContent>
                  </Card>
                  </fieldset>
                </div>
              </div>

              <div ref={lineItemsRef} className="min-w-0">
                <fieldset disabled={busy} className="contents">
                  <QuotationBomSelector
                    funnelId={quotation.funnelId}
                    currency={quotation.currency}
                    taxInclusive={labelTaxInclusive}
                    bomItems={bomItems}
                    selectedIds={watchedSelectedBomIds}
                    editable={canEditDraft}
                    frozen={!isDraft || bomOutdated}
                    bomOutdated={bomOutdated}
                    canCreateQuote={perms.canCreateRevision}
                    loading={billingLoading && bomItems.length === 0}
                    error={form.formState.errors.selectedBomIds?.message}
                    descriptionOverrides={watchedBomDescriptions}
                    onDescriptionChange={(bomId, description) =>
                      form.setValue(`bomDescriptions.${bomId}`, description, {
                        shouldDirty: true,
                      })
                    }
                    onToggle={toggleBomItem}
                    onToggleAll={toggleAllBomItems}
                    fallbackLines={preview?.lines ?? lines}
                  />
                </fieldset>
              </div>
            </form>
          </Form>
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
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="preview">
          <div className="grid gap-3">
            {detail.projectCode ||
            (detail.crossDealProjectCode && detail.crossDealProjectCode !== detail.projectCode) ? (
              <div className="grid gap-1 text-sm">
                {detail.projectCode ? (
                  <p>
                    <span className="text-muted-foreground">Project code: </span>
                    <ProjectCodeLink code={detail.projectCode} />
                  </p>
                ) : null}
                {detail.crossDealProjectCode && detail.crossDealProjectCode !== detail.projectCode ? (
                  <p>
                    <span className="text-muted-foreground">Cross-deal reference: </span>
                    <ProjectCodeLink code={detail.crossDealProjectCode} />
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="overflow-x-auto rounded-lg bg-muted/40 p-4 sm:p-6">
              {livePreview ? (
                <QuotationDocumentView doc={livePreview} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  The document can’t be shown right now. Reload the page to try again.
                </p>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {showSubmit ? (
        <AlertDialog
          open={confirmAction === "submit"}
          onOpenChange={(next) => !busy && setConfirmAction(next ? "submit" : null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {perms.canDirectApprove
                  ? "Approve this quotation?"
                  : "Submit this quotation for approval?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {perms.canDirectApprove
                  ? "Approval allows this quotation to satisfy Stage 4a and be marked as Won."
                  : "Submission locks editing until an approver returns it to Draft or approves it."}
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
                    (data) =>
                      data.status === "approved"
                        ? "Quotation approved"
                        : "Quotation submitted for approval"
                  )
                }}
              >
                {busy
                  ? perms.canDirectApprove
                    ? "Approving…"
                    : "Submitting…"
                  : perms.canDirectApprove
                    ? "Approve"
                    : "Submit"}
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
                    void submitAction(() => approveQuotation(quotation.id), "Quotation approved")
                  }}
                >
                  {busy ? "Approving…" : "Approve"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <AlertDialog
            open={confirmAction === "reject_approval"}
            onOpenChange={(next) => {
              if (busy) return
              setConfirmAction(next ? "reject_approval" : null)
              if (!next) setApprovalReason("")
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Return quotation to Draft?</AlertDialogTitle>
                <AlertDialogDescription>
                  A reason is required. The quotation owner can edit and resubmit after this decision.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <div className="grid gap-2">
                <Label htmlFor={`reject-approval-reason-${quotation.id}`} required>
                  Reason
                </Label>
                <Textarea
                  id={`reject-approval-reason-${quotation.id}`}
                  value={approvalReason}
                  onChange={(event) => setApprovalReason(event.target.value)}
                  placeholder="Reason for returning to Draft"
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
                  {busy ? "Returning…" : "Return to Draft"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      ) : null}

      {showCustomerReject ? (
        <AlertDialog
          open={confirmAction === "customer_reject"}
          onOpenChange={(next) => !busy && setConfirmAction(next ? "customer_reject" : null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Mark as declined by customer?</AlertDialogTitle>
              <AlertDialogDescription>
                {quotation.quoteNumber} will be marked as rejected by the customer.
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
                    "Quotation marked as customer declined"
                  )
                }}
              >
                {busy ? "Saving…" : "Customer declined"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}

      {showReset || showRecall ? (
        <AlertDialog
          open={confirmAction === "reset_or_recall"}
          onOpenChange={(next) => !busy && setConfirmAction(next ? "reset_or_recall" : null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {showRecall ? "Recall quotation to Draft?" : "Return approved quotation to Draft?"}
              </AlertDialogTitle>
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
                    () =>
                      showRecall
                        ? recallQuotation(quotation.id)
                        : returnApprovedQuotationToDraft(quotation.id),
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

      {showRevision ? (
        <AlertDialog
          open={confirmAction === "revision"}
          onOpenChange={(next) => !busy && setConfirmAction(next ? "revision" : null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Create a revision of {quotation.quoteNumber}?</AlertDialogTitle>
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

      {showDuplicate ? (
        <QuotationDuplicateDialog
          hideTrigger
          open={duplicateOpen}
          onOpenChange={setDuplicateOpen}
          disabled={busy}
          funnelId={quotation.funnelId}
          currency={quotation.currency}
          billToAccountId={quotation.billToAccountId}
          attentionContactId={quotation.attentionContactId}
          onCreate={onDuplicate}
        />
      ) : null}

      {showUndoWon ? (
        <UndoWonDialog
          hideTrigger
          open={undoWonOpen}
          onOpenChange={setUndoWonOpen}
          quotationId={quotation.id}
          quoteNumber={quotation.quoteNumber}
        />
      ) : null}

      {showRequestUndoWon ? (
        <AlertDialog open={requestUndoWonOpen} onOpenChange={(next) => { if (!busy) setRequestUndoWonOpen(next) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Request Undo Won on {quotation.quoteNumber}?</AlertDialogTitle>
              <AlertDialogDescription>
                An authorised reviewer will decide this request in Approvals before anything changes.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="grid gap-2">
              <Label htmlFor={`request-undo-won-${quotation.id}`} required>Reason</Label>
              <Textarea
                id={`request-undo-won-${quotation.id}`}
                value={requestUndoWonReason}
                onChange={(e) => setRequestUndoWonReason(e.target.value)}
                rows={3}
                maxLength={2000}
                disabled={busy}
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy || requestUndoWonReason.trim().length < 3}
                onClick={async (e) => {
                  e.preventDefault()
                  setBusy(true)
                  try {
                    const res = await requestReversalAction({
                      kind: "undo_won",
                      entityId: quotation.id,
                      reason: requestUndoWonReason.trim(),
                    })
                    if (!res.ok) return showActionError(res)
                    toast.success(res.data.completedDirectly ? "Won undone" : "Undo Won request sent for approval")
                    setRequestUndoWonOpen(false)
                    setRequestUndoWonReason("")
                    router.refresh()
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {busy ? "Submitting…" : "Submit request"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}

      {showSwapWon ? (
        <SwapWonDialog
          open={swapWonOpen}
          onOpenChange={setSwapWonOpen}
          oldQuotationId={quotation.id}
          oldQuoteNumber={quotation.quoteNumber}
          candidates={swapCandidates}
        />
      ) : null}

      {showDeleteDraft ? (
        <AlertDialog
          open={confirmAction === "delete_draft"}
          onOpenChange={(open) => { if (!open && !busy) setConfirmAction(null) }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete draft {quotation.quoteNumber}?</AlertDialogTitle>
              <AlertDialogDescription>
                This unlinked draft is removed immediately and any pending milestones linked to it are kept on the Funnel billing plan.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                onClick={async (event) => {
                  event.preventDefault()
                  setBusy(true)
                  try {
                    const res = await deleteQuotation(quotation.id)
                    if (!res.ok) return showActionError(res)
                    setConfirmAction(null)
                    toast.success(`Draft ${quotation.quoteNumber} deleted`)
                    router.push(`/funnel/${quotation.funnelId}?tab=quotations`)
                    router.refresh()
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {busy ? "Deleting…" : "Delete draft"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  )
}

function QuotationStepper({
  steps,
  status,
  bomOutdated,
  newerQuoteNumber,
}: {
  steps: QuotationStep[]
  status: QuotationStatus
  bomOutdated: boolean
  newerQuoteNumber: string | null
}) {
  const pathSteps: PathStep[] = steps.map((step) => ({
    id: step.id,
    label: step.label,
    state: step.state === "rejected" ? "current" : step.state,
    tone: step.state === "rejected" ? "danger" : step.id === "won" ? "won" : "default",
  }))
  const note: PathNote =
    status === "rejected"
      ? { label: "Rejected by customer", tone: "lost" }
      : status === "void"
        ? { label: "Voided", tone: "lost" }
        : bomOutdated
          ? {
              label: newerQuoteNumber
                ? `Superseded by ${newerQuoteNumber}`
                : "Superseded by BOM update",
              tone: "parked",
            }
          : null
  return (
    <div data-quotation-stepper aria-label="Quotation lifecycle">
      <StagePathView steps={pathSteps} note={note} />
    </div>
  )
}

function FactItem({
  label,
  value,
  className,
}: {
  label: string
  value: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("grid min-w-0 gap-0.5", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0 text-foreground [overflow-wrap:anywhere]">{value}</div>
    </div>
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
