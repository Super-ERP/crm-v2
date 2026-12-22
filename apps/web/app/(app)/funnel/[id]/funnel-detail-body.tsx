"use client"

import { FunnelProjectCodeEditor } from "@/components/funnel-project-code-editor"
import { ProjectCodeLink } from "@/components/project-code-link"
import * as React from "react"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { funnelRecordTabs } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useRecordEditor } from "@/hooks/use-record-editor"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CheckCircle2, ChevronDown, CircleAlert, CopyPlus, PencilIcon, Plus } from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Switch } from "@/components/ui/switch"
import { StatusBadge } from "@/components/status-badge"
import { canCreateQuotationRevision } from "@/lib/quotation-revision-policy"
import { Separator } from "@/components/ui/separator"
import { TabsContent, TabsList } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  rightHeader,
  moneyCell,
} from "@/components/data-table"
import {
  DetailAside,
  DetailCardHeader,
  TabsCard,
  CountTab,
  FieldRow,
} from "@/components/detail-page"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { DocumentsSection } from "@/components/documents-section"
import { DraftCombobox, DraftField } from "@/components/draft-fields"
import { formatDate, formatMoney } from "@/lib/format"
import { partyShare, deriveOriginRecognizedAmount } from "@/lib/interco-share"
import type { Option, ProductOption } from "@/lib/lookups"
import {
  formatCustomFieldValue,
  groupCustomFields,
  OPPORTUNITY_STAGE_FIELD_KEYS,
  requiredKeysForStages,
  requirementsFromKeys,
  stagesRequiredBefore,
  type StageGate,
  type CustomFunnelField,
} from "@/lib/stage-gate"

const PROCUREMENT_FIELD_KEYS = new Set([
  "procurementStage",
  "negotiationDone",
  "negotiationDate",
  "expectedInvoice",
])

const AWARD_FIELD_KEYS = new Set([
  "awardDate",
  "purchaseOrderNumber",
  "contract",
  "projectYear",
])
import { StagePath } from "../stage-path"
import { CostsPanel } from "./costs-panel"
import { ContractPanel } from "./contract-panel"
import { IntercompanyDialog } from "../intercompany-dialog"
import { EmptyState } from "@/components/empty-state"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { OpportunityAnalysis } from "@/components/opportunity-analysis"
import { FunnelProductsPanel } from "@/components/funnel-products-panel"
import { realisationKindLabel } from "@/lib/quotation-won"
import { updateOpportunity, saveFunnelProductsAction } from "../actions"
import {
  type OpportunityContainerUpdateInput,
} from "@/app/(app)/opportunities/actions"
import { searchCatalogProductsAction } from "@/app/(app)/_shared/lookup-actions"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import { createQuotationRevision } from "@/app/(app)/quotations/actions"
import { showActionError } from "@/lib/show-action-error"
import type {
  OpportunityDetail,
  OpportunityProjectRow,
  OpportunityProductRow,
  OpportunityInput,
} from "../actions"
import type { DealCostRow } from "../cost-actions"
import type { ContractYearRow } from "../contract-actions"
import type { PaymentMilestoneRow } from "@/app/(app)/payment-milestones/actions"

/**
 * The Cost & margin tracker (external supplier / partner PO lines) is part of
 * the intercompany-billing economics, so it surfaces only when the finance
 * plugin is enabled (see `showCostMargin` in the component). Its margin is
 * computed against the deal's RECOGNIZED cut for intercompany deals — not the
 * whole quoted value — so external supplier costs reduce the true margin
 * instead of being folded into "our" recognized cut.
 */

/**
 * The multi-year Contract tracker is also hidden for now (same reasoning — not
 * mature yet). Panel/actions/schema are kept; flip to re-enable.
 */
const SHOW_CONTRACT = false

const INVOICE_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
].map((m) => ({ value: m, label: m }))

const PROCUREMENT_STAGE_OPTIONS = [
  "RFI",
  "RFQ",
  "RFP",
  "Direct Award",
  "E-Bidding",
] as const

function invoiceYearOptions(currentValue: number | null): string[] {
  const baseYear = new Date().getFullYear()
  const years = new Set<number>()
  for (let y = baseYear - 2; y <= baseYear + 5; y++) years.add(y)
  if (currentValue != null && Number.isInteger(currentValue)) years.add(currentValue)
  return [...years].sort((a, b) => a - b).map(String)
}

function procurementStageOptions(currentValue: string | null): string[] {
  const options: string[] = [...PROCUREMENT_STAGE_OPTIONS]
  if (currentValue && !options.includes(currentValue)) options.unshift(currentValue)
  return options
}

// Status pills render via the app-wide <StatusBadge> tone map; the stage-change
// source labels come from the shared status-meta module.

type StageLite = OpportunityDetail["funnelStagesList"][number]

export type FunnelDetailData = {
  links?: LinkAccess
  projectCode?: string | null
  crmProjectCode?: string | null
  crossDealProjectCode?: string | null
  funnelId: string
  currentStageId: string
  stages: StageLite[]
  interactive: boolean
  /** The Funnel's own name (Salesforce "Funnel Name") — distinct from `funnelName` below (the pipeline template). */
  name: string
  accountId: string
  accountName: string | null
  /** Every account, retained for type compatibility. */
  accountOptions?: Option[]
  container: OpportunityDetail["container"]
  ownerName: string | null
  personId: string | null
  personName: string | null
  /** Every person (with account), for the inline Contact picker — filtered client-side to `accountId`. */
  persons: {
    id: string
    name: string
    accountId: string
    designation: string | null
    department: string | null
  }[]
  /** BOM total (excl. tax). */
  quotedAmount: string | null
  /** Estimated Funnel Amount (manual) — drives the forecast. */
  estimatedAmount: string | null
  recognizedPercent: string | null
  currency: string
  /** Tenant currency picklist, for the inline Currency picker. */
  currencies: string[]
  quoteNumber: string | null
  status: string
  projectNatureName: string | null
  /** Selected project-nature codes (raw, for the inline toggle editor). */
  projectNatureCodes: string[]
  /** The tenant's full project-nature picklist. */
  projectNatureCatalog: { code: string; name: string }[]
  funnelName: string | null
  description: string | null
  projectYear: number | null
  awardDate: string | null
  purchaseOrderNumber: string | null
  contract: string | null
  isIntercompany: boolean
  /** Handling partners on this deal, with live-resolved names. */
  parties: OpportunityDetail["parties"]
  /** Each party's accept/decline on their slice (origin view). */
  partnerResponses: OpportunityDetail["partnerResponses"]
  /** Other entities the user belongs to — the only valid intercompany partners. */
  entityOptions: Option[]
  expectedCloseDate: string | null
  /** Commit (4A) gate fields — required to advance into 4A. */
  procurementStage: string | null
  negotiationDone: boolean
  negotiationDate: string | null
  expectedInvoiceMonth: string | null
  expectedInvoiceYear: number | null
  createdAt: Date
  stageName: string
  stageKind: string
  stageProbability: string
  quotations: OpportunityDetail["quotations"]
  projects: OpportunityProjectRow[]
  products: OpportunityProductRow[]
  catalogProducts?: ProductOption[]
  catalogTotal?: number
  productCategories?: ProductCategory[]
  productAccountFamily?: { id: string; name: string; label?: string }[]
  costs: DealCostRow[]
  /** Quoted revenue (base currency) margin is computed against. */
  costRevenue: number
  canManageCosts: boolean
  /** Gates the per-tab "New quotation" / "New project" related-list actions. */
  canCreateQuote: boolean
  canUpdateQuote?: boolean
  canCreateProject: boolean
  /** Whether the caller can edit this Funnel (OPPORTUNITY_UPDATE) — gates every inline editor. */
  canEdit: boolean
  /** Whether the caller can edit/toggle BOM (OPPORTUNITY_UPDATE or QUOTATION_MANAGE_ANY). */
  canManageDealScope?: boolean
  /** Sales Admin may set the Project Code without broader Funnel edit rights. */
  canEnterProjectCode?: boolean
  /** Whether the finance plugin (intercompany billing) is enabled. */
  financeEnabled: boolean
  /** Whether the projects plugin is enabled (gates the Projects related-list tab). */
  projectsEnabled: boolean
  contractYears: ContractYearRow[]
  projectNatureNames: string[]
  /** Resolved per-stage entry gate (preset + custom field completeness). */
  gate: StageGate
  /** Tenant custom field definitions + this funnel's stored values. */
  customFieldDefs: CustomFunnelField[]
  customValues: Record<string, string>
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  /** Payment milestones attached to this funnel (core, funnel-scoped). */
  milestones: PaymentMilestoneRow[]
  billingSchedule?: React.ReactNode
  canViewMilestones?: boolean
}

/** Two-column detail: a rich details panel on the left, the clickable stage path
 *  plus a tabbed panel of related lists on the right (each top-5 + search). */
export function FunnelDetailBody(props: FunnelDetailData) {
  const router = useRouter()
  const editor = useRecordEditor({
    initial: { funnel: props, patch: {} as Partial<OpportunityInput>, containerPatch: {} as Partial<OpportunityContainerUpdateInput> },
    onSave: async (draft) => {
      if (Object.keys(draft.patch).length || Object.keys(draft.containerPatch).length) {
        return updateOpportunity(props.funnelId, { ...draft.patch, opportunityFields: draft.containerPatch })
      }
      return { ok: true }
    },
  })
  const {
    funnelId,
    currentStageId,
    stages,
    name,
    accountId,
    accountName,
    container,
    ownerName,
    personId,
    personName,
    persons,
    quotedAmount,
    estimatedAmount,
    recognizedPercent,
    currency,
    currencies,
    quoteNumber,
    status,
    projectNatureName,
    projectNatureCodes,
    projectNatureCatalog,
    description,
    projectYear,
    awardDate,
    purchaseOrderNumber,
    contract,
    isIntercompany,
    parties,
    partnerResponses,
    entityOptions,
    expectedCloseDate,
    procurementStage,
    negotiationDone,
    negotiationDate,
    expectedInvoiceMonth,
    expectedInvoiceYear,
    createdAt,
    stageName: _stageName,
    stageKind,
    stageProbability,
    quotations,
    projects,
    products,
    costs,
    costRevenue,
    canManageCosts,
    canCreateQuote,
    canCreateProject,
    financeEnabled,
    projectsEnabled,
    contractYears,
    projectNatureNames,
    gate,
    customFieldDefs,
    customValues,
    activity,
    documents,
    milestones,
  } = editor.record.funnel
  const canEdit = props.canEdit && editor.editing && !editor.saving
  const [quickSaving, setQuickSaving] = React.useState(false)
  const canDirectEdit = props.canEdit && !editor.saving && !quickSaving

  function saveField(patch: Partial<OpportunityInput>) {
    const aliases: Record<string, string> = { primaryPersonId: "personId", projectNatures: "projectNatureCodes", customFields: "customValues" }
    const funnel = { ...editor.record.funnel }
    for (const [key, value] of Object.entries(patch)) {
      if (["vision", "pain", "value", "control"].includes(key)) {
        if (funnel.container) funnel.container = { ...funnel.container, [key]: value }
      } else Object.assign(funnel, { [aliases[key] ?? key]: value })
    }
    if (patch.projectNatures) {
      funnel.projectNatureNames = props.projectNatureCatalog.filter(nature => patch.projectNatures?.includes(nature.code)).map(nature => nature.name)
      funnel.projectNatureName = funnel.projectNatureNames.join(", ") || null
    }
    if ("primaryPersonId" in patch) funnel.personName = props.persons.find(person => person.id === patch.primaryPersonId)?.name ?? null
    editor.stage({ funnel, patch: { ...editor.record.patch, ...patch } })
  }
  function saveContainerField(patch: Partial<OpportunityContainerUpdateInput>) {
    editor.stage({
      funnel: { ...editor.record.funnel, container: container ? { ...container, ...patch } : null },
      containerPatch: { ...editor.record.containerPatch, ...patch },
    })
  }
  async function saveFieldDirect(patch: Partial<OpportunityInput>) {
    if (editor.editing) {
      saveField(patch)
      return
    }
    setQuickSaving(true)
    const res = await updateOpportunity(funnelId, patch)
    setQuickSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Saved")
    router.refresh()
  }
  async function saveContainerFieldDirect(patch: Partial<OpportunityContainerUpdateInput>) {
    if (editor.editing) {
      saveContainerField(patch)
      return
    }
    setQuickSaving(true)
    const res = await updateOpportunity(funnelId, { opportunityFields: patch })
    setQuickSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Saved")
    router.refresh()
  }

  const contactOptions = React.useMemo(() => {
    const familyIds = new Set(props.productAccountFamily?.map((a) => a.id) ?? [accountId])
    familyIds.add(accountId)
    const familyNames = new Map(props.productAccountFamily?.map((a) => [a.id, a.name]) ?? [])
    return persons
      .filter((p) => familyIds.has(p.accountId))
      .map((p) => {
        const subName = p.accountId !== accountId ? familyNames.get(p.accountId) : null
        return { value: p.id, label: subName ? `${p.name} (${subName})` : p.name }
      })
  }, [persons, accountId, props.productAccountFamily])
  const currencyLocked = quotations.some(
    (q) => !q.deletedAt && (q.status === "approved" || q.status === "won")
  )
  const currencyOptions = React.useMemo(
    () => currencies.map((c) => ({ value: c, label: c })),
    [currencies]
  )

  // Single-select (radio-style): picking a pill replaces the selection;
  // clicking the selected pill clears it.
  function toggleNature(code: string) {
    saveField({ projectNatures: projectNatureCodes.includes(code) ? [] : [code] })
  }

  const availableTabs = funnelRecordTabs({
    milestoneVisible: props.canViewMilestones ?? true,
    projectsEnabled,
    financeEnabled,
    contractEnabled: SHOW_CONTRACT,
    qualificationEnabled: Boolean(container),
  })
  const [tab, setTab] = useRecordTab<string>("products", availableTabs)
  const procurementFilledCount = [
    Boolean(procurementStage),
    negotiationDone,
    Boolean(negotiationDate),
    Boolean(expectedInvoiceMonth || expectedInvoiceYear || milestones.length),
  ].filter(Boolean).length
  const [procurementOpen, setProcurementOpen] = React.useState(
    () => stageKind === "WON" || Number(stageProbability) >= 75
  )
  const showProcurement = procurementOpen || editor.editing
  const awardFilledCount = [
    Boolean(awardDate),
    Boolean(purchaseOrderNumber),
    Boolean(contract),
    projectYear != null,
  ].filter(Boolean).length
  const [awardOpen, setAwardOpen] = React.useState(
    () => stageKind === "WON" || Number(stageProbability) >= 75 || awardFilledCount > 0
  )
  const showAward = awardOpen || editor.editing
  const revalidate = `/funnel/${funnelId}`

  // Recognized Amount = deal value × Recognized % (the tenant's cut). BOM
  // total is the deal's real value; before any BOM items, the rep's estimate
  // is all we have.
  const recognizedBasis = quotedAmount ?? estimatedAmount
  const recognizedBasisLabel = quotedAmount ? "BOM" : "estimated"
  // Exact recognized money: when handling partners are authored, derive it from
  // their shares (basis − Σ shares) so a fixed-amount leg is exact to the cent
  // instead of round-tripping through the 2-decimal recognizedPercent. Fall
  // back to the stored percent only for legacy deals with no party rows.
  const recognizedAmount = (
    parties.length > 0
      ? deriveOriginRecognizedAmount(
          Number(recognizedBasis ?? 0),
          parties.map((p) => ({
            shareType: p.shareType,
            shareValue: Number(p.shareValue),
          }))
        )
      : (Number(recognizedBasis ?? 0) * Number(recognizedPercent ?? 0)) / 100
  ).toFixed(2)

  // Cost & margin tracker: part of the finance/intercompany economics. Margin
  // is measured against the RECOGNIZED cut for intercompany deals (so external
  // supplier costs reduce what we actually keep) and the whole quoted value
  // otherwise.
  const marginRevenue =
    isIntercompany && parties.length > 0 ? Number(recognizedAmount) : costRevenue
  const marginRevenueLabel =
    isIntercompany && parties.length > 0 ? "Our allocated deal share" : "Deal basis (excl. tax)"

  const quoteColumns = React.useMemo<ColumnDef<(typeof quotations)[number]>[]>(
    () => [
      {
        accessorKey: "quoteNumber",
        header: ({ column }) => <SortableHeader column={column} title="Number" />,
        cell: ({ row }) => {
          const isRevised = row.original.bomSupersededAt != null
          return (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/quotations/${row.original.id}`}
                className="font-medium link"
              >
                {row.original.quoteNumber}
              </Link>
              {isRevised ? (
                row.original.bomSupersededById ? (
                  <Link
                    href={`/quotations/${row.original.bomSupersededById}`}
                    className="inline-flex items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                  >
                    Revised
                  </Link>
                ) : (
                  <Badge variant="outline" className="text-[11px] text-muted-foreground">
                    Revised
                  </Badge>
                )
              ) : null}
              {canCreateQuote &&
              !isRevised &&
              canCreateQuotationRevision(row.original.status, row.original.deletedAt) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  title="Create revision"
                  aria-label={`Create revision of ${row.original.quoteNumber}`}
                  onClick={async () => {
                    const result = await createQuotationRevision(row.original.id)
                    if (!result.ok) {
                      showActionError(result)
                      return
                    }
                    if (result.data.attentionNeedsSelection) toast.warning("Draft created. Select Attention for the Bill To account.")
                    else toast.success("Revision created")
                    router.push(`/quotations/${result.data.id}`)
                  }}
                >
                  <CopyPlus className="size-4" />
                </Button>
              ) : null}
            </div>
          )
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={row.original.status} />
            {row.original.status === "won" ? (
              <Badge variant="secondary" className="text-xs">
                {realisationKindLabel(row.original.realisationKind)}
              </Badge>
            ) : null}
          </div>
        ),
      },
      {
        id: "subtotal",
        accessorFn: (r) => r.netValue,
        header: rightHeader("Net total (excl. tax)"),
        cell: moneyCell<(typeof quotations)[number]>(
          (r) => r.netValue,
          (r) => r.currency
        ),
      },
      {
        accessorKey: "total",
        header: rightHeader("Total (incl. tax)"),
        cell: moneyCell<(typeof quotations)[number]>(
          (r) => r.total,
          (r) => r.currency
        ),
      },
    ],
    [canCreateQuote, router]
  )

  const projectColumns = React.useMemo<ColumnDef<OpportunityProjectRow>[]>(
    () => [
      {
        accessorKey: "projectCode",
        header: "Code",
        cell: ({ row }) => (
          <Link
            href={`/projects/${row.original.id}`}
            className="font-mono text-xs link"
          >
            {row.original.projectCode}
          </Link>
        ),
      },
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Name" />,
        cell: ({ row }) => row.original.name,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
    ],
    []
  )

  const [inspectedStage, setInspectedStage] = React.useState<{
    sourceStageId: string
    stageId: string | null
  }>({
    sourceStageId: currentStageId,
    stageId: null,
  })
  const [quickFillOpen, setQuickFillOpen] = React.useState(false)
  const tabsRef = React.useRef<HTMLDivElement>(null)

  const currentStageObj = stages.find((s) => s.id === currentStageId)
  const nextStage = React.useMemo(() => {
    if (stageKind !== "OPEN" || !currentStageObj) return null
    const sorted = [...stages].sort((a, b) => a.sortOrder - b.sortOrder)
    return (
      sorted.find(
        (s) =>
          s.sortOrder > currentStageObj.sortOrder &&
          (s.kind === "OPEN" || s.kind === "WON")
      ) ?? null
    )
  }, [stages, currentStageObj, stageKind])

  const inspectedStageId =
    inspectedStage.sourceStageId === currentStageId ? inspectedStage.stageId : null
  const isInspectingOther = inspectedStageId !== null
  const activeReadinessStage = isInspectingOther
    ? stages.find((s) => s.id === inspectedStageId) ?? null
    : nextStage
  const isInspectingPassed = Boolean(
    isInspectingOther &&
      currentStageObj &&
      activeReadinessStage &&
      activeReadinessStage.sortOrder < currentStageObj.sortOrder
  )
  const combinedRequiredKeys = activeReadinessStage
    ? isInspectingOther
      ? [...new Set(activeReadinessStage.requiredFields ?? [])]
      : requiredKeysForStages(
          stagesRequiredBefore(stages, currentStageId, activeReadinessStage.id),
          { skipPpvvcForWonTransition: activeReadinessStage.kind === "WON" }
        )
    : []
  const stageRequirements = requirementsFromKeys(combinedRequiredKeys, gate)
  const hasAnyQuotation = quotations.some((q) => !q.deletedAt)
  const hasWonQuotation = quotations.some((q) => !q.deletedAt && q.status === "won")
  const approvedQuoteNumbers = quotations
    .filter((q) => !q.deletedAt && q.status === "approved" && q.bomSupersededAt === null)
    .map((q) => q.quoteNumber)
  const actionableQuote =
    quotations.find((q) => !q.deletedAt && (q.status === "pending_approval" || q.status === "draft")) ??
    null
  const quoteChipLabel =
    actionableQuote?.status === "pending_approval"
      ? `Approve ${actionableQuote.quoteNumber}`
      : actionableQuote?.status === "draft"
        ? `Submit ${actionableQuote.quoteNumber}`
        : products.length === 0
          ? "Add BOM first"
          : "Create quotation"
  const quoteChipTitle = actionableQuote
    ? `Open ${actionableQuote.quoteNumber}`
    : products.length > 0 && canCreateQuote
      ? "Create a quotation from this Funnel's BOM"
      : "Jump to BOM tab"

  const missingRequirements = stageRequirements.filter((req) => !req.ok)
  const missingFieldRequirements = missingRequirements.filter(
    (req) => req.key !== "quote"
  )
  const hasMissingProcurement = missingFieldRequirements.some((req) =>
    PROCUREMENT_FIELD_KEYS.has(req.key)
  )
  const hasMissingAward = missingFieldRequirements.some((req) =>
    AWARD_FIELD_KEYS.has(req.key)
  )
  const hasMissingQualification = missingFieldRequirements.some((req) =>
    OPPORTUNITY_STAGE_FIELD_KEYS.has(req.key)
  )
  const metCount = stageRequirements.length - missingRequirements.length
  const customFieldByKey = new Map(customFieldDefs.map((field) => [field.key, field]))
  const powerSponsor = persons.find(
    (person) => person.id === container?.powerSponsorContactId
  )
  const ownerContact = persons.find(
    (person) => person.id === container?.ownerContactId
  )

  function jumpToRequirement(key: string) {
    if (key === "quote") {
      if (actionableQuote) {
        router.push(`/quotations/${actionableQuote.id}`)
      } else if (products.length > 0 && canCreateQuote) {
        router.push(`/quotations/new?funnelId=${funnelId}`)
      } else {
        setTab("products")
        tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      }
      return
    }
    if (key === "expectedInvoice" && milestones.length > 0) {
      setTab("milestones")
      tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      return
    }
    if (OPPORTUNITY_STAGE_FIELD_KEYS.has(key)) {
      setTab("qualification")
      tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      return
    }
    if (PROCUREMENT_FIELD_KEYS.has(key)) {
      setProcurementOpen(true)
      requestAnimationFrame(() =>
        document.getElementById("procurement")?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      )
      return
    }
    if (AWARD_FIELD_KEYS.has(key)) {
      setAwardOpen(true)
      requestAnimationFrame(() =>
        document.getElementById("award-closing")?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      )
      return
    }
    setQuickFillOpen(true)
  }

  function stageField(key: string, label: string, direct = false): React.ReactNode {
    const fieldCanEdit = direct ? canDirectEdit : canEdit
    const fieldSave = direct ? saveFieldDirect : saveField
    const fieldContainerSave = direct ? saveContainerFieldDirect : saveContainerField
    const fieldCommitMode = direct && !editor.editing ? "blur" : "change"
    const displayLabel =
      key === "estimate"
        ? "Estimated Funnel Amount"
        : key === "closeDate" || key === "oppEstimatedCloseDate"
          ? "Estimated Funnel Close Date"
          : key === "oppEstimatedBudget"
            ? "Project Budget"
            : label
    const value = (content: React.ReactNode) => (
      <FieldRow label={displayLabel} inline>
        {content}
      </FieldRow>
    )

    switch (key) {
      case "estimate":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={estimatedAmount ?? ""}
              type="number"
              label="estimated funnel amount"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ estimatedAmount: next || null }) }}
            />
          ) : estimatedAmount ? (
            formatMoney(estimatedAmount, currency)
          ) : (
            "—"
          )
        )
      case "closeDate":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={expectedCloseDate ?? ""}
              type="date"
              label="expected close date"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ expectedCloseDate: next || null }) }}
            />
          ) : (
            formatDate(expectedCloseDate)
          )
        )
      case "contact":
        return value(
          fieldCanEdit ? (
            <DraftCombobox
              value={personId ?? ""}
              label="primary contact"
              options={contactOptions}
              onChange={(next) => { void fieldSave({ primaryPersonId: next || null }) }}
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
            />
          ) : (
            personName ?? "—"
          )
        )
      case "nature":
        return value(projectNatureNames.length ? projectNatureNames.join(", ") : "—")
      case "quote":
        return value(quoteNumber ?? "—")
      case "vision":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.vision ?? ""}
              label="vision"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ vision: next || null }) }}
            />
          ) : (
            container?.vision || "—"
          )
        )
      case "objective":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.pain ?? ""}
              label="objective"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ pain: next || null }) }}
            />
          ) : (
            container?.pain || "—"
          )
        )
      case "value":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.value ?? ""}
              label="value"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ value: next || null }) }}
            />
          ) : (
            container?.value || "—"
          )
        )
      case "control":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.control ?? ""}
              label="control"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ control: next || null }) }}
            />
          ) : (
            container?.control || "—"
          )
        )
      case "powerSponsorContact":
        return value(
          fieldCanEdit ? (
            <DraftCombobox
              value={container?.powerSponsorContactId ?? ""}
              label="power sponsor contact"
              options={contactOptions}
              onChange={(next) => {
                void fieldContainerSave({ powerSponsorContactId: next || null })
              }}
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
            />
          ) : (
            powerSponsor
              ? <RecordReference href={`/persons/${powerSponsor.id}`} label={powerSponsor.name} available={canOpenRecord(props.links, "person", powerSponsor.id)} />
              : "—"
          )
        )
      case "powerSponsorBudgetLimit":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.powerSponsorBudgetLimit ?? ""}
              type="number"
              label="power sponsor budget limit"
              commitMode={fieldCommitMode}
              onChange={(next) => {
                void fieldContainerSave({ powerSponsorBudgetLimit: next || null })
              }}
            />
          ) : (
            (container?.powerSponsorBudgetLimit == null ? "Not set" : formatMoney(container.powerSponsorBudgetLimit, currency))
          )
        )
      case "ownerContact":
        return value(
          fieldCanEdit ? (
            <DraftCombobox
              value={container?.ownerContactId ?? ""}
              label="opportunity owner contact"
              options={contactOptions}
              onChange={(next) => {
                void fieldContainerSave({ ownerContactId: next || null })
              }}
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
            />
          ) : (
            ownerContact?.name ?? "—"
          )
        )
      case "ownerBudgetLimit":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.ownerBudgetLimit ?? ""}
              type="number"
              label="opportunity owner budget limit"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldContainerSave({ ownerBudgetLimit: next || null }) }}
            />
          ) : (
            (container?.ownerBudgetLimit == null ? "Not set" : formatMoney(container.ownerBudgetLimit, currency))
          )
        )
      case "oppEstimatedBudget":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.estimatedBudget ?? ""}
              type="number"
              label="project budget"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldContainerSave({ estimatedBudget: next || null }) }}
            />
          ) : (
            (container?.estimatedBudget == null ? "Not set" : formatMoney(container.estimatedBudget, currency))
          )
        )
      case "oppEstimatedCloseDate":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={container?.estimatedCloseDate ?? ""}
              type="date"
              label="estimated funnel close date"
              commitMode={fieldCommitMode}
              onChange={(next) => {
                void fieldContainerSave({ estimatedCloseDate: next || null })
              }}
            />
          ) : (
            formatDate(container?.estimatedCloseDate)
          )
        )
      case "procurementStage": {
        const procOptions = procurementStageOptions(procurementStage)
        const procItems = [
          { value: "__none__", label: "—" },
          ...procOptions.map((opt) => ({ value: opt, label: opt })),
        ]
        return value(
          fieldCanEdit ? (
            <Select
              value={procurementStage ?? "__none__"}
              items={procItems}
              onValueChange={(next) =>
                fieldSave({ procurementStage: !next || next === "__none__" ? null : next })
              }
            >
              <SelectTrigger aria-label="Procurement Process Stage" className="h-8 w-full max-w-[14rem]">
                <SelectValue>{procurementStage || "Select stage"}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {procItems.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            procurementStage || "—"
          )
        )
      }
      case "negotiationDone":
        return value(
          fieldCanEdit ? (
            <Switch
              checked={negotiationDone}
              onCheckedChange={(next) => fieldSave({ negotiationDone: next })}
            />
          ) : negotiationDone ? (
            "Yes"
          ) : (
            "No"
          )
        )
      case "negotiationDate":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={negotiationDate ?? ""}
              type="date"
              label="negotiation date"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ negotiationDate: next || null }) }}
            />
          ) : formatDate(negotiationDate)
        )
      case "expectedInvoice": {
        if (milestones.length) return <FieldRow label="Invoice plan" inline><button type="button" className="link text-left" onClick={()=>setTab("milestones")}>{milestones.length} payment milestones — view invoice periods</button></FieldRow>
        const yearOpts = invoiceYearOptions(expectedInvoiceYear)
        const monthItems = [{ value: "__none__", label: "Month" }, ...INVOICE_MONTHS]
        const yearItems = [
          { value: "__none__", label: "Year" },
          ...yearOpts.map((y) => ({ value: y, label: y })),
        ]
        return (
          <FieldRow label="Expected Invoice" inline>
            {fieldCanEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={expectedInvoiceMonth ?? "__none__"}
                  items={monthItems}
                  onValueChange={(next) =>
                    fieldSave({ expectedInvoiceMonth: !next || next === "__none__" ? null : next })
                  }
                >
                  <SelectTrigger aria-label="Expected invoice month" className="h-8 w-[9.5rem]">
                    <SelectValue>{expectedInvoiceMonth || "Month"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {monthItems.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "__none__"}
                  items={yearItems}
                  onValueChange={(next) =>
                    fieldSave({
                      expectedInvoiceYear: !next || next === "__none__" ? null : Number(next),
                    })
                  }
                >
                  <SelectTrigger aria-label="Expected invoice year" className="h-8 w-[6.5rem]">
                    <SelectValue>
                      {expectedInvoiceYear != null ? String(expectedInvoiceYear) : "Year"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {yearItems.map((y) => (
                      <SelectItem key={y.value} value={y.value}>
                        {y.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <span>
                {expectedInvoiceMonth && expectedInvoiceYear
                  ? `${expectedInvoiceMonth} ${expectedInvoiceYear}`
                  : expectedInvoiceMonth || expectedInvoiceYear || "—"}
              </span>
            )}
          </FieldRow>
        )
      }
      case "projectYear":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={projectYear == null ? "" : String(projectYear)}
              type="number"
              step="1"
              label="project / license year"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ projectYear: next ? Number(next) : null }) }}
            />
          ) : projectYear ?? "—"
        )
      case "awardDate":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={awardDate ?? ""}
              type="date"
              label="award date"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ awardDate: next || null }) }}
            />
          ) : formatDate(awardDate)
        )
      case "purchaseOrderNumber":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={purchaseOrderNumber ?? ""}
              label="purchase order number"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ purchaseOrderNumber: next || null }) }}
            />
          ) : purchaseOrderNumber || "—"
        )
      case "contract":
        return value(
          fieldCanEdit ? (
            <DraftField
              value={contract ?? ""}
              label="contract"
              commitMode={fieldCommitMode}
              onChange={(next) => { void fieldSave({ contract: next || null }) }}
            />
          ) : contract || "—"
        )
      default: {
        const custom = customFieldByKey.get(key)
        if (!custom) return value("—")
        return value(
          <CustomFieldValue
            def={custom}
            value={customValues[key] ?? ""}
            canEdit={fieldCanEdit}
            commitMode={fieldCommitMode}
            onSave={(next) =>
              fieldSave({ customFields: { ...customValues, [key]: next } })
            }
          />
        )
      }
    }
  }

  const realisedTotalValue = (
    quotations
      .filter((q) => !q.deletedAt && q.status === "won")
      .reduce((sum, q) => sum + Math.round(Number(q.netValue || 0) * 100), 0) / 100
  ).toFixed(2)
  const uninvoicedTotalValue = (
    milestones
      .filter((m) => m.status !== "invoiced")
      .reduce((sum, m) => sum + Math.round(Number(m.amount || 0) * 100), 0) / 100
  ).toFixed(2)
  const invoicedTotalValue = (
    milestones
      .filter((m) => m.status === "invoiced")
      .reduce((sum, m) => sum + Math.round(Number(m.amount || 0) * 100), 0) / 100
  ).toFixed(2)
  const procOptions = procurementStageOptions(procurementStage)
  const yearOpts = invoiceYearOptions(expectedInvoiceYear)

  return (
    <>
    <fieldset disabled={editor.saving} className="grid min-w-0 gap-4 border-0 p-0 lg:grid-cols-3 lg:items-start">
      {/* Left column — decluttered deal overview */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="funnel" eyebrow="Deal Overview" actions={<RecordHeaderActions canEdit={props.canEdit} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={props.canEdit ? { type: "funnel", id: funnelId } : undefined} />} />
          <CardContent key={editor.session} onChangeCapture={editor.markDirty} className="grid gap-3 text-sm">
            {canEdit ? (
              <FieldRow label="Deal name">
                <DraftField
                  value={name}
                  label="name"
                  onChange={(next) => { void saveField({ name: next }) }}
                  className="font-medium"
                />
              </FieldRow>
            ) : null}
            <FieldRow label="End customer">
              <div
                className="flex flex-col items-start gap-0.5 text-left"
                title={editor.editing ? undefined : "End customer is managed on the parent Opportunity"}
              >
                {accountName ? (
                  <span className="font-medium">
                    <RecordReference href={`/accounts/${accountId}`} label={accountName} available={canOpenRecord(props.links, "account", accountId)} />
                  </span>
                ) : (
                  "—"
                )}
                {editor.editing ? (
                  <span className="text-[11px] text-muted-foreground">Managed on parent Opportunity</span>
                ) : null}
              </div>
            </FieldRow>
            <FieldRow label="Parent Opportunity">
              {container ? (
                <Link href={`/opportunities/${container.id}`} className="font-medium link">
                  {container.name}
                </Link>
              ) : (
                "—"
              )}
            </FieldRow>
            <FieldRow label="Salesperson">
              {ownerName ?? "—"}
            </FieldRow>
            <FieldRow label="Contact">
              {canEdit ? (
                <DraftCombobox
                  value={personId ?? ""}
                  label="contact"
                  options={contactOptions}
                  onChange={(next) => { void saveField({ primaryPersonId: next || null }) }}
                  placeholder="Optional"
                  searchPlaceholder="Search contacts…"
                  emptyMessage="No contacts for this account."
                />
              ) : personId && personName ? (
                <RecordReference href={`/persons/${personId}`} label={personName} available={canOpenRecord(props.links, "person", personId)} />
              ) : (
                personName ?? "—"
              )}
            </FieldRow>
            <FieldRow label="Project nature(s)">
              {canEdit ? (
                projectNatureCatalog.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No project natures configured. Add them in Settings.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {projectNatureCatalog.map((p) => {
                      const on = projectNatureCodes.includes(p.code)
                      return (
                        <ChoiceChip
                          key={p.code}
                          selected={on}
                          onClick={() => toggleNature(p.code)}
                        >
                          ({p.code}) - {p.name}
                        </ChoiceChip>
                      )
                    })}
                  </div>
                )
              ) : projectNatureNames.length > 0 ? (
                <span className="flex flex-wrap gap-1">
                  {projectNatureNames.map((n) => (
                    <Badge key={n} variant="outline">
                      {n}
                    </Badge>
                  ))}
                </span>
              ) : (
                projectNatureName ?? "—"
              )}
            </FieldRow>

            <Separator />

            <FieldRow label="Project code">{(props.canEdit || props.canEnterProjectCode) && !editor.saving ? <FunnelProjectCodeEditor funnelId={funnelId} code={props.projectCode || props.crmProjectCode}/> : <ProjectCodeLink code={props.projectCode || props.crmProjectCode} />}</FieldRow>
            {props.crossDealProjectCode && props.crossDealProjectCode !== (props.projectCode || props.crmProjectCode) ? <FieldRow label="Cross-deal reference"><ProjectCodeLink code={props.crossDealProjectCode} /></FieldRow> : null}
            {canEdit ? (
              <FieldRow label="Currency">
                {!currencyLocked ? (
                  <DraftCombobox
                    value={currency}
                    label="currency"
                    options={currencyOptions}
                    onChange={(next) => { void saveField({ currency: next }) }}
                    searchPlaceholder="Search currencies…"
                  />
                ) : (
                  <span title="Locked while an approved or won quotation exists.">{currency}</span>
                )}
              </FieldRow>
            ) : null}

            {/* Forecast estimate (BOM total is shown in the top KPI strip). */}
            <FieldRow label="Estimated value (excl. tax)">
              {canEdit ? (
                <DraftField
                  value={estimatedAmount ?? ""}
                  type="number"
                  label="estimated amount"
                  onChange={(next) => { void saveField({ estimatedAmount: next || null }) }}
                  className="font-semibold tabular-nums"
                />
              ) : (
                <span className="font-semibold tabular-nums">
                  {estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
                </span>
              )}
            </FieldRow>
            {financeEnabled ? (
              <FieldRow label="Our allocated share (excl. tax)">
                {canEdit && parties.length === 0 ? (
                  // Manual % override — recomputed from party shares (and thus
                  // locked here) once handling partners exist.
                  <DraftField
                    value={recognizedPercent ?? ""}
                    type="number"
                    label="allocation %"
                    placeholder="Allocation %"
                    onChange={(next) => { void saveField({ recognizedPercent: next || null }) }}
                  />
                ) : recognizedPercent ? (
                  <span className="tabular-nums">
                    {formatMoney(recognizedAmount, currency)}
                    <span className="ml-1 text-xs text-muted-foreground">
                      ({Number(recognizedPercent)}% of {recognizedBasisLabel})
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </FieldRow>
            ) : null}

            {financeEnabled ? (
              <FieldRow label={`Handling partner${parties.length !== 1 ? "s" : ""}`}>
                <div className="grid gap-1.5">
                  {!isIntercompany || parties.length === 0 ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    parties.map((p) => {
                      const resp = partnerResponses.find(
                        (r) => r.partnerEntityId === p.partnerEntityId
                      )
                      const basis = Number(recognizedBasis ?? 0)
                      const share = partyShare(
                        { shareType: p.shareType, shareValue: Number(p.shareValue) },
                        basis,
                        basis
                      )
                      return (
                        <span
                          key={p.partnerEntityId}
                          className="inline-flex flex-wrap items-center gap-1.5"
                        >
                          <Badge variant="outline">Intercompany</Badge>
                          {p.partnerName}
                          <span className="text-xs text-muted-foreground">
                            {formatMoney(share.toFixed(2), currency)}
                          </span>
                          {resp ? (
                            <Badge
                              variant={
                                resp.response === "accepted"
                                  ? "default"
                                  : "destructive"
                              }
                              title={resp.reason ?? undefined}
                            >
                              {resp.response === "accepted"
                                ? "Accepted"
                                : "Declined"}
                            </Badge>
                          ) : (
                            <Badge variant="secondary">Awaiting response</Badge>
                          )}
                        </span>
                      )
                    })
                  )}
                  {props.canEdit && !editor.editing ? (
                    <IntercompanyDialog
                      funnelId={funnelId}
                      isIntercompany={isIntercompany}
                      parties={parties}
                      entityOptions={entityOptions}
                      currency={currency}
                      trigger={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 justify-self-start px-1.5 text-xs text-muted-foreground"
                        >
                          <PencilIcon className="size-3" />
                          Configure partners
                        </Button>
                      }
                    />
                  ) : null}
                </div>
              </FieldRow>
            ) : null}

            <FieldRow label="Expected close">
              {canEdit ? (
                <DraftField
                  value={expectedCloseDate ?? ""}
                  type="date"
                  label="close date"
                  onChange={(next) => { void saveField({ expectedCloseDate: next || null }) }}
                />
              ) : (
                formatDate(expectedCloseDate)
              )}
            </FieldRow>
            <FieldRow label="Description">
              {canEdit ? (
                <DraftField
                  value={description ?? ""}
                  multiline
                  label="description"
                  placeholder="Add description"
                  onChange={(next) => { void saveField({ description: next || null }) }}
                />
              ) : (
                description || "—"
              )}
            </FieldRow>

            <Separator />

            {/* Commit (4A) gate fields — the stage-advance checklist points here. */}
            <div className="grid gap-3">
              <button
                type="button"
                id="procurement"
                aria-expanded={showProcurement}
                onClick={() => setProcurementOpen((open) => !open)}
                className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold hover:text-foreground/80"
              >
                <span className="flex items-center gap-1.5">
                  <ChevronDown
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform",
                      !showProcurement && "-rotate-90"
                    )}
                    aria-hidden
                  />
                  Procurement &amp; Commit
                </span>
                {!showProcurement ? (
                  <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    {hasMissingProcurement ? (
                      <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
                        Needed next
                      </span>
                    ) : null}
                    {procurementFilledCount}/4 filled
                  </span>
                ) : null}
              </button>
              {showProcurement ? (
                <>
            <FieldRow label="Procurement Process Stage">
              {canDirectEdit ? (
                <Select
                  value={procurementStage ?? "__none__"}
                  items={[
                    { value: "__none__", label: "—" },
                    ...procOptions.map((opt) => ({ value: opt, label: opt })),
                  ]}
                  onValueChange={(next) =>
                    saveFieldDirect({ procurementStage: !next || next === "__none__" ? null : next })
                  }
                >
                  <SelectTrigger aria-label="Procurement Process Stage" className="h-8 w-full">
                    <SelectValue>{procurementStage || "Select stage"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectItem value="__none__">—</SelectItem>
                    {procOptions.map((opt) => (
                      <SelectItem key={opt} value={opt}>
                        {opt}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                procurementStage || "—"
              )}
            </FieldRow>
            <FieldRow label="Negotiation Done?">
              {canDirectEdit ? (
                <Switch
                  checked={negotiationDone}
                  onCheckedChange={(v) => saveFieldDirect({ negotiationDone: v })}
                />
              ) : negotiationDone ? (
                "Yes"
              ) : (
                "No"
              )}
            </FieldRow>
            <FieldRow label="Negotiation Date">
              {canDirectEdit ? (
                <DraftField
                  value={negotiationDate ?? ""}
                  type="date"
                  label="negotiation date"
                  commitMode={editor.editing ? "change" : "blur"}
                  onChange={(next) => { void saveFieldDirect({ negotiationDate: next || null }) }}
                />
              ) : (
                formatDate(negotiationDate)
              )}
            </FieldRow>
            <FieldRow label={milestones.length ? "Invoice plan" : "Expected Invoice"}>
              {milestones.length ? <button type="button" className="link text-left" onClick={()=>setTab("milestones")}>{milestones.length} payment milestones — view periods</button> : (
                canDirectEdit ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={expectedInvoiceMonth ?? "__none__"}
                      items={[{ value: "__none__", label: "Month" }, ...INVOICE_MONTHS]}
                      onValueChange={(next) =>
                        saveFieldDirect({ expectedInvoiceMonth: !next || next === "__none__" ? null : next })
                      }
                    >
                      <SelectTrigger aria-label="Expected invoice month" className="h-8 w-[8.5rem]">
                        <SelectValue>{expectedInvoiceMonth || "Month"}</SelectValue>
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectItem value="__none__">Month</SelectItem>
                        {INVOICE_MONTHS.map((m) => (
                          <SelectItem key={m.value} value={m.value}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "__none__"}
                      items={[
                        { value: "__none__", label: "Year" },
                        ...yearOpts.map((y) => ({ value: y, label: y })),
                      ]}
                      onValueChange={(next) =>
                        saveFieldDirect({
                          expectedInvoiceYear: !next || next === "__none__" ? null : Number(next),
                        })
                      }
                    >
                      <SelectTrigger aria-label="Expected invoice year" className="h-8 w-[6rem]">
                        <SelectValue>
                          {expectedInvoiceYear != null ? String(expectedInvoiceYear) : "Year"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectItem value="__none__">Year</SelectItem>
                        {yearOpts.map((y) => (
                          <SelectItem key={y} value={y}>
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <span>
                    {expectedInvoiceMonth && expectedInvoiceYear
                      ? `${expectedInvoiceMonth} ${expectedInvoiceYear}`
                      : expectedInvoiceMonth || expectedInvoiceYear || "—"}
                  </span>
                )
              )}
            </FieldRow>
                </>
              ) : null}
            </div>

            <Separator />

            <div className="grid gap-3">
              <button
                type="button"
                id="award-closing"
                aria-expanded={showAward}
                onClick={() => setAwardOpen((open) => !open)}
                className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold hover:text-foreground/80"
              >
                <span className="flex items-center gap-1.5">
                  <ChevronDown
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform",
                      !showAward && "-rotate-90"
                    )}
                    aria-hidden
                  />
                  Award &amp; Closing
                </span>
                {!showAward ? (
                  <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    {hasMissingAward ? (
                      <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
                        Needed next
                      </span>
                    ) : null}
                    {awardFilledCount}/4 filled
                  </span>
                ) : null}
              </button>
              {showAward ? (
                <>
                  <FieldRow label="Award Date">
                    {canDirectEdit ? (
                      <DraftField
                        value={awardDate ?? ""}
                        type="date"
                        label="award date"
                        commitMode={editor.editing ? "change" : "blur"}
                        onChange={(next) => { void saveFieldDirect({ awardDate: next || null }) }}
                      />
                    ) : (
                      formatDate(awardDate)
                    )}
                  </FieldRow>
                  <FieldRow label="Purchase Order Number">
                    {canDirectEdit ? (
                      <DraftField
                        value={purchaseOrderNumber ?? ""}
                        label="purchase order number"
                        commitMode={editor.editing ? "change" : "blur"}
                        onChange={(next) => { void saveFieldDirect({ purchaseOrderNumber: next || null }) }}
                      />
                    ) : (
                      purchaseOrderNumber || "—"
                    )}
                  </FieldRow>
                  <FieldRow label="Contract">
                    {canDirectEdit ? (
                      <DraftField
                        value={contract ?? ""}
                        label="contract"
                        commitMode={editor.editing ? "change" : "blur"}
                        onChange={(next) => { void saveFieldDirect({ contract: next || null }) }}
                      />
                    ) : (
                      contract || "—"
                    )}
                  </FieldRow>
                  <FieldRow label="Project / License Year">
                    {canDirectEdit ? (
                      <DraftField
                        value={projectYear == null ? "" : String(projectYear)}
                        type="number"
                        step="1"
                        label="project / license year"
                        commitMode={editor.editing ? "change" : "blur"}
                        onChange={(next) => { void saveFieldDirect({ projectYear: next ? Number(next) : null }) }}
                      />
                    ) : (
                      projectYear ?? "—"
                    )}
                  </FieldRow>
                </>
              ) : null}
            </div>

            {customFieldDefs.length > 0 ? (
              <>
                <Separator />
                {groupCustomFields(customFieldDefs).map((group) => (
                  <React.Fragment key={group.category ?? "__none__"}>
                    {group.category ? (
                      <div className="pt-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        {group.category}
                      </div>
                    ) : null}
                    {group.fields.map((def) => (
                      <FieldRow key={def.key} label={def.label}>
                        <CustomFieldValue
                          def={def}
                          value={customValues[def.key] ?? ""}
                          canEdit={canEdit}
                          onSave={(next) =>
                            saveField({
                              customFields: { ...customValues, [def.key]: next },
                            })
                          }
                        />
                      </FieldRow>
                    ))}
                  </React.Fragment>
                ))}
              </>
            ) : null}
            <p className="border-t pt-2.5 text-xs text-muted-foreground">
              Created {formatDate(createdAt)}
            </p>
          </CardContent>
        </Card>
      </DetailAside>

      {/* Right column — stage path + tabbed workspace */}
      <div className="grid gap-4 lg:col-span-2">
        <Card className="py-0">
          <CardContent key={editor.session} onChangeCapture={editor.markDirty} className="grid gap-3.5 py-4">
            <StagePath
              currentStageId={currentStageId}
              stages={stages}
              selectedId={isInspectingOther ? inspectedStageId : null}
              onStageSelect={(stageId) => {
                setInspectedStage({
                  sourceStageId: currentStageId,
                  stageId: stageId === nextStage?.id ? null : stageId,
                })
                setQuickFillOpen(false)
              }}
            />
            {activeReadinessStage && (stageRequirements.length > 0 || isInspectingOther) ? (
              <div className="grid gap-3 border-t pt-3" data-stage-readiness>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium text-foreground">
                      {isInspectingOther
                        ? activeReadinessStage.kind === "WON"
                          ? `${activeReadinessStage.name} closing criteria`
                          : `To exit ${activeReadinessStage.name}`
                        : `To reach ${activeReadinessStage.name}`}
                    </span>
                    {isInspectingPassed ? (
                      <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                        Passed
                      </span>
                    ) : null}
                    {stageRequirements.length > 0 ? (
                      missingRequirements.length === 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">
                          <CheckCircle2 className="size-3" />
                          {isInspectingOther ? "All met" : "Ready to advance"}
                        </span>
                      ) : (
                        <span className="text-muted-foreground tabular-nums">
                          {metCount}/{stageRequirements.length} ready
                        </span>
                      )
                    ) : (
                      <span className="text-muted-foreground">No criteria configured</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {missingFieldRequirements.length > 0 && canDirectEdit ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setQuickFillOpen((open) => !open)}
                      >
                        {quickFillOpen
                          ? "Hide missing fields"
                          : `Complete missing (${missingFieldRequirements.length})`}
                      </Button>
                    ) : null}
                    {isInspectingOther ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        onClick={() => {
                          setInspectedStage({ sourceStageId: currentStageId, stageId: null })
                          setQuickFillOpen(false)
                        }}
                      >
                        {nextStage ? "Back to next stage" : "Close"}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {stageRequirements.length > 0 && (isInspectingOther || missingRequirements.length > 0) ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(isInspectingOther ? stageRequirements : missingRequirements).map((req) =>
                      req.ok ? (
                        <button
                          key={req.key}
                          type="button"
                          onClick={() => jumpToRequirement(req.key)}
                          title="Open field section"
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <CheckCircle2 className="size-3.5 shrink-0 text-success" />
                          {req.label}
                        </button>
                      ) : (
                        <button
                          key={req.key}
                          type="button"
                          onClick={() => {
                            if (
                              req.key === "quote" ||
                              (req.key === "expectedInvoice" && milestones.length > 0)
                            ) {
                              jumpToRequirement(req.key)
                            } else {
                              if (PROCUREMENT_FIELD_KEYS.has(req.key)) setProcurementOpen(true)
                              if (AWARD_FIELD_KEYS.has(req.key)) setAwardOpen(true)
                              setQuickFillOpen(true)
                            }
                          }}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                            isInspectingPassed
                              ? "border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"
                              : "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20"
                          )}
                          title={
                            req.key === "quote"
                              ? quoteChipTitle
                              : "Click to complete this field"
                          }
                        >
                          <CircleAlert className="size-3.5 shrink-0" />
                          {req.key === "quote" ? quoteChipLabel : req.label}
                        </button>
                      )
                    )}
                  </div>
                ) : null}

                {(quickFillOpen || editor.editing) && (isInspectingOther ? stageRequirements : missingFieldRequirements).length > 0 ? (
                  <div className="grid gap-3 rounded-lg border bg-muted/20 p-3">
                    {(isInspectingOther && editor.editing ? stageRequirements : missingFieldRequirements).map((requirement) => (
                      <React.Fragment key={requirement.key}>
                        {stageField(requirement.key, requirement.label, true)}
                      </React.Fragment>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <div ref={tabsRef}>
        <TabsCard value={tab} onValueChange={setTab}>
              <TabsList>
                <CountTab value="products" count={products.length}>
                  BOM
                </CountTab>
                <CountTab value="quotations" count={quotations.length}>
                  Quotations
                </CountTab>
                {availableTabs.includes("milestones") ? (
                  <CountTab value="milestones" count={milestones.length}>Payment Milestones</CountTab>
                ) : null}
                {availableTabs.includes("qualification") ? (
                  <CountTab value="qualification">
                    Qualification
                    {hasMissingQualification ? (
                      <span
                        className="ml-1.5 inline-block size-1.5 rounded-full bg-warning"
                        title="Missing fields for next stage"
                        aria-label="Missing fields for next stage"
                      />
                    ) : null}
                  </CountTab>
                ) : null}
                {availableTabs.includes("projects") ? (
                  <CountTab value="projects" count={projects.length}>
                    Projects
                  </CountTab>
                ) : null}
                {availableTabs.includes("costs") ? (
                  <CountTab value="costs" count={costs.length}>
                    Costs &amp; margin
                  </CountTab>
                ) : null}
                {availableTabs.includes("contract") ? (
                  <CountTab value="contract" count={contractYears.length}>
                    Contract
                  </CountTab>
                ) : null}
                <CountTab value="activity">Activity</CountTab>
                <CountTab value="documents" count={documents.length}>
                  Documents
                </CountTab>
              </TabsList>

              <TabsContent value="activity" className="mt-4">
                <ActivityTimeline
                  entityType="opportunity"
                  entityId={funnelId}
                  items={activity}
                  revalidate={revalidate}
                />
              </TabsContent>

              <TabsContent value="quotations" className="mt-4">
                <DataTable
                  columns={quoteColumns}
                  data={quotations}
                  tableId="funnel-quotes"
                  searchColumn="quoteNumber"
                  searchPlaceholder="Search quotations…"
                  emptyMessage="No quotations yet."
                  pageSize={5}
                  toolbar={
                    canCreateQuote ? (
                      products.length === 0 ? (
                        <Button size="sm" disabled title="Add BOM items first">
                          <Plus className="size-4" />
                          Add quotation
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          nativeButton={false}
                          render={
                            <Link href={`/quotations/new?funnelId=${funnelId}`} />
                          }
                        >
                          <Plus className="size-4" />
                          Add quotation
                        </Button>
                      )
                    ) : undefined
                  }
                />
              </TabsContent>

              <TabsContent value="products" className="mt-4">
                <FunnelProductsPanel
                  key={products.map((p) => `${p.id}:${p.totalPrice}`).join(",")}
                  funnelId={funnelId}
                  initialRows={products}
                  links={props.links}
                  currency={currency}
                  canEdit={(props.canManageDealScope ?? props.canEdit) && status !== "lost"}
                  hasAnyQuotation={hasAnyQuotation}
                  hasWonQuotation={hasWonQuotation}
                  canCreateQuote={canCreateQuote}
                  approvedQuoteNumbers={approvedQuoteNumbers}
                  catalogProducts={props.catalogProducts ?? []}
                  catalogTotal={props.catalogTotal}
                  productCategories={props.productCategories}
                  projectNatures={props.projectNatureCatalog}
                  accountFamily={props.productAccountFamily ?? []}
                  onSearchCatalog={searchCatalogProductsAction}
                  onSave={async (id, rows) => {
                    const res = await saveFunnelProductsAction(id, rows)
                    if (res.ok) router.refresh()
                    return res
                  }}
                />
              </TabsContent>

              {availableTabs.includes("milestones") ? <TabsContent value="milestones" className="mt-4">
                <div className="grid gap-4">
                <div className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 px-4 py-3 text-xs sm:grid-cols-3">
                  <div>
                    <span className="block text-muted-foreground">Realised (excl. tax)</span>
                    <strong className="mt-0.5 block text-sm font-semibold text-foreground tabular-nums">
                      {formatMoney(realisedTotalValue, currency)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-muted-foreground">Invoiced</span>
                    <strong className="mt-0.5 block text-sm font-semibold text-foreground tabular-nums">
                      {formatMoney(invoicedTotalValue, currency)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-muted-foreground">Not yet invoiced</span>
                    <strong className="mt-0.5 block text-sm font-semibold text-foreground tabular-nums">
                      {formatMoney(uninvoicedTotalValue, currency)}
                    </strong>
                  </div>
                </div>
                {props.billingSchedule ? (
                  props.billingSchedule
                ) : (
                  <EmptyState
                    title="Payment schedule not ready yet"
                    description="Add BOM items and approve a quotation to prepare the payment schedule."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button type="button" variant="outline" size="sm" onClick={() => setTab("products")}>
                          Open BOM
                        </Button>
                        <Button type="button" variant="outline" size="sm" onClick={() => setTab("quotations")}>
                          Open Quotations
                        </Button>
                      </div>
                    }
                    className="py-8"
                  />
                )}
                </div>
              </TabsContent> : null}

              {availableTabs.includes("qualification") && container ? (
                <TabsContent value="qualification" className="mt-4">
                  <OpportunityAnalysis
                    opportunity={container}
                    contact={
                      powerSponsor
                        ? {
                            id: powerSponsor.id,
                            name: powerSponsor.name,
                            designation: powerSponsor.designation,
                          }
                        : null
                    }
                    contactCanView={canOpenRecord(props.links, "person", container.powerSponsorContactId)}
                    ownerContact={
                      ownerContact
                        ? {
                            id: ownerContact.id,
                            name: ownerContact.name,
                            designation: ownerContact.designation,
                          }
                        : null
                    }
                    ownerContactCanView={canOpenRecord(props.links, "person", container.ownerContactId)}
                    showOpportunityOwner
                    headerNotice="Shared with parent Opportunity"
                    headerActions={
                      props.canEdit ? (
                        editor.editing ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={editor.cancel}
                              disabled={editor.saving}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              onClick={editor.save}
                              disabled={editor.saving}
                            >
                              {editor.saving ? "Saving…" : "Save changes"}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={editor.start}
                          >
                            Edit
                          </Button>
                        )
                      ) : undefined
                    }
                    contactOptions={contactOptions}
                    canEdit={canEdit}
                    onSave={async (patch) => {
                      saveContainerField(patch)
                    }}
                  />
                </TabsContent>
              ) : null}

              {availableTabs.includes("projects") ? (
                <TabsContent value="projects" className="mt-4">
                  <DataTable
                    columns={projectColumns}
                    data={projects}
                    tableId="funnel-projects"
                    searchColumn="name"
                    searchPlaceholder="Search projects…"
                    emptyMessage="No projects from this funnel yet."
                    pageSize={5}
                    toolbar={
                      canCreateProject ? (
                        <Button
                          size="sm"
                          nativeButton={false}
                          render={
                            <Link
                              href={`/projects/new?funnelId=${funnelId}&accountId=${accountId}`}
                            />
                          }
                        >
                          <Plus className="size-4" />
                          Add project
                        </Button>
                      ) : undefined
                    }
                  />
                </TabsContent>
              ) : null}

              {availableTabs.includes("costs") ? (
                <TabsContent value="costs" className="mt-4">
                  <CostsPanel
                    funnelId={funnelId}
                    costs={costs}
                    revenue={marginRevenue}
                    revenueLabel={marginRevenueLabel}
                    currency={currency}
                    currencies={currencies}
                    canManage={canManageCosts}
                  />
                </TabsContent>
              ) : null}

              {availableTabs.includes("contract") ? (
                <TabsContent value="contract" className="mt-4">
                  <ContractPanel
                    funnelId={funnelId}
                    years={contractYears}
                    currency={currency}
                    canManage={canManageCosts}
                  />
                </TabsContent>
              ) : null}

              <TabsContent value="documents" className="mt-4">
                <DocumentsSection
                  uploadType="opportunity"
                  uploadId={funnelId}
                  documents={documents}
                  revalidate={revalidate}
                />
              </TabsContent>
        </TabsCard>
        </div>
      </div>
    </fieldset>
  </>
  )
}

/** A tenant custom field's value, inline-editable per its configured type. */
function CustomFieldValue({
  def,
  value,
  canEdit,
  commitMode = "change",
  onSave,
}: {
  def: CustomFunnelField
  value: string
  canEdit: boolean
  commitMode?: "change" | "blur"
  onSave: (next: string) => Promise<void> | void
}) {
  if (!canEdit) return formatCustomFieldValue(def, value)

  if (def.type === "checkbox") {
    return (
      <Switch
        checked={value === "true"}
        onCheckedChange={(c) => onSave(c ? "true" : "false")}
      />
    )
  }
  if (def.type === "select") {
    return (
      <DraftCombobox
        value={value}
        label={def.label}
        options={(def.options ?? []).map((o) => ({ value: o, label: o }))}
        onChange={onSave}
        placeholder="Select…"
      />
    )
  }
  return (
    <DraftField
      value={value}
      type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"}
      label={def.label}
      commitMode={commitMode}
      onChange={onSave}
    />
  )
}
