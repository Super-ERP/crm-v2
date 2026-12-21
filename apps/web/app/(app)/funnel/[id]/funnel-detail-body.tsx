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
import { ChevronDown, CopyPlus, PencilIcon, Plus } from "lucide-react"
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
import { canSetQuotationPrimary, isPrimaryEligibleStatus } from "@/lib/quotation-primary"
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
import { InlineValue } from "@/components/inline-value"
import { InlineCombobox } from "@/components/inline-combobox"
import { formatDate, formatMoney } from "@/lib/format"
import { partyShare, deriveOriginRecognizedAmount } from "@/lib/interco-share"
import type { Option, ProductOption } from "@/lib/lookups"
import {
  formatCustomFieldValue,
  groupCustomFields,
  requirementsFromKeys,
  type StageGate,
  type CustomFunnelField,
} from "@/lib/stage-gate"
import { StagePath } from "../stage-path"
import { CostsPanel } from "./costs-panel"
import { ContractPanel } from "./contract-panel"
import { IntercompanyDialog } from "../intercompany-dialog"
import {
  MilestonesPanel,
  type MilestoneItemBase,
} from "@/components/milestones-panel"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { FunnelProductsPanel } from "@/components/funnel-products-panel"
import { realisationKindLabel } from "@/lib/quotation-won"
import { updateOpportunity, saveFunnelProductsAction, setFunnelDealScopeModeAction } from "../actions"
import {
  type OpportunityContainerUpdateInput,
} from "@/app/(app)/opportunities/actions"
import {
  createQuotationRevision,
  setPrimaryQuotation,
} from "@/app/(app)/quotations/actions"
import { showActionError } from "@/lib/show-action-error"
import type {
  OpportunityDetail,
  OpportunityProjectRow,
  OpportunityProductRow,
  OpportunityInput,
} from "../actions"
import type { DealCostRow } from "../cost-actions"
import type { ContractYearRow } from "../contract-actions"
import {
  createFunnelMilestone,
  updateFunnelMilestone,
  reorderFunnelMilestones,
  splitFunnelMilestones,
  type PaymentMilestoneRow,
} from "@/app/(app)/payment-milestones/actions"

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
  workflowActions?: React.ReactNode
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
  /** Quoted amount (from the primary quotation). */
  quotedAmount: string | null
  /** Estimated Funnel Amount (manual) — drives the forecast. */
  estimatedAmount: string | null
  recognizedPercent: string | null
  currency: string
  /** Tenant currency picklist, for the inline Currency picker. */
  currencies: string[]
  /** A primary quotation locks the currency (its currency is frozen at send). */
  primaryQuotationId: string | null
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
  productAccountFamily?: { id: string; name: string; label?: string }[]
  primaryQuoteNet?: string | null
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
  /** Gates the milestones panel's add/edit/reorder affordances. */
  milestoneValueCeiling: string | null
  milestoneEligible: boolean
  dealScopeMode?: "synced" | "independent"
  canViewMilestones?: boolean
  canManageMilestones: boolean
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
    primaryQuotationId,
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
    stageName,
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
    canManageMilestones,
  } = editor.record.funnel
  const dealScopeMode = props.dealScopeMode ?? "synced"
  const canEdit = props.canEdit && editor.editing && !editor.saving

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
  const currencyLocked = !!primaryQuotationId
  const currencyOptions = React.useMemo(
    () => currencies.map((c) => ({ value: c, label: c })),
    [currencies]
  )

  // Single-select (radio-style): picking a pill replaces the selection;
  // clicking the selected pill clears it.
  function toggleNature(code: string) {
    saveField({ projectNatures: projectNatureCodes.includes(code) ? [] : [code] })
  }

  const availableTabs = funnelRecordTabs({ milestoneVisible: props.canViewMilestones ?? true, projectsEnabled, financeEnabled, contractEnabled: SHOW_CONTRACT })
  const [tab, setTab] = useRecordTab<string>("products", availableTabs)
  const procurementFilledCount = [
    Boolean(procurementStage),
    negotiationDone,
    Boolean(negotiationDate),
    Boolean(expectedInvoiceMonth || expectedInvoiceYear || milestones.length),
  ].filter(Boolean).length
  const [procurementOpen, setProcurementOpen] = React.useState(
    () => stageKind === "WON" || Number(stageProbability) >= 75 || procurementFilledCount > 0
  )
  const showProcurement = procurementOpen || editor.editing
  const revalidate = `/funnel/${funnelId}`

  // Recognized Amount = deal value × Recognized % (the tenant's cut). Once a
  // primary quotation exists its net IS the deal's real value, so the quoted
  // amount becomes the basis; before any quote, the rep's estimate is all we
  // have. The label states which basis applied.
  // "Primary quotation net" must be the quotation's own net, not the stored deal value.
  const quoteNetShown =
    dealScopeMode !== "independent" && primaryQuotationId ? (props.primaryQuoteNet ?? quotedAmount) : quotedAmount
  const recognizedBasis = quotedAmount ?? estimatedAmount
  const recognizedBasisLabel = quotedAmount ? "quoted" : "estimated"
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

  const [pendingPrimaryQuote, setPendingPrimaryQuote] = React.useState<
    (typeof quotations)[number] | null
  >(null)
  const [settingPrimary, setSettingPrimary] = React.useState(false)

  async function confirmSetPrimaryQuote(quote: (typeof quotations)[number]) {
    setSettingPrimary(true)
    const res = await setPrimaryQuotation(quote.id)
    setSettingPrimary(false)
    setPendingPrimaryQuote(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    const previousId = res.data.previousPrimaryId
    toast.success(`Set ${quote.quoteNumber} as primary quotation`, {
      description: "Funnel quoted value and BOM synced.",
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
                router.refresh()
              },
            },
          }
        : {}),
    })
    router.refresh()
  }

  const quoteColumns = React.useMemo<ColumnDef<(typeof quotations)[number]>[]>(
    () => [
      {
        accessorKey: "quoteNumber",
        header: ({ column }) => <SortableHeader column={column} title="Number" />,
        cell: ({ row }) => {
          const showSetPrimary = canSetQuotationPrimary(
            row.original,
            props.canUpdateQuote ?? false,
            {
              funnelCurrency: currency,
              funnelStatus: status,
            }
          )
          return (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/quotations/${row.original.id}`}
                className="font-medium link"
              >
                {row.original.quoteNumber}
              </Link>
              {row.original.isPrimary ? (
                <Badge variant="outline">Primary</Badge>
              ) : null}
              {showSetPrimary ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={settingPrimary}
                  onClick={() => setPendingPrimaryQuote(row.original)}
                >
                  Set as primary
                </Button>
              ) : null}
              {canCreateQuote &&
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
    [canCreateQuote, currency, props.canUpdateQuote, router, setPendingPrimaryQuote, settingPrimary, status]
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

  const milestoneValueCeiling = props.milestoneValueCeiling

  const [viewStage, setViewStage] = React.useState({
    sourceStageId: currentStageId,
    stageId: currentStageId,
  })
  const viewStageId =
    viewStage.sourceStageId === currentStageId
      ? viewStage.stageId
      : currentStageId
  const selectedStage = stages.find((stage) => stage.id === viewStageId)
  const stageRequirements = requirementsFromKeys(selectedStage?.requiredFields, gate)
  const customFieldByKey = new Map(customFieldDefs.map((field) => [field.key, field]))
  const powerSponsor = persons.find(
    (person) => person.id === container?.powerSponsorContactId
  )
  const ownerContact = persons.find(
    (person) => person.id === container?.ownerContactId
  )

  function stageField(key: string, label: string): React.ReactNode {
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
          canEdit ? (
            <InlineValue
              value={estimatedAmount ?? ""}
              display={estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
              formatDraft={(next) => formatMoney(next || "0", currency)}
              type="number"
              title="Click to edit estimated funnel amount"
              onSave={(next) => saveField({ estimatedAmount: next || null })}
            />
          ) : estimatedAmount ? (
            formatMoney(estimatedAmount, currency)
          ) : (
            "—"
          )
        )
      case "closeDate":
        return value(
          canEdit ? (
            <InlineValue
              value={expectedCloseDate ?? ""}
              display={formatDate(expectedCloseDate)}
              formatDraft={(next) => (next ? formatDate(next) : "—")}
              type="date"
              title="Click to edit expected close date"
              onSave={(next) => saveField({ expectedCloseDate: next || null })}
            />
          ) : (
            formatDate(expectedCloseDate)
          )
        )
      case "contact":
        return value(
          canEdit ? (
            <InlineCombobox
              value={personId ?? ""}
              display={personName ?? "—"}
              options={contactOptions}
              onSave={(next) => saveField({ primaryPersonId: next || null })}
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
              title="Click to change primary contact"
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
          canEdit ? (
            <InlineValue
              value={container?.vision ?? ""}
              display={container?.vision || "—"}
              title="Click to edit vision"
              onSave={(next) => saveField({ vision: next || null })}
            />
          ) : (
            container?.vision || "—"
          )
        )
      case "objective":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.pain ?? ""}
              display={container?.pain || "—"}
              title="Click to edit objective"
              onSave={(next) => saveField({ pain: next || null })}
            />
          ) : (
            container?.pain || "—"
          )
        )
      case "value":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.value ?? ""}
              display={container?.value || "—"}
              title="Click to edit value"
              onSave={(next) => saveField({ value: next || null })}
            />
          ) : (
            container?.value || "—"
          )
        )
      case "control":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.control ?? ""}
              display={container?.control || "—"}
              title="Click to edit control"
              onSave={(next) => saveField({ control: next || null })}
            />
          ) : (
            container?.control || "—"
          )
        )
      case "powerSponsorContact":
        return value(
          canEdit ? (
            <InlineCombobox
              value={container?.powerSponsorContactId ?? ""}
              display={powerSponsor?.name ?? "—"}
              options={contactOptions}
              onSave={(next) =>
                saveContainerField({ powerSponsorContactId: next || null })
              }
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
              title="Click to change power sponsor contact"
            />
          ) : (
            powerSponsor
              ? <RecordReference href={`/persons/${powerSponsor.id}`} label={powerSponsor.name} available={canOpenRecord(props.links, "person", powerSponsor.id)} />
              : "—"
          )
        )
      case "powerSponsorBudgetLimit":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.powerSponsorBudgetLimit ?? ""}
              display={(container?.powerSponsorBudgetLimit == null ? "Not set" : formatMoney(container.powerSponsorBudgetLimit, currency))}
              formatDraft={(next) => formatMoney(next || "0", currency)}
              type="number"
              title="Click to edit power sponsor budget limit"
              onSave={(next) =>
                saveContainerField({ powerSponsorBudgetLimit: next || null })
              }
            />
          ) : (
            (container?.powerSponsorBudgetLimit == null ? "Not set" : formatMoney(container.powerSponsorBudgetLimit, currency))
          )
        )
      case "ownerContact":
        return value(
          canEdit ? (
            <InlineCombobox
              value={container?.ownerContactId ?? ""}
              display={ownerContact?.name ?? "—"}
              options={contactOptions}
              onSave={(next) =>
                saveContainerField({ ownerContactId: next || null })
              }
              placeholder="Optional"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
              title="Click to change opportunity owner contact"
            />
          ) : (
            ownerContact?.name ?? "—"
          )
        )
      case "ownerBudgetLimit":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.ownerBudgetLimit ?? ""}
              display={(container?.ownerBudgetLimit == null ? "Not set" : formatMoney(container.ownerBudgetLimit, currency))}
              formatDraft={(next) => formatMoney(next || "0", currency)}
              type="number"
              title="Click to edit opportunity owner budget limit"
              onSave={(next) => saveContainerField({ ownerBudgetLimit: next || null })}
            />
          ) : (
            (container?.ownerBudgetLimit == null ? "Not set" : formatMoney(container.ownerBudgetLimit, currency))
          )
        )
      case "oppEstimatedBudget":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.estimatedBudget ?? ""}
              display={(container?.estimatedBudget == null ? "Not set" : formatMoney(container.estimatedBudget, currency))}
              formatDraft={(next) => formatMoney(next || "0", currency)}
              type="number"
              title="Click to edit project budget"
              onSave={(next) => saveContainerField({ estimatedBudget: next || null })}
            />
          ) : (
            (container?.estimatedBudget == null ? "Not set" : formatMoney(container.estimatedBudget, currency))
          )
        )
      case "oppEstimatedCloseDate":
        return value(
          canEdit ? (
            <InlineValue
              value={container?.estimatedCloseDate ?? ""}
              display={formatDate(container?.estimatedCloseDate)}
              formatDraft={(next) => (next ? formatDate(next) : "—")}
              type="date"
              title="Click to edit estimated funnel close date"
              onSave={(next) =>
                saveContainerField({ estimatedCloseDate: next || null })
              }
            />
          ) : (
            formatDate(container?.estimatedCloseDate)
          )
        )
      case "procurementStage": {
        const procOptions = procurementStageOptions(procurementStage)
        return value(
          canEdit ? (
            <Select
              value={procurementStage ?? "__none__"}
              onValueChange={(next) =>
                saveField({ procurementStage: !next || next === "__none__" ? null : next })
              }
            >
              <SelectTrigger aria-label="Procurement Process Stage" className="h-8 w-full max-w-[14rem]">
                <SelectValue placeholder="Select stage" />
              </SelectTrigger>
              <SelectContent>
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
          )
        )
      }
      case "negotiationDone":
        return value(
          canEdit ? (
            <Switch
              checked={negotiationDone}
              onCheckedChange={(next) => saveField({ negotiationDone: next })}
            />
          ) : negotiationDone ? (
            "Yes"
          ) : (
            "No"
          )
        )
      case "negotiationDate":
        return value(
          canEdit ? (
            <InlineValue
              value={negotiationDate ?? ""}
              display={formatDate(negotiationDate)}
              type="date"
              title="Click to edit negotiation date"
              onSave={(next) => saveField({ negotiationDate: next || null })}
            />
          ) : formatDate(negotiationDate)
        )
      case "expectedInvoice": {
        if (milestones.length) return <FieldRow label="Invoice plan" inline><button type="button" className="link text-left" onClick={()=>setTab("milestones")}>{milestones.length} payment milestones — view invoice periods</button></FieldRow>
        const yearOpts = invoiceYearOptions(expectedInvoiceYear)
        return (
          <FieldRow label="Expected Invoice" inline>
            {canEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={expectedInvoiceMonth ?? "__none__"}
                  onValueChange={(next) =>
                    saveField({ expectedInvoiceMonth: !next || next === "__none__" ? null : next })
                  }
                >
                  <SelectTrigger aria-label="Expected invoice month" className="h-8 w-[9.5rem]">
                    <SelectValue placeholder="Month" />
                  </SelectTrigger>
                  <SelectContent>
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
                  onValueChange={(next) =>
                    saveField({
                      expectedInvoiceYear: !next || next === "__none__" ? null : Number(next),
                    })
                  }
                >
                  <SelectTrigger aria-label="Expected invoice year" className="h-8 w-[6.5rem]">
                    <SelectValue placeholder="Year" />
                  </SelectTrigger>
                  <SelectContent>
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
            )}
          </FieldRow>
        )
      }
      case "projectYear":
        return value(
          canEdit ? (
            <InlineValue
              value={projectYear == null ? "" : String(projectYear)}
              display={projectYear ?? "—"}
              type="number"
              title="Click to edit project / license year"
              onSave={(next) => saveField({ projectYear: next ? Number(next) : null })}
            />
          ) : projectYear ?? "—"
        )
      case "awardDate":
        return value(
          canEdit ? (
            <InlineValue
              value={awardDate ?? ""}
              display={formatDate(awardDate)}
              type="date"
              title="Click to edit award date"
              onSave={(next) => saveField({ awardDate: next || null })}
            />
          ) : formatDate(awardDate)
        )
      case "purchaseOrderNumber":
        return value(
          canEdit ? (
            <InlineValue
              value={purchaseOrderNumber ?? ""}
              display={purchaseOrderNumber || "—"}
              title="Click to edit purchase order number"
              onSave={(next) => saveField({ purchaseOrderNumber: next || null })}
            />
          ) : purchaseOrderNumber || "—"
        )
      case "contract":
        return value(
          canEdit ? (
            <InlineValue
              value={contract ?? ""}
              display={contract || "—"}
              title="Click to edit contract"
              onSave={(next) => saveField({ contract: next || null })}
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
            canEdit={canEdit}
            onSave={(next) =>
              saveField({ customFields: { ...customValues, [key]: next } })
            }
          />
        )
      }
    }
  }

  const bomTotalValue = (
    (products.length > 0
      ? products.reduce((sum, p) => sum + Math.round(Number(p.totalPrice || 0) * 100), 0)
      : Math.round(Number(quotedAmount ?? 0) * 100)) / 100
  ).toFixed(2)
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
      {/* Promoted 4-KPI financial summary strip (all amounts excl. tax) */}
      <div className="grid grid-cols-2 gap-3 rounded-lg border bg-card px-4 py-3 text-xs sm:grid-cols-4 lg:col-span-3">
        <div>
          <span className="block text-muted-foreground">BOM (excl. tax)</span>
          <strong className="mt-0.5 block text-base font-semibold text-foreground tabular-nums">
            {formatMoney(bomTotalValue, currency)}
          </strong>
        </div>
        <div>
          <span className="block text-muted-foreground">Realised (excl. tax)</span>
          <strong className="mt-0.5 block text-base font-semibold text-foreground tabular-nums">
            {formatMoney(realisedTotalValue, currency)}
          </strong>
        </div>
        <div>
          <span className="block text-muted-foreground">Not yet invoiced</span>
          <strong className="mt-0.5 block text-base font-semibold text-foreground tabular-nums">
            {formatMoney(uninvoicedTotalValue, currency)}
          </strong>
        </div>
        <div>
          <span className="block text-muted-foreground">Invoiced</span>
          <strong className="mt-0.5 block text-base font-semibold text-foreground tabular-nums">
            {formatMoney(invoicedTotalValue, currency)}
          </strong>
        </div>
      </div>

      {/* Left column — decluttered deal overview */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="funnel" eyebrow="Deal Overview" actions={<RecordHeaderActions canEdit={props.canEdit} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={props.canEdit ? { type: "funnel", id: funnelId } : undefined} />} />
          <CardContent key={editor.session} onChangeCapture={editor.markDirty} className="grid gap-3 text-sm">
            {canEdit ? (
              <FieldRow label="Deal name">
                <InlineValue
                  value={name}
                  display={name}
                  title="Click to edit name"
                  onSave={(next) => {
                    if (!next.trim()) return
                    return saveField({ name: next })
                  }}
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
                <InlineCombobox
                  value={personId ?? ""}
                  display={personName ?? "—"}
                  options={contactOptions}
                  onSave={(next) => saveField({ primaryPersonId: next || null })}
                  placeholder="Optional"
                  searchPlaceholder="Search contacts…"
                  emptyMessage="No contacts for this account."
                  title="Click to change contact"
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
                  <InlineCombobox
                    value={currency}
                    display={currency}
                    options={currencyOptions}
                    onSave={(next) => saveField({ currency: next })}
                    searchPlaceholder="Search currencies…"
                    title="Click to change currency"
                  />
                ) : (
                  <span title="Locked to the primary quotation's currency.">{currency}</span>
                )}
              </FieldRow>
            ) : null}

            {/* Value breakdown: estimated (forecast) vs quoted/BOM. */}
            <FieldRow label="Estimated value (excl. tax)">
              {canEdit ? (
                <InlineValue
                  value={estimatedAmount ?? ""}
                  display={estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
                  formatDraft={(v) => formatMoney(v || "0", currency)}
                  type="number"
                  title="Click to edit estimated amount"
                  onSave={(next) => saveField({ estimatedAmount: next || null })}
                  className="font-semibold tabular-nums"
                />
              ) : (
                <span className="font-semibold tabular-nums">
                  {estimatedAmount ? formatMoney(estimatedAmount, currency) : "—"}
                </span>
              )}
            </FieldRow>
            <FieldRow
              label={
                dealScopeMode === "independent"
                  ? "Contract amount (BOM, excl. tax)"
                  : primaryQuotationId
                    ? "Primary quotation net (excl. tax)"
                    : "Stored deal value (excl. tax)"
              }
            >
              {quoteNetShown ? (
                <span className="tabular-nums">
                  {formatMoney(quoteNetShown, currency)}
                  {quoteNumber ? (
                    <span className="ml-1 text-xs text-muted-foreground">
                      <Link href={`/quotations/${primaryQuotationId}`} className="link">from {quoteNumber}</Link>
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="text-muted-foreground">No quotation yet</span>
              )}
            </FieldRow>
            {financeEnabled ? (
              <FieldRow label="Our allocated share (excl. tax)">
                {canEdit && parties.length === 0 ? (
                  // Manual % override — recomputed from party shares (and thus
                  // locked here) once handling partners exist.
                  <InlineValue
                    value={recognizedPercent ?? ""}
                    display={
                      recognizedPercent ? (
                        <span className="tabular-nums">
                          {formatMoney(recognizedAmount, currency)}
                          <span className="ml-1 text-xs text-muted-foreground">
                            ({Number(recognizedPercent)}% of {recognizedBasisLabel})
                          </span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Set allocation %</span>
                      )
                    }
                    formatDraft={(v) => (v ? `${Number(v)}%` : "—")}
                    type="number"
                    title="Click to edit allocation %"
                    onSave={(next) => saveField({ recognizedPercent: next || null })}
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
                <InlineValue
                  value={expectedCloseDate ?? ""}
                  display={formatDate(expectedCloseDate)}
                  formatDraft={(v) => (v ? formatDate(v) : "—")}
                  type="date"
                  title="Click to edit close date"
                  onSave={(next) => saveField({ expectedCloseDate: next || null })}
                />
              ) : (
                formatDate(expectedCloseDate)
              )}
            </FieldRow>
            <FieldRow label="Description">
              {canEdit ? (
                <InlineValue
                  value={description ?? ""}
                  display={description || "Add description"}
                  title="Click to edit description"
                  onSave={(next) => saveField({ description: next || null })}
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
                  <span className="text-xs font-normal text-muted-foreground">
                    {procurementFilledCount}/4 filled
                  </span>
                ) : null}
              </button>
              {showProcurement ? (
                <>
            <FieldRow label="Procurement Process Stage">
              {canEdit ? (
                <Select
                  value={procurementStage ?? "__none__"}
                  onValueChange={(next) =>
                    saveField({ procurementStage: !next || next === "__none__" ? null : next })
                  }
                >
                  <SelectTrigger aria-label="Procurement Process Stage" className="h-8 w-full">
                    <SelectValue placeholder="Select stage" />
                  </SelectTrigger>
                  <SelectContent>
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
              {canEdit ? (
                <Switch
                  checked={negotiationDone}
                  onCheckedChange={(v) => saveField({ negotiationDone: v })}
                />
              ) : negotiationDone ? (
                "Yes"
              ) : (
                "No"
              )}
            </FieldRow>
            <FieldRow label="Negotiation Date">
              {canEdit ? (
                <InlineValue
                  value={negotiationDate ?? ""}
                  display={formatDate(negotiationDate)}
                  formatDraft={(v) => (v ? formatDate(v) : "—")}
                  type="date"
                  title="Click to edit negotiation date"
                  onSave={(next) => saveField({ negotiationDate: next || null })}
                />
              ) : (
                formatDate(negotiationDate)
              )}
            </FieldRow>
            <FieldRow label={milestones.length ? "Invoice plan" : "Expected Invoice"}>
              {milestones.length ? <button type="button" className="link text-left" onClick={()=>setTab("milestones")}>{milestones.length} payment milestones — view periods</button> : (
                canEdit ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={expectedInvoiceMonth ?? "__none__"}
                      onValueChange={(next) =>
                        saveField({ expectedInvoiceMonth: !next || next === "__none__" ? null : next })
                      }
                    >
                      <SelectTrigger aria-label="Expected invoice month" className="h-8 w-[8.5rem]">
                        <SelectValue placeholder="Month" />
                      </SelectTrigger>
                      <SelectContent>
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
                      onValueChange={(next) =>
                        saveField({
                          expectedInvoiceYear: !next || next === "__none__" ? null : Number(next),
                        })
                      }
                    >
                      <SelectTrigger aria-label="Expected invoice year" className="h-8 w-[6rem]">
                        <SelectValue placeholder="Year" />
                      </SelectTrigger>
                      <SelectContent>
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
        <Card>
          <CardContent key={editor.session} onChangeCapture={editor.markDirty} className="grid gap-4 pt-6">
            <StagePath
              currentStageId={currentStageId}
              stages={stages}
              onStageSelect={(stageId) =>
                setViewStage({ sourceStageId: currentStageId, stageId })
              }
            />
            <details open={editor.editing || viewStageId !== currentStageId} className="group border-t pt-3">
            <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Stage requirements · {selectedStage?.name ?? stageName} <span className="ml-1 font-normal text-muted-foreground">({stageRequirements.filter(req=>req.ok).length}/{stageRequirements.length} complete)</span></summary>
            <div className="mt-4 grid gap-3">
            {stageRequirements.length > 0 ? (
              <div className="grid gap-3">
                {stageRequirements.map((requirement) => (
                  <React.Fragment key={requirement.key}>
                    {stageField(requirement.key, requirement.label)}
                  </React.Fragment>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                No fields configured for this stage.
              </p>
            )}
            </div></details>
          </CardContent>
        </Card>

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
                    ) : undefined
                  }
                />
              </TabsContent>

              <TabsContent value="products" className="mt-4">
                <FunnelProductsPanel
                  key={`${dealScopeMode}-${products.map((p) => `${p.id}:${p.totalPrice}`).join(",")}`}
                  funnelId={funnelId}
                  initialRows={products}
                  links={props.links}
                  currency={currency}
                  canEdit={(props.canManageDealScope ?? props.canEdit) && status !== "lost"}
                  isWon={status === "won"}
                  primaryQuotationId={primaryQuotationId}
                  primaryQuoteNumber={quoteNumber}
                  primaryQuoteNet={props.primaryQuoteNet ?? null}
                  unitPriceTaxInclusive={dealScopeMode !== "independent" && !!quotations.find((q) => q.id === primaryQuotationId)?.taxInclusive}
                  dealScopeMode={dealScopeMode}
                  canToggleMode={(props.canManageDealScope ?? props.canEdit) && status !== "lost"}
                  canResyncPrimary={Boolean(
                    primaryQuotationId &&
                    isPrimaryEligibleStatus(quotations.find((q) => q.id === primaryQuotationId && !q.deletedAt)?.status)
                  )}
                  catalogProducts={props.catalogProducts ?? []}
                  projectNatures={props.projectNatureCatalog}
                  accountFamily={props.productAccountFamily ?? []}
                  onSave={async (id, rows, opts) => {
                    const res = await saveFunnelProductsAction(id, rows, opts)
                    if (res.ok) router.refresh()
                    return res
                  }}
                  onToggleMode={async (mode) => {
                    const res = await setFunnelDealScopeModeAction(funnelId, mode)
                    if (res.ok) router.refresh()
                    return res
                  }}
                />
              </TabsContent>

              {availableTabs.includes("milestones") ? <TabsContent value="milestones" className="mt-4 grid gap-4">
                {(() => {
                  const primaryQuote = primaryQuotationId
                    ? quotations.find((q) => q.id === primaryQuotationId && !q.deletedAt)
                    : undefined
                  const canEditPrimaryPlan = Boolean(primaryQuote && isPrimaryEligibleStatus(primaryQuote.status))
                  const eligiblePlanHref =
                    canEditPrimaryPlan && primaryQuotationId
                      ? `/quotations/${primaryQuotationId}?tab=milestones`
                      : undefined
                  return (
                    <>
                      {props.billingSchedule ? (
                        props.billingSchedule
                      ) : primaryQuotationId && quoteNumber ? (
                        <p className="text-sm text-muted-foreground">
                          Primary quotation:{" "}
                          <Link
                            className="link"
                            href={canEditPrimaryPlan ? `/quotations/${primaryQuotationId}?tab=milestones` : `/quotations/${primaryQuotationId}`}
                          >
                            {quoteNumber} — {canEditPrimaryPlan ? "view linked items and payment plan" : "view quotation"}
                          </Link>
                        </p>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          Approve and set a primary quotation in{" "}
                          <button type="button" className="link" onClick={() => setTab("quotations")}>
                            Quotations
                          </button>{" "}
                          to prepare the full payment schedule.
                        </p>
                      )}
                      {props.billingSchedule ? null : (
                        <MilestonesPanel
                          milestones={milestones as MilestoneItemBase[]}
                          planHref={eligiblePlanHref}
                          valueCeiling={milestoneValueCeiling}
                          valueCeilingLabel={
                            dealScopeMode === "independent"
                              ? "BOM total"
                              : primaryQuotationId
                                ? "Quotation net"
                                : "Funnel estimate"
                          }
                          currency={currency}
                          canEditPlan={canManageMilestones && canEditPrimaryPlan}
                          canManage={canManageMilestones && props.milestoneEligible}
                          onCreate={(values) =>
                            createFunnelMilestone({ funnelId, ...values })
                          }
                          onUpdate={(id, values) => updateFunnelMilestone(id, values)}
                          onReorder={(order) => reorderFunnelMilestones(funnelId, order)}
                          onSplit={(parts) => splitFunnelMilestones(funnelId, parts)}
                        />
                      )}
                    </>
                  )
                })()}
              </TabsContent> : null}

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
    </fieldset>
    <AlertDialog
      open={!!pendingPrimaryQuote}
      onOpenChange={(open) => {
        if (!open && !settingPrimary) setPendingPrimaryQuote(null)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pendingPrimaryQuote
              ? `Set ${pendingPrimaryQuote.quoteNumber} as primary quotation?`
              : "Set as primary quotation?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {primaryQuotationId
              ? "This will replace the current primary quotation on this Funnel, update the Funnel’s quoted value"
              : "This will set this quotation as the primary quotation on the Funnel, update the Funnel’s quoted value"}
            {pendingPrimaryQuote
              ? ` (${formatMoney(pendingPrimaryQuote.netValue, pendingPrimaryQuote.currency)} excl. tax)`
              : ""}
            , and sync the BOM to match its line items.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={settingPrimary}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={settingPrimary}
            onClick={() => {
              if (pendingPrimaryQuote) void confirmSetPrimaryQuote(pendingPrimaryQuote)
            }}
          >
            {settingPrimary ? "Setting…" : "Confirm primary quotation"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
      <InlineCombobox
        value={value}
        display={value || "—"}
        options={(def.options ?? []).map((o) => ({ value: o, label: o }))}
        onSave={onSave}
        placeholder="Select…"
        title={`Click to edit ${def.label}`}
      />
    )
  }
  return (
    <InlineValue
      value={value}
      display={formatCustomFieldValue(def, value)}
      type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"}
      title={`Click to edit ${def.label}`}
      onSave={onSave}
    />
  )
}
