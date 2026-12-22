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
import { CheckCircle2, ChevronDown, CircleAlert, CopyPlus, Plus } from "lucide-react"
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

  const editor = useRecordEditor({
    initial: { funnel: effectiveFunnel, patch: {} as Partial<OpportunityInput>, containerPatch: {} as Partial<OpportunityContainerUpdateInput> },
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
  } = editor.record.funnel
  const canEdit = props.canEdit && editor.editing && !editor.saving
  const canDirectEdit = props.canEdit && !editor.saving

  function saveField(patch: Partial<OpportunityInput>) {
    editor.stage({
      funnel: applyFunnelPatch(editor.record.funnel, patch),
      patch: { ...editor.record.patch, ...patch },
    })
  }
  function saveContainerField(patch: Partial<OpportunityContainerUpdateInput>) {
    editor.stage({
      funnel: applyFunnelPatch(editor.record.funnel, {}, patch),
      containerPatch: { ...editor.record.containerPatch, ...patch },
    })
  }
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
    if (editor.editing) {
      saveField(patch)
      return Promise.resolve({ ok: true })
    }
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
    if (editor.editing) {
      saveContainerField(patch)
      return Promise.resolve({ ok: true })
    }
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

  // Single-select (radio-style): picking a pill replaces the selection;
  // clicking the selected pill clears it.
  function toggleNature(code: string) {
    saveField({ projectNatures: projectNatureCodes.includes(code) ? [] : [code] })
  }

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
              onChange={(next) => fieldSave({ estimatedAmount: next || null })}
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
              onChange={(next) => fieldSave({ expectedCloseDate: next || null })}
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
              onChange={(next) => fieldSave({ vision: next || null })}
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
              onChange={(next) => fieldSave({ pain: next || null })}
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
              onChange={(next) => fieldSave({ value: next || null })}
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
              onChange={(next) => fieldSave({ control: next || null })}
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
              onChange={(next) =>
                fieldContainerSave({ powerSponsorBudgetLimit: next || null })
              }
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
              onChange={(next) => fieldContainerSave({ ownerBudgetLimit: next || null })}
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
              onChange={(next) => fieldContainerSave({ estimatedBudget: next || null })}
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
              onChange={(next) =>
                fieldContainerSave({ estimatedCloseDate: next || null })
              }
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
              onChange={(next) => fieldSave({ negotiationDate: next || null })}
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
              onChange={(next) => fieldSave({ projectYear: next ? Number(next) : null })}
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
              onChange={(next) => fieldSave({ awardDate: next || null })}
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
              onChange={(next) => fieldSave({ purchaseOrderNumber: next || null })}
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
              onChange={(next) => fieldSave({ contract: next || null })}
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
          <DetailCardHeader
            kind="funnel"
            eyebrow="Deal Overview"
            actions={
              <div className="flex items-center gap-2">
                {pendingSaves > 0 && !editor.editing ? (
                  <span className="text-xs text-muted-foreground" aria-live="polite">
                    Saving…
                  </span>
                ) : null}
                <RecordHeaderActions canEdit={props.canEdit} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={props.canEdit ? { type: "funnel", id: funnelId } : undefined} />
              </div>
            }
          />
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
                  onChange={(next) => saveFieldDirect({ negotiationDate: next || null })}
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
                        onChange={(next) => saveFieldDirect({ awardDate: next || null })}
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
                        onChange={(next) => saveFieldDirect({ purchaseOrderNumber: next || null })}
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
                        onChange={(next) => saveFieldDirect({ contract: next || null })}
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
                        onChange={(next) => saveFieldDirect({ projectYear: next ? Number(next) : null })}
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
  onSave: (next: string) => Promise<unknown> | void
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
