"use client"

import { FunnelProjectCodeEditor } from "@/components/funnel-project-code-editor"
import { ProjectCodeLink } from "@/components/project-code-link"
import * as React from "react"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { funnelRecordTabs } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import {
  InlineChoiceChipsField,
  InlineComboboxField,
  InlineSelectField,
  InlineTextField,
} from "@/components/inline-field"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CheckCircle2, ChevronDown, CircleAlert, CopyPlus, Plus } from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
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
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { DocumentsSection } from "@/components/documents-section"
import { formatDate, formatMoney } from "@/lib/format"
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
import { ContractPanel } from "./contract-panel"
import { EmptyState } from "@/components/empty-state"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { OpportunityAnalysis } from "@/components/opportunity-analysis"
import { FunnelProductsPanel } from "@/components/funnel-products-panel"
import { realisationKindLabel } from "@/lib/quotation-won"
import { updateOpportunity } from "../actions"
import {
  type OpportunityContainerUpdateInput,
} from "@/app/(app)/opportunities/actions"
import { searchCatalogProductsAction } from "@/app/(app)/_shared/lookup-actions"
import type { ProductCategory } from "@/app/(app)/settings/constants"
import { createQuotationRevision } from "@/app/(app)/quotations/actions"
import { showActionError } from "@/lib/show-action-error"
import type {
  OpportunityDetail,
  OpportunityProductRow,
  OpportunityInput,
} from "../actions"
import type { ContractYearRow } from "../contract-actions"
import type { PaymentMilestoneRow } from "@/app/(app)/payment-milestones/actions"

/**
 * The multi-year Contract tracker is hidden for now (not mature yet).
 * Panel/actions/schema are kept; flip to re-enable.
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
  products: OpportunityProductRow[]
  catalogProducts?: ProductOption[]
  catalogTotal?: number
  productCategories?: ProductCategory[]
  productAccountFamily?: { id: string; name: string; label?: string }[]
  /** Gates the per-tab "New quotation" related-list action. */
  canCreateQuote: boolean
  canUpdateQuote?: boolean
  /** Whether the caller can edit this Funnel (OPPORTUNITY_UPDATE) — gates every inline editor. */
  canEdit: boolean
  /** Whether the caller can edit/toggle BOM (OPPORTUNITY_UPDATE or QUOTATION_MANAGE_ANY). */
  canManageDealScope?: boolean
  /** Sales Admin may set the Project Code without broader Funnel edit rights. */
  canEnterProjectCode?: boolean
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

const hasOwn = (obj: object, key: string) =>
  Object.prototype.hasOwnProperty.call(obj, key)

export function applyFunnelPatch(
  base: FunnelDetailData,
  patch: Partial<OpportunityInput>,
  containerPatch: Partial<OpportunityContainerUpdateInput> = {}
): FunnelDetailData {
  const aliases: Record<string, string> = {
    primaryPersonId: "personId",
    projectNatures: "projectNatureCodes",
    customFields: "customValues",
  }
  const funnel: FunnelDetailData = { ...base }
  let nextContainer = base.container ? { ...base.container } : null

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (["vision", "pain", "value", "control"].includes(key)) {
      if (nextContainer) nextContainer = { ...nextContainer, [key]: value }
    } else if (key === "customFields" && value && typeof value === "object") {
      funnel.customValues = {
        ...base.customValues,
        ...(value as Record<string, string>),
      }
    } else {
      Object.assign(funnel, { [aliases[key] ?? key]: value })
    }
  }

  if (Object.keys(containerPatch).length && nextContainer) {
    for (const [key, value] of Object.entries(containerPatch)) {
      if (value === undefined) continue
      Object.assign(nextContainer, { [key]: value })
    }
  }
  funnel.container = nextContainer

  if (patch.projectNatures !== undefined) {
    const codes = patch.projectNatures ?? []
    funnel.projectNatureCodes = codes
    funnel.projectNatureNames = base.projectNatureCatalog
      .filter((nature) => codes.includes(nature.code))
      .map((nature) => nature.name)
    funnel.projectNatureName = funnel.projectNatureNames.join(", ") || null
  }
  if (hasOwn(patch, "primaryPersonId") && patch.primaryPersonId !== undefined) {
    funnel.personName =
      base.persons.find((person) => person.id === patch.primaryPersonId)?.name ?? null
  }

  const hasQualifyingQuote = base.quotations.some(
    (q) =>
      !q.deletedAt &&
      (q.status === "approved" || q.status === "won") &&
      q.bomSupersededAt === null
  )
  const isZeroValueDeal =
    base.quotedAmount != null && Number(base.quotedAmount) === 0 && hasQualifyingQuote
  const satisfied = { ...base.gate.satisfied }

  if (hasOwn(patch, "estimatedAmount") && patch.estimatedAmount !== undefined) {
    satisfied.estimate =
      (patch.estimatedAmount != null && Number(patch.estimatedAmount) > 0) ||
      isZeroValueDeal
  }
  if (hasOwn(patch, "expectedCloseDate") && patch.expectedCloseDate !== undefined) {
    satisfied.closeDate = Boolean(patch.expectedCloseDate)
  }
  if (hasOwn(patch, "primaryPersonId") && patch.primaryPersonId !== undefined) {
    satisfied.contact = Boolean(patch.primaryPersonId)
  }
  if (hasOwn(patch, "projectNatures") && patch.projectNatures !== undefined) {
    satisfied.nature = Boolean(patch.projectNatures?.length)
  }
  if (hasOwn(patch, "vision") && patch.vision !== undefined) {
    satisfied.vision = Boolean(patch.vision?.trim())
  }
  if (hasOwn(patch, "pain") && patch.pain !== undefined) {
    satisfied.objective = Boolean(patch.pain?.trim())
  }
  if (hasOwn(patch, "value") && patch.value !== undefined) {
    satisfied.value = Boolean(patch.value?.trim())
  }
  if (hasOwn(patch, "control") && patch.control !== undefined) {
    satisfied.control = Boolean(patch.control?.trim())
  }
  if (hasOwn(containerPatch, "ownerContactId") && containerPatch.ownerContactId !== undefined) {
    satisfied.ownerContact = Boolean(containerPatch.ownerContactId)
  }
  if (hasOwn(containerPatch, "ownerBudgetLimit") && containerPatch.ownerBudgetLimit !== undefined) {
    satisfied.ownerBudgetLimit =
      containerPatch.ownerBudgetLimit != null &&
      Number(containerPatch.ownerBudgetLimit) > 0
  }
  if (hasOwn(containerPatch, "estimatedBudget") && containerPatch.estimatedBudget !== undefined) {
    satisfied.oppEstimatedBudget =
      containerPatch.estimatedBudget != null &&
      Number(containerPatch.estimatedBudget) > 0
  }
  if (hasOwn(containerPatch, "estimatedCloseDate") && containerPatch.estimatedCloseDate !== undefined) {
    satisfied.oppEstimatedCloseDate = Boolean(containerPatch.estimatedCloseDate)
  }
  if (hasOwn(containerPatch, "powerSponsorContactId") && containerPatch.powerSponsorContactId !== undefined) {
    satisfied.powerSponsorContact = Boolean(containerPatch.powerSponsorContactId)
  }
  if (hasOwn(containerPatch, "powerSponsorBudgetLimit") && containerPatch.powerSponsorBudgetLimit !== undefined) {
    satisfied.powerSponsorBudgetLimit =
      containerPatch.powerSponsorBudgetLimit != null &&
      Number(containerPatch.powerSponsorBudgetLimit) > 0
  }
  if (hasOwn(patch, "procurementStage") && patch.procurementStage !== undefined) {
    satisfied.procurementStage = Boolean(patch.procurementStage?.trim())
  }
  if (hasOwn(patch, "negotiationDone") && patch.negotiationDone !== undefined) {
    satisfied.negotiationDone = Boolean(patch.negotiationDone)
  }
  if (hasOwn(patch, "negotiationDate") && patch.negotiationDate !== undefined) {
    satisfied.negotiationDate = Boolean(patch.negotiationDate)
  }
  if (
    (hasOwn(patch, "expectedInvoiceMonth") && patch.expectedInvoiceMonth !== undefined) ||
    (hasOwn(patch, "expectedInvoiceYear") && patch.expectedInvoiceYear !== undefined)
  ) {
    satisfied.expectedInvoice =
      isZeroValueDeal ||
      (Boolean(funnel.expectedInvoiceMonth) && Boolean(funnel.expectedInvoiceYear)) ||
      base.milestones.some(
        (m) => Boolean(m.expectedInvoiceMonth) && Boolean(m.expectedInvoiceYear)
      )
  }
  if (hasOwn(patch, "projectYear") && patch.projectYear !== undefined) {
    satisfied.projectYear = patch.projectYear != null
  }
  if (hasOwn(patch, "awardDate") && patch.awardDate !== undefined) {
    satisfied.awardDate = Boolean(patch.awardDate)
  }
  if (hasOwn(patch, "purchaseOrderNumber") && patch.purchaseOrderNumber !== undefined) {
    satisfied.purchaseOrderNumber = Boolean(patch.purchaseOrderNumber?.trim())
  }
  if (hasOwn(patch, "contract") && patch.contract !== undefined) {
    satisfied.contract = Boolean(patch.contract?.trim())
  }
  if (patch.customFields) {
    const defByKey = new Map(base.customFieldDefs.map((d) => [d.key, d]))
    for (const [key, val] of Object.entries(patch.customFields)) {
      const def = defByKey.get(key)
      satisfied[key] =
        def?.type === "checkbox" ? val === "true" : Boolean(String(val ?? "").trim())
    }
  }
  funnel.gate = { ...base.gate, satisfied }
  return funnel
}

type OptimisticEntry = {
  value: unknown
  baseProps: FunnelDetailData
  pending: boolean
  version: number
}

/** Two-column detail: a rich details panel on the left, the clickable stage path
 *  plus a tabbed panel of related lists on the right (each top-5 + search). */
export function FunnelDetailBody(props: FunnelDetailData) {
  const router = useRouter()
  const [optimisticEntries, setOptimisticEntries] = React.useState<
    Record<string, OptimisticEntry>
  >({})
  const [optimisticContainerEntries, setOptimisticContainerEntries] = React.useState<
    Record<string, OptimisticEntry>
  >({})
  const [pendingSaves, setPendingSaves] = React.useState(0)
  const saveQueueRef = React.useRef<Promise<void>>(Promise.resolve())
  const fieldVersionRef = React.useRef<Record<string, number>>({})
  const containerVersionRef = React.useRef<Record<string, number>>({})

  const effectiveFunnel = React.useMemo(() => {
    const patch: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(optimisticEntries)) {
      if (entry.pending || entry.baseProps === props) patch[key] = entry.value
    }
    const containerPatch: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(optimisticContainerEntries)) {
      if (entry.pending || entry.baseProps === props) containerPatch[key] = entry.value
    }
    return Object.keys(patch).length || Object.keys(containerPatch).length
      ? applyFunnelPatch(
          props,
          patch as Partial<OpportunityInput>,
          containerPatch as Partial<OpportunityContainerUpdateInput>
        )
      : props
  }, [props, optimisticEntries, optimisticContainerEntries])

  const {
    funnelId,
    currentStageId,
    stages,
    name: _name,
    accountId,
    accountName,
    container,
    ownerName,
    personId,
    personName,
    persons,
    quotedAmount: _quotedAmount,
    estimatedAmount,
    recognizedPercent: _recognizedPercent,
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
    products,
    canCreateQuote,
    contractYears,
    projectNatureNames,
    gate,
    customFieldDefs,
    customValues,
    activity,
    documents,
    milestones,
  } = effectiveFunnel
  const canDirectEdit = props.canEdit
  function enqueueDirectSave(
    patch: Record<string, unknown>,
    payload: Partial<OpportunityInput> & { opportunityFields?: OpportunityContainerUpdateInput },
    versionRef: React.MutableRefObject<Record<string, number>>,
    setEntries: React.Dispatch<React.SetStateAction<Record<string, OptimisticEntry>>>
  ): Promise<{ ok: boolean }> {
    const keys = Object.keys(patch)
    const versions: Record<string, number> = {}
    const baseProps = props
    for (const key of keys) {
      const nextVersion = (versionRef.current[key] ?? 0) + 1
      versionRef.current[key] = nextVersion
      versions[key] = nextVersion
    }
    setEntries((prev) => {
      const next = { ...prev }
      for (const [key, rawValue] of Object.entries(patch)) {
        const value =
          key === "customFields" && rawValue && typeof rawValue === "object"
            ? {
                ...(prev[key] && (prev[key].pending || prev[key].baseProps === baseProps)
                  ? (prev[key].value as Record<string, string>)
                  : baseProps.customValues),
                ...(rawValue as Record<string, string>),
              }
            : rawValue
        next[key] = { value, baseProps, pending: true, version: versions[key] }
      }
      return next
    })
    setPendingSaves((count) => count + 1)

    const run = saveQueueRef.current.then(async () => {
      try {
        const res = await updateOpportunity(props.funnelId, payload)
        if (!res.ok) {
          setEntries((prev) => {
            const next = { ...prev }
            let changed = false
            for (const [key, version] of Object.entries(versions)) {
              if (prev[key]?.version === version) {
                delete next[key]
                changed = true
              }
            }
            return changed ? next : prev
          })
          showActionError(res)
          return { ok: false }
        }
        setEntries((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [key, version] of Object.entries(versions)) {
            if (prev[key]?.version === version) {
              next[key] = { ...prev[key], pending: false }
              changed = true
            }
          }
          return changed ? next : prev
        })
        toast.success("Saved", { id: "funnel-direct-save" })
        return { ok: true }
      } catch (cause) {
        setEntries((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [key, version] of Object.entries(versions)) {
            if (prev[key]?.version === version) {
              delete next[key]
              changed = true
            }
          }
          return changed ? next : prev
        })
        showActionError({
          ok: false,
          error: cause instanceof Error ? cause.message : "Could not save changes.",
        })
        return { ok: false }
      } finally {
        setPendingSaves((count) => Math.max(0, count - 1))
      }
    })
    saveQueueRef.current = run.then(() => undefined, () => undefined)
    return run
  }
  function saveFieldDirect(patch: Partial<OpportunityInput>): Promise<{ ok: boolean }> {
    return enqueueDirectSave(
      patch as Record<string, unknown>,
      patch,
      fieldVersionRef,
      setOptimisticEntries
    )
  }
  function saveContainerFieldDirect(
    patch: Partial<OpportunityContainerUpdateInput>
  ): Promise<{ ok: boolean }> {
    return enqueueDirectSave(
      patch as Record<string, unknown>,
      { opportunityFields: patch },
      containerVersionRef,
      setOptimisticContainerEntries
    )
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

  const availableTabs = funnelRecordTabs({
    milestoneVisible: props.canViewMilestones ?? true,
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
  const showProcurement = procurementOpen
  const awardFilledCount = [
    Boolean(awardDate),
    Boolean(purchaseOrderNumber),
    Boolean(contract),
    projectYear != null,
  ].filter(Boolean).length
  const [awardOpen, setAwardOpen] = React.useState(
    () => stageKind === "WON" || Boolean(awardDate || purchaseOrderNumber || contract)
  )
  const showAward = awardOpen
  const revalidate = `/funnel/${funnelId}`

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

  function stageField(key: string, label: string): React.ReactNode {
    const fieldCanEdit = canDirectEdit
    const fieldSave = saveFieldDirect
    const fieldContainerSave = saveContainerFieldDirect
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
          <InlineTextField
            value={estimatedAmount ?? ""}
            display={estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
            editable={fieldCanEdit}
            type="number"
            label="estimated funnel amount"
            onSave={(next) => fieldSave({ estimatedAmount: next || null })}
          />
        )
      case "closeDate":
        return value(
          <InlineTextField
            value={expectedCloseDate ?? ""}
            display={formatDate(expectedCloseDate)}
            editable={fieldCanEdit}
            type="date"
            label="expected close date"
            onSave={(next) => fieldSave({ expectedCloseDate: next || null })}
          />
        )
      case "contact":
        return value(
          <InlineComboboxField
            value={personId ?? ""}
            display={personName ?? "—"}
            editable={fieldCanEdit}
            label="primary contact"
            options={[{ value: "", label: "None" }, ...contactOptions]}
            onSave={(next) => fieldSave({ primaryPersonId: next || null })}
            placeholder="—"
            searchPlaceholder="Search contacts…"
            emptyMessage="No contacts for this account."
          />
        )
      case "nature":
        return value(projectNatureNames.length ? projectNatureNames.join(", ") : "—")
      case "quote":
        return value(quoteNumber ?? "—")
      case "vision":
        return value(
          <InlineTextField
            value={container?.vision ?? ""}
            editable={fieldCanEdit}
            label="vision"
            onSave={(next) => fieldContainerSave({ vision: next || null })}
          />
        )
      case "objective":
        return value(
          <InlineTextField
            value={container?.pain ?? ""}
            editable={fieldCanEdit}
            label="objective"
            onSave={(next) => fieldContainerSave({ pain: next || null })}
          />
        )
      case "value":
        return value(
          <InlineTextField
            value={container?.value ?? ""}
            editable={fieldCanEdit}
            label="value"
            onSave={(next) => fieldContainerSave({ value: next || null })}
          />
        )
      case "control":
        return value(
          <InlineTextField
            value={container?.control ?? ""}
            editable={fieldCanEdit}
            label="control"
            onSave={(next) => fieldContainerSave({ control: next || null })}
          />
        )
      case "powerSponsorContact":
        return value(
          <InlineComboboxField
            value={container?.powerSponsorContactId ?? ""}
            display={
              powerSponsor
                ? <RecordReference href={`/persons/${powerSponsor.id}`} label={powerSponsor.name} available={canOpenRecord(props.links, "person", powerSponsor.id)} />
                : undefined
            }
            hasLink={Boolean(powerSponsor)}
            editable={fieldCanEdit}
            label="power sponsor contact"
            options={[{ value: "", label: "None" }, ...contactOptions]}
            onSave={(next) => fieldContainerSave({ powerSponsorContactId: next || null })}
            placeholder="—"
            searchPlaceholder="Search contacts…"
            emptyMessage="No contacts for this account."
          />
        )
      case "powerSponsorBudgetLimit":
        return value(
          <InlineTextField
            value={container?.powerSponsorBudgetLimit ?? ""}
            display={container?.powerSponsorBudgetLimit == null ? "Not set" : formatMoney(container.powerSponsorBudgetLimit, currency)}
            editable={fieldCanEdit}
            type="number"
            label="power sponsor budget limit"
            emptyText="Not set"
            onSave={(next) => fieldContainerSave({ powerSponsorBudgetLimit: next || null })}
          />
        )
      case "ownerContact":
        return value(
          <InlineComboboxField
            value={container?.ownerContactId ?? ""}
            display={ownerContact?.name ?? undefined}
            editable={fieldCanEdit}
            label="opportunity owner contact"
            options={[{ value: "", label: "None" }, ...contactOptions]}
            onSave={(next) => fieldContainerSave({ ownerContactId: next || null })}
            placeholder="—"
            searchPlaceholder="Search contacts…"
            emptyMessage="No contacts for this account."
          />
        )
      case "ownerBudgetLimit":
        return value(
          <InlineTextField
            value={container?.ownerBudgetLimit ?? ""}
            display={container?.ownerBudgetLimit == null ? "Not set" : formatMoney(container.ownerBudgetLimit, currency)}
            editable={fieldCanEdit}
            type="number"
            label="opportunity owner budget limit"
            emptyText="Not set"
            onSave={(next) => fieldContainerSave({ ownerBudgetLimit: next || null })}
          />
        )
      case "oppEstimatedBudget":
        return value(
          <InlineTextField
            value={container?.estimatedBudget ?? ""}
            display={container?.estimatedBudget == null ? "Not set" : formatMoney(container.estimatedBudget, currency)}
            editable={fieldCanEdit}
            type="number"
            label="project budget"
            emptyText="Not set"
            onSave={(next) => fieldContainerSave({ estimatedBudget: next || null })}
          />
        )
      case "oppEstimatedCloseDate":
        return value(
          <InlineTextField
            value={container?.estimatedCloseDate ?? ""}
            display={formatDate(container?.estimatedCloseDate)}
            editable={fieldCanEdit}
            type="date"
            label="estimated funnel close date"
            onSave={(next) => fieldContainerSave({ estimatedCloseDate: next || null })}
          />
        )
      case "procurementStage": {
        const procOptions = procurementStageOptions(procurementStage)
        const procItems = [
          { value: "__none__", label: "—" },
          ...procOptions.map((opt) => ({ value: opt, label: opt })),
        ]
        return value(
          <InlineSelectField
            value={procurementStage ?? "__none__"}
            display={procurementStage || undefined}
            editable={fieldCanEdit}
            label="Procurement Process Stage"
            options={procItems}
            placeholder="Select stage"
            onSave={(next) => fieldSave({ procurementStage: next === "__none__" ? null : next })}
          />
        )
      }
      case "negotiationDone":
        return value(
          fieldCanEdit ? (
            <Switch
              checked={negotiationDone}
              onCheckedChange={(next) => { void fieldSave({ negotiationDone: next }) }}
            />
          ) : negotiationDone ? (
            "Yes"
          ) : (
            "No"
          )
        )
      case "negotiationDate":
        return value(
          <InlineTextField
            value={negotiationDate ?? ""}
            display={formatDate(negotiationDate)}
            editable={fieldCanEdit}
            type="date"
            label="negotiation date"
            onSave={(next) => fieldSave({ negotiationDate: next || null })}
          />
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
                <InlineSelectField
                  value={expectedInvoiceMonth ?? "__none__"}
                  display={expectedInvoiceMonth || "Month"}
                  label="Expected invoice month"
                  options={monthItems}
                  className="w-[8.5rem]"
                  onSave={(next) =>
                    fieldSave({ expectedInvoiceMonth: next === "__none__" ? null : next })
                  }
                />
                <InlineSelectField
                  value={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "__none__"}
                  display={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "Year"}
                  label="Expected invoice year"
                  options={yearItems}
                  className="w-[5.5rem]"
                  onSave={(next) =>
                    fieldSave({ expectedInvoiceYear: next === "__none__" ? null : Number(next) })
                  }
                />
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
          <InlineTextField
            value={projectYear == null ? "" : String(projectYear)}
            editable={fieldCanEdit}
            type="number"
            step="1"
            label="project / license year"
            onSave={(next) => fieldSave({ projectYear: next ? Number(next) : null })}
          />
        )
      case "awardDate":
        return value(
          <InlineTextField
            value={awardDate ?? ""}
            display={formatDate(awardDate)}
            editable={fieldCanEdit}
            type="date"
            label="award date"
            onSave={(next) => fieldSave({ awardDate: next || null })}
          />
        )
      case "purchaseOrderNumber":
        return value(
          <InlineTextField
            value={purchaseOrderNumber ?? ""}
            editable={fieldCanEdit}
            label="purchase order number"
            onSave={(next) => fieldSave({ purchaseOrderNumber: next || null })}
          />
        )
      case "contract":
        return value(
          <InlineTextField
            value={contract ?? ""}
            editable={fieldCanEdit}
            label="contract"
            onSave={(next) => fieldSave({ contract: next || null })}
          />
        )
      default: {
        const custom = customFieldByKey.get(key)
        if (!custom) return value("—")
        return value(
          <CustomFieldValue
            def={custom}
            value={customValues[key] ?? ""}
            canEdit={fieldCanEdit}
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
    <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left column — decluttered deal overview */}
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="funnel"
            eyebrow="Deal Overview"
            actions={
              <RecordHeaderActions
                canEdit={props.canEdit}
                saving={pendingSaves > 0}
                voidTarget={props.canEdit ? { type: "funnel", id: funnelId } : undefined}
              />
            }
          />
          <CardContent className="grid gap-3 text-sm">
            <FieldRow label="End customer">
              <div
                className="flex flex-col items-start gap-0.5 text-left"
                title="End customer is managed on the parent Opportunity"
              >
                {accountName ? (
                  <span className="font-medium">
                    <RecordReference href={`/accounts/${accountId}`} label={accountName} available={canOpenRecord(props.links, "account", accountId)} />
                  </span>
                ) : (
                  "—"
                )}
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
              <InlineComboboxField
                value={personId ?? ""}
                editable={canDirectEdit}
                label="contact"
                hasLink={Boolean(personId && personName)}
                display={
                  personId && personName ? (
                    <RecordReference href={`/persons/${personId}`} label={personName} available={canOpenRecord(props.links, "person", personId)} />
                  ) : (
                    personName ?? undefined
                  )
                }
                options={[{ value: "", label: "None" }, ...contactOptions]}
                onSave={(next) => saveFieldDirect({ primaryPersonId: next || null })}
                placeholder="—"
                searchPlaceholder="Search contacts…"
                emptyMessage="No contacts for this account."
              />
            </FieldRow>
            <FieldRow label="Project nature(s)">
              <InlineChoiceChipsField
                values={projectNatureCodes}
                options={projectNatureCatalog}
                editable={canDirectEdit}
                label="project nature"
                emptyText={projectNatureName ?? "—"}
                emptyCatalogMessage="No project natures configured. Add them in Settings."
                onSave={(next) => saveFieldDirect({ projectNatures: next })}
              />
            </FieldRow>

            <Separator />

            <FieldRow label="Project code">{props.canEdit || props.canEnterProjectCode ? <FunnelProjectCodeEditor funnelId={funnelId} code={props.projectCode || props.crmProjectCode}/> : <ProjectCodeLink code={props.projectCode || props.crmProjectCode} />}</FieldRow>
            {props.crossDealProjectCode && props.crossDealProjectCode !== (props.projectCode || props.crmProjectCode) ? <FieldRow label="Cross-deal reference"><ProjectCodeLink code={props.crossDealProjectCode} /></FieldRow> : null}
            {canDirectEdit ? (
              <FieldRow label="Currency">
                {!currencyLocked ? (
                  <InlineComboboxField
                    value={currency}
                    label="currency"
                    options={currencyOptions}
                    onSave={async (next) => {
                      const res = await saveFieldDirect({ currency: next })
                      if (res.ok) router.refresh()
                      return res
                    }}
                    searchPlaceholder="Search currencies…"
                  />
                ) : (
                  <span title="Locked while an approved or won quotation exists.">{currency}</span>
                )}
              </FieldRow>
            ) : null}

            {/* Forecast estimate (BOM total is shown in the top KPI strip). */}
            <FieldRow label="Estimated value (excl. tax)">
              <InlineTextField
                value={estimatedAmount ?? ""}
                display={
                  <span className="font-semibold tabular-nums">
                    {estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
                  </span>
                }
                editable={canDirectEdit}
                type="number"
                label="estimated amount"
                onSave={(next) => saveFieldDirect({ estimatedAmount: next || null })}
              />
            </FieldRow>

            <FieldRow label="Expected close">
              <InlineTextField
                value={expectedCloseDate ?? ""}
                display={formatDate(expectedCloseDate)}
                editable={canDirectEdit}
                type="date"
                label="close date"
                onSave={(next) => saveFieldDirect({ expectedCloseDate: next || null })}
              />
            </FieldRow>
            <FieldRow label="Description">
              <InlineTextField
                value={description ?? ""}
                editable={canDirectEdit}
                multiline
                label="description"
                placeholder="Add description"
                onSave={(next) => saveFieldDirect({ description: next || null })}
              />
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
                  <span className="flex items-center gap-1.5 text-xs font-normal tabular-nums text-muted-foreground">
                    {hasMissingProcurement ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-warning"
                        title="Required for next stage"
                        aria-label="Required for next stage"
                      />
                    ) : null}
                    {procurementFilledCount}/4
                  </span>
                ) : null}
              </button>
              {showProcurement ? (
                <>
            <FieldRow label="Procurement Process Stage">
              <InlineSelectField
                value={procurementStage ?? "__none__"}
                display={procurementStage || undefined}
                editable={canDirectEdit}
                label="Procurement Process Stage"
                options={[
                  { value: "__none__", label: "—" },
                  ...procOptions.map((opt) => ({ value: opt, label: opt })),
                ]}
                placeholder="—"
                onSave={(next) =>
                  saveFieldDirect({ procurementStage: next === "__none__" ? null : next })
                }
              />
            </FieldRow>
            <FieldRow label="Negotiation Done?">
              {canDirectEdit ? (
                <Switch
                  checked={negotiationDone}
                  onCheckedChange={(v) => { void saveFieldDirect({ negotiationDone: v }) }}
                />
              ) : negotiationDone ? (
                "Yes"
              ) : (
                "No"
              )}
            </FieldRow>
            <FieldRow label="Negotiation Date">
              <InlineTextField
                value={negotiationDate ?? ""}
                display={formatDate(negotiationDate)}
                editable={canDirectEdit}
                type="date"
                label="negotiation date"
                onSave={(next) => saveFieldDirect({ negotiationDate: next || null })}
              />
            </FieldRow>
            <FieldRow label={milestones.length ? "Invoice plan" : "Expected Invoice"}>
              {milestones.length ? <button type="button" className="link text-left" onClick={()=>setTab("milestones")}>{milestones.length} payment milestones — view periods</button> : (
                canDirectEdit ? (
                  <div className="flex flex-nowrap items-center gap-1.5">
                    <InlineSelectField
                      value={expectedInvoiceMonth ?? "__none__"}
                      display={expectedInvoiceMonth || "Month"}
                      label="Expected invoice month"
                      options={[{ value: "__none__", label: "Month" }, ...INVOICE_MONTHS]}
                      className="w-auto min-w-0"
                      onSave={(next) =>
                        saveFieldDirect({ expectedInvoiceMonth: next === "__none__" ? null : next })
                      }
                    />
                    <InlineSelectField
                      value={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "__none__"}
                      display={expectedInvoiceYear != null ? String(expectedInvoiceYear) : "Year"}
                      label="Expected invoice year"
                      options={[
                        { value: "__none__", label: "Year" },
                        ...yearOpts.map((y) => ({ value: y, label: y })),
                      ]}
                      className="w-auto min-w-0"
                      onSave={(next) =>
                        saveFieldDirect({
                          expectedInvoiceYear: next === "__none__" ? null : Number(next),
                        })
                      }
                    />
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
                  <span className="flex items-center gap-1.5 text-xs font-normal tabular-nums text-muted-foreground">
                    {hasMissingAward ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-warning"
                        title="Required for next stage"
                        aria-label="Required for next stage"
                      />
                    ) : null}
                    {awardFilledCount}/4
                  </span>
                ) : null}
              </button>
              {showAward ? (
                <>
                  <FieldRow label="Award Date">
                    <InlineTextField
                      value={awardDate ?? ""}
                      display={formatDate(awardDate)}
                      editable={canDirectEdit}
                      type="date"
                      label="award date"
                      onSave={(next) => saveFieldDirect({ awardDate: next || null })}
                    />
                  </FieldRow>
                  <FieldRow label="Purchase Order Number">
                    <InlineTextField
                      value={purchaseOrderNumber ?? ""}
                      editable={canDirectEdit}
                      label="purchase order number"
                      onSave={(next) => saveFieldDirect({ purchaseOrderNumber: next || null })}
                    />
                  </FieldRow>
                  <FieldRow label="Contract">
                    <InlineTextField
                      value={contract ?? ""}
                      editable={canDirectEdit}
                      label="contract"
                      onSave={(next) => saveFieldDirect({ contract: next || null })}
                    />
                  </FieldRow>
                  <FieldRow label="Project / License Year">
                    <InlineTextField
                      value={projectYear == null ? "" : String(projectYear)}
                      editable={canDirectEdit}
                      type="number"
                      step="1"
                      label="project / license year"
                      onSave={(next) => saveFieldDirect({ projectYear: next ? Number(next) : null })}
                    />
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
                          canEdit={canDirectEdit}
                          onSave={(next) =>
                            saveFieldDirect({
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
          <CardContent className="grid gap-3.5 py-4">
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
            {activeReadinessStage && (stageRequirements.length > 0 || isInspectingOther) ? (() => {
              const nonFieldMissing = missingRequirements.filter(
                (req) => req.key === "quote" || (req.key === "expectedInvoice" && milestones.length > 0)
              )
              const hasMissingQuote = nonFieldMissing.some((r) => r.key === "quote")
              const needsBom = hasMissingQuote && products.length === 0
              const missingSummaryParts = [
                missingFieldRequirements.length > 0
                  ? `${missingFieldRequirements.length} field${missingFieldRequirements.length === 1 ? "" : "s"}`
                  : null,
                hasMissingQuote ? (needsBom ? "BOM" : "quotation") : null,
                nonFieldMissing.some((r) => r.key === "expectedInvoice") ? "invoice plan" : null,
              ].filter(Boolean)
              const readyCount = stageRequirements.length - missingRequirements.length
              const tickItems = stageRequirements.slice(0, 10)
              return (
              <div className="grid gap-3 border-t pt-3" data-stage-readiness>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                    <span className="truncate font-medium text-foreground">
                      {isInspectingOther
                        ? activeReadinessStage.kind === "WON"
                          ? `${activeReadinessStage.name} criteria`
                          : activeReadinessStage.name
                        : missingRequirements.length === 0
                          ? `Ready for ${activeReadinessStage.name}`
                          : `Next: ${activeReadinessStage.name}`}
                    </span>
                    {stageRequirements.length > 0 ? (
                      <span
                        className="inline-flex items-center gap-1"
                        aria-label={`${readyCount} of ${stageRequirements.length} ready`}
                      >
                        {tickItems.map((req) => (
                          <span
                            key={req.key}
                            title={req.label}
                            className={cn(
                              "h-1.5 w-3.5 rounded-full",
                              req.ok ? "bg-success" : "bg-warning/75"
                            )}
                          />
                        ))}
                        <span className="ml-1 tabular-nums text-muted-foreground">
                          {readyCount}/{stageRequirements.length}
                        </span>
                      </span>
                    ) : null}
                    {isInspectingPassed ? (
                      <span className="text-muted-foreground">· Passed</span>
                    ) : stageRequirements.length > 0 ? (
                      missingRequirements.length === 0 ? (
                        isInspectingOther ? <span className="text-muted-foreground">· All met</span> : null
                      ) : (
                        <span className="truncate text-muted-foreground">
                          · {missingSummaryParts.join(" & ")}
                        </span>
                      )
                    ) : (
                      <span className="text-muted-foreground">· No criteria</span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {missingFieldRequirements.length > 0 && canDirectEdit ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setQuickFillOpen((open) => !open)}
                      >
                        {quickFillOpen
                          ? "Hide"
                          : `Complete missing (${missingFieldRequirements.length})`}
                      </Button>
                    ) : !isInspectingOther && hasMissingQuote ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => jumpToRequirement("quote")}
                      >
                        {needsBom ? "Open BOM" : "Open Quotations"}
                      </Button>
                    ) : !isInspectingOther && nonFieldMissing.some((r) => r.key === "expectedInvoice") ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => jumpToRequirement("expectedInvoice")}
                      >
                        Open milestones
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
                        Done
                      </Button>
                    ) : null}
                  </div>
                </div>

                {stageRequirements.length > 0 && (isInspectingOther || quickFillOpen) ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(isInspectingOther ? stageRequirements : missingRequirements).map((req) =>
                      req.ok ? (
                        <button
                          key={req.key}
                          type="button"
                          onClick={() => jumpToRequirement(req.key)}
                          title="Open field section"
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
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
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-foreground transition-colors hover:bg-muted/60"
                          title={
                            req.key === "quote"
                              ? quoteChipTitle
                              : "Click to complete this field"
                          }
                        >
                          <CircleAlert className="size-3.5 shrink-0 text-warning" />
                          {req.key === "quote" ? quoteChipLabel : req.label}
                        </button>
                      )
                    )}
                  </div>
                ) : null}

                {quickFillOpen && (isInspectingOther ? stageRequirements : missingFieldRequirements).length > 0 ? (
                  <div className="grid gap-3 border-t pt-3">
                    {(isInspectingOther ? stageRequirements : missingFieldRequirements).map((requirement) => (
                      <React.Fragment key={requirement.key}>
                        {stageField(requirement.key, requirement.label)}
                      </React.Fragment>
                    ))}
                  </div>
                ) : null}
              </div>
              )
            })() : null}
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
                    contactOptions={contactOptions}
                    canEdit={canDirectEdit}
                    onSave={(patch) => saveContainerFieldDirect(patch)}
                  />
                </TabsContent>
              ) : null}

              {availableTabs.includes("contract") ? (
                <TabsContent value="contract" className="mt-4">
                  <ContractPanel
                    funnelId={funnelId}
                    years={contractYears}
                    currency={currency}
                    canManage={props.canEdit}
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
    </div>
  </>
  )
}

/** A tenant custom field's value, inline-editable per its configured type. */
function CustomFieldValue({
  def,
  value,
  canEdit,
  onSave,
}: {
  def: CustomFunnelField
  value: string
  canEdit: boolean
  onSave: (next: string) => Promise<unknown> | void
}) {
  if (!canEdit) return formatCustomFieldValue(def, value)

  if (def.type === "checkbox") {
    return (
      <Switch
        checked={value === "true"}
        onCheckedChange={(c) => { void onSave(c ? "true" : "false") }}
      />
    )
  }
  if (def.type === "select") {
    return (
      <InlineComboboxField
        value={value}
        label={def.label}
        options={(def.options ?? []).map((o) => ({ value: o, label: o }))}
        onSave={onSave}
        placeholder="—"
      />
    )
  }
  return (
    <InlineTextField
      value={value}
      type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"}
      label={def.label}
      onSave={onSave}
    />
  )
}
