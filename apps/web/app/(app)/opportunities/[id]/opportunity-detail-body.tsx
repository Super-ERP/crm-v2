"use client"

import { CRM_TERMS } from "@/lib/crm-terminology"
import { ProjectCodeLink, ProjectCodeLinks } from "@/components/project-code-link"
import * as React from "react"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { OPPORTUNITY_RECORD_TABS } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useRecordEditor } from "@/hooks/use-record-editor"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import Link from "next/link"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  rightHeader,
  moneyCell,
  linkCell,
} from "@/components/data-table"
import {
  DetailAside,
  DetailCardHeader,
  DetailTabs,
  RelatedCard,
  CountTab,
  FieldRow,
} from "@/components/detail-page"
import { DocumentsSection } from "@/components/documents-section"
import type { InlineValue } from "@/components/inline-value"
import { InlineCombobox } from "@/components/inline-combobox"
import { OpportunityAnalysis } from "@/components/opportunity-analysis"
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { CloneFunnelDialog } from "@/app/(app)/funnel/clone-funnel-dialog"
import type { ActivityRow } from "@/app/(app)/_shared/activity-actions"
import { StageBadge } from "@/app/(app)/funnel/stage-badge"
import { DealValue } from "@/components/deal-value"
import { StatusBadge } from "@/components/status-badge"
import { dealValue } from "@/lib/deal-value"
import { formatMoney } from "@/lib/format"
import { formatOpportunityEstimatedTotals } from "@/lib/opportunity-currency"
import {
  listOpportunityFunnelPage,
  listOpportunityQuotationPage,
  updateOpportunityContainer,
  type OpportunityContainerDetail,
  type OpportunityContainerUpdateInput,
} from "../actions"
import type { ServerTableQuery } from "@/lib/table-pagination"

type FunnelRow = OpportunityContainerDetail["funnels"][number]
type QuoteRow = OpportunityContainerDetail["quotations"][number]
type ProductRow = OpportunityContainerDetail["products"][number]

export function OpportunityDetailBody({
  detail,
  sourceLeads = [],
  links,
  activity,
  documents,
  projectNatures,
  newFunnelButton,
  reassignAccountButton,
  canCreateFunnel = false,
  cloneableFunnelIds,
  persons,
  accountFamily,
  canEdit,
}: {
  detail: OpportunityContainerDetail
  /** Leads converted into this Opportunity that the viewer can open. */
  sourceLeads?: { id: string; name: string }[]
  links?: LinkAccess
  activity: ActivityRow[]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  projectNatures: { code: string; name: string }[]
  newFunnelButton?: React.ReactNode
  reassignAccountButton?: React.ReactNode
  canCreateFunnel?: boolean
  cloneableFunnelIds?: string[]
  /** For the Owner/Power Sponsor contact pickers — scoped to this opportunity's account family. */
  persons: { id: string; name: string; accountId: string }[]
  accountFamily?: { id: string; name: string; label?: string }[]
  /** Whether the caller can edit this Opportunity (OPPORTUNITY_UPDATE) — gates every inline editor. */
  canEdit: boolean
}) {
  const [tab, setTab] = useRecordTab("funnels", OPPORTUNITY_RECORD_TABS)
  const editor = useRecordEditor<OpportunityContainerDetail["opportunity"]>({ initial: detail.opportunity, onSave: (_draft, changes) => updateOpportunityContainer(detail.opportunity.id, changes) })
  const o = editor.record
  const saveField = async (patch: OpportunityContainerUpdateInput) => { editor.stage(patch) }

  const revalidate = `/opportunities/${o.id}`

  const contactOptions = React.useMemo(() => {
    const familyIds = new Set(accountFamily?.map((a) => a.id) ?? [detail.accountId])
    familyIds.add(detail.accountId)
    const familyNames = new Map(accountFamily?.map((a) => [a.id, a.name]) ?? [])
    return persons
      .filter((p) => familyIds.has(p.accountId))
      .map((p) => {
        const subName = p.accountId !== detail.accountId ? familyNames.get(p.accountId) : null
        return { value: p.id, label: subName ? `${p.name} (${subName})` : p.name }
      })
  }, [persons, detail.accountId, accountFamily])

  // "(T) - Training" — Salesforce's picklist display format.
  const natureLabel = (code: string) => {
    const name = projectNatures.find((p) => p.code === code)?.name ?? code
    return `(${code}) - ${name}`
  }
  const selectedNatures = o.projectNatures ?? (o.projectNatureCode ? [o.projectNatureCode] : [])
  const natureLabels = selectedNatures.map(natureLabel)

  // Single-select (radio-style): picking a pill replaces the selection;
  // clicking the selected pill clears it.
  function toggleNature(code: string) {
    saveField({ projectNatures: selectedNatures.includes(code) ? [] : [code] })
  }

  const cloneableSet = React.useMemo(
    () => (cloneableFunnelIds ? new Set(cloneableFunnelIds) : null),
    [cloneableFunnelIds]
  )
  const showCloneColumn = canCreateFunnel && (!cloneableSet || cloneableSet.size > 0)

  const funnelColumns = React.useMemo<ColumnDef<FunnelRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Funnel" />,
        cell: linkCell<FunnelRow>(
          (r) => `/funnel/${r.id}`,
          (r) => r.name
        ),
      },
      {
        accessorKey: "projectCode",
        header: "Project code",
        enableSorting: false,
        cell: ({ row }) => <ProjectCodeLink code={row.original.projectCode} />,
      },
      {
        accessorKey: "crossDealProjectCode",
        header: "Cross-deal reference",
        enableSorting: false,
        cell: ({ row }) => <ProjectCodeLink code={row.original.crossDealProjectCode !== row.original.projectCode ? row.original.crossDealProjectCode : null} />,
      },
      {
        accessorKey: "stageName",
        header: "Stage",
        cell: ({ row }) => (
          <StageBadge name={row.original.stageName ?? row.original.status} kind={row.original.stageKind} />
        ),
      },
      {
        id: "estimatedAmount",
        accessorFn: (row) => dealValue(row).amount,
        header: ({ column }) => <SortableHeader column={column} title="Deal value (excl. tax)" />,
        cell: ({ row }) => <DealValue row={row.original} />,
      },
      ...(showCloneColumn
        ? [
            {
              id: "actions",
              header: "",
              enableSorting: false,
              cell: ({ row }: { row: { original: FunnelRow } }) =>
                !cloneableSet || cloneableSet.has(row.original.id) ? (
                  <div className="flex justify-end">
                    <CloneFunnelDialog
                      sourceFunnelId={row.original.id}
                      sourceFunnelName={row.original.name}
                      compact
                    />
                  </div>
                ) : null,
            } satisfies ColumnDef<FunnelRow>,
          ]
        : []),
    ],
    [showCloneColumn, cloneableSet]
  )

  const quoteColumns = React.useMemo<ColumnDef<QuoteRow>[]>(
    () => [
      {
        accessorKey: "quoteNumber",
        header: ({ column }) => <SortableHeader column={column} title="Quotation" />,
        cell: linkCell<QuoteRow>(
          (r) => `/quotations/${r.id}`,
          (r) => r.quoteNumber
        ),
      },
      {
        accessorKey: "funnelName",
        header: "Funnel",
        cell: ({ row }) => (
          <Link href={`/funnel/${row.original.funnelId}`} className="link">
            {row.original.funnelName}
          </Link>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "subtotal",
        accessorFn: (r) => r.netValue,
        header: rightHeader("Net total (excl. tax)"),
        cell: moneyCell<QuoteRow>(
          (r) => r.netValue,
          (r) => r.currency
        ),
      },
      {
        accessorKey: "total",
        header: rightHeader("Total (incl. tax)"),
        cell: moneyCell<QuoteRow>(
          (r) => r.total,
          (r) => r.currency
        ),
      },
    ],
    []
  )

  const productColumns = React.useMemo<ColumnDef<ProductRow>[]>(
    () => [
      {
        accessorKey: "description",
        header: ({ column }) => <SortableHeader column={column} title="Product" />,
        cell: ({ row }) => (
          <span className="max-w-md truncate">
            {canOpenRecord(links, "product", row.original.productId)
              ? <RecordReference href={`/products/${row.original.productId}`} label={row.original.description ?? "Product"} />
              : row.original.description ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "funnelName",
        header: "Funnel",
        cell: ({ row }) => (
          <Link href={`/funnel/${row.original.funnelId}`} className="link">
            {row.original.funnelName}
          </Link>
        ),
      },
      {
        accessorKey: "productCategory",
        header: CRM_TERMS.productCategory,
        cell: ({ row }) => row.original.productCategory ?? "—",
      },
      {
        accessorKey: "quantity",
        header: rightHeader("Qty"),
        cell: ({ row }) => (
          <div className="text-right tabular-nums">{Number(row.original.quantity)}</div>
        ),
      },
      {
        accessorKey: "unitPrice",
        header: rightHeader("Unit price"),
        cell: moneyCell<ProductRow>(
          (r) => r.unitPrice,
          (r) => r.currency
        ),
      },
    ],
    [links]
  )

  const initialFunnels = React.useMemo(() => detail.funnels.slice(0, 25), [detail.funnels])
  const initialQuotations = React.useMemo(() => detail.quotations.slice(0, 25), [detail.quotations])
  const loadFunnelPage = React.useCallback(
    (query: ServerTableQuery) => listOpportunityFunnelPage(o.id, query),
    [o.id]
  )
  const loadQuotationPage = React.useCallback(
    (query: ServerTableQuery) => listOpportunityQuotationPage(o.id, query),
    [o.id]
  )

  return (
    <fieldset key={editor.session} disabled={editor.saving} className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start" onInputCapture={editor.markDirty}>
      {/* Left column — opportunity highlights */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="opportunity" eyebrow="Opportunity" actions={<RecordHeaderActions canEdit={canEdit} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={canEdit ? { type: "opportunity", id: detail.opportunity.id } : undefined} />} />
          {editor.error ? <p role="alert" className="px-6 text-sm text-destructive">{editor.error}</p> : null}
          <CardContent className="grid gap-3 text-sm">
            <FieldRow inline label="Opportunity number">
              <span className="font-medium">{o.name}</span>
            </FieldRow>
            <FieldRow inline label="End customer">
              <div className="flex flex-wrap items-center justify-start gap-2">
                <span className="font-medium">
                  <RecordReference href={`/accounts/${detail.accountId}`} label={detail.accountName} available={canOpenRecord(links, "account", detail.accountId)} />
                </span>
                {reassignAccountButton ? <span className="contents">{reassignAccountButton}</span> : null}
              </div>
            </FieldRow>
            <FieldRow inline label="Project Codes"><ProjectCodeLinks codes={[...new Set(detail.funnels.flatMap(funnel=>funnel.projectCode?[funnel.projectCode]:[]))]} /></FieldRow>
            <FieldRow inline label="Account owner">{detail.accountOwnerName ?? "—"}</FieldRow>
            <FieldRow inline label="Internal Opportunity owner">{detail.ownerName ?? "—"}</FieldRow>
            <FieldRow inline label="Opportunity Nature">
              {canEdit && editor.editing ? (
                projectNatures.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No project natures configured. Add them in Settings.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {projectNatures.map((p) => {
                      const on = selectedNatures.includes(p.code)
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
              ) : natureLabels.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {natureLabels.map((l) => (
                    <Badge key={l} variant="outline">
                      {l}
                    </Badge>
                  ))}
                </div>
              ) : (
                "—"
              )}
            </FieldRow>
            <FieldRow inline label="Opportunity Owner Contact">
              {canEdit && editor.editing ? (
                <InlineCombobox
                  value={o.ownerContactId ?? ""}
                  display={contactOptions.find(option => option.value === o.ownerContactId)?.label ?? "—"}
                  options={contactOptions}
                  onSave={(next) => saveField({ ownerContactId: next || null })}
                  placeholder="Optional"
                  searchPlaceholder="Search contacts…"
                  emptyMessage="No contacts for this account."
                  title="Click to change owner contact"
                />
              ) : (
                detail.ownerContact ? <RecordReference href={`/persons/${detail.ownerContact.id}`} label={detail.ownerContact.name} available={canOpenRecord(links, "person", detail.ownerContact.id)} /> : "—"
              )}
              {detail.ownerContact?.designation && o.ownerContactId === detail.opportunity.ownerContactId ? (
                <span className="text-muted-foreground"> · {detail.ownerContact.designation}</span>
              ) : null}
            </FieldRow>
            <FieldRow inline label="Opportunity Owner Budget Limit">
              {canEdit && editor.editing ? (
                <DraftValue
                  value={o.ownerBudgetLimit ?? ""}
                  display={o.ownerBudgetLimit === null ? "Not set" : formatMoney(o.ownerBudgetLimit, o.currency)}
                  formatDraft={(v) => formatMoney(v || "0", o.currency)}
                  type="number"
                  title="Click to edit budget limit"
                  onSave={(next) => saveField({ ownerBudgetLimit: next || null })}
                />
              ) : (
                o.ownerBudgetLimit === null ? "Not set" : formatMoney(o.ownerBudgetLimit, o.currency)
              )}
            </FieldRow>
            <Separator />
            <FieldRow inline label="Deal value total (excl. tax)">
              <span className="font-semibold tabular-nums">
                {formatOpportunityEstimatedTotals(o.estimatedTotalsByCurrency, o.currency)}
                <span className="mt-1 block text-xs font-normal text-muted-foreground">All Funnels in this Opportunity, by currency: BOM or primary quotation net; manual estimate if neither exists. Includes Won, excludes Lost.</span>
              </span>
            </FieldRow>
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            ...(canOpenRecord(links, "account", detail.accountId) ? [{ kind: "account" as const, label: "Account", href: `/accounts/${detail.accountId}` }] : []),
            { kind: "funnel", label: "Funnels", count: detail.funnels.length, onSelect: () => setTab("funnels") },
            { kind: "quotation", label: "Quotations", count: detail.quotations.length, onSelect: () => setTab("quotations") },
            { kind: "product", label: "Products", count: detail.products.length, onSelect: () => setTab("products") },
            ...sourceLeads.map((lead) => ({ kind: "lead" as const, label: `Lead: ${lead.name}`, href: `/leads/${lead.id}` })),
          ]}
        />
      </DetailAside>

      {/* Right column — related lists (tabbed, like the funnel view) */}
      <DetailTabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="funnels">
                  Funnels
                  <Badge variant="secondary" className="ml-1.5 tabular-nums">
                    {detail.funnels.length}
                  </Badge>
                </TabsTrigger>
                <TabsTrigger value="activity">
                  Activity
                </TabsTrigger>
                <TabsTrigger value="quotations">
                  Quotations
                  <Badge variant="secondary" className="ml-1.5 tabular-nums">
                    {detail.quotations.length}
                  </Badge>
                </TabsTrigger>
                <TabsTrigger value="products">
                  Products
                  <Badge variant="secondary" className="ml-1.5 tabular-nums">
                    {detail.products.length}
                  </Badge>
                </TabsTrigger>
                <CountTab value="analysis">Analysis</CountTab>
                <CountTab value="remarks">Remarks</CountTab>
                <TabsTrigger value="documents">
                  Documents
                  <Badge variant="secondary" className="ml-1.5 tabular-nums">
                    {documents.length}
                  </Badge>
                </TabsTrigger>
              </TabsList>

              <TabsContent value="funnels" className="mt-4">
                <DataTable
                  columns={funnelColumns}
                  data={initialFunnels}
                  server={{ total: detail.funnels.length, loadPage: loadFunnelPage }}
                  pageSize={25}
                  tableId="opp-funnels"
                  searchColumn="name"
                  searchPlaceholder="Search funnels…"
                  toolbar={newFunnelButton}
                  emptyMessage="No funnels yet"
                  emptyDescription="Add a funnel under this opportunity to start the pipeline."
                />
              </TabsContent>

              <TabsContent value="activity" className="mt-4">
                <ActivityTimeline
                  entityType="opportunity_container"
                  entityId={o.id}
                  items={activity}
                  revalidate={revalidate}
                />
              </TabsContent>

              <TabsContent value="quotations" className="mt-4">
                <DataTable
                  columns={quoteColumns}
                  data={initialQuotations}
                  server={{ total: detail.quotations.length, loadPage: loadQuotationPage }}
                  pageSize={25}
                  tableId="opp-quotations"
                  searchColumn="quoteNumber"
                  searchPlaceholder="Search quotations…"
                  emptyMessage="No quotations yet"
                  emptyDescription="Quotations raised on this opportunity's funnels appear here."
                />
              </TabsContent>

              <TabsContent value="products" className="mt-4">
                <DataTable
                  columns={productColumns}
                  data={detail.products}
                  tableId="opp-products"
                  searchColumn="description"
                  searchPlaceholder="Search products…"
                  emptyMessage="No products yet"
                  emptyDescription="Opportunity products across this opportunity's funnels appear here."
                />
              </TabsContent>

              <TabsContent value="analysis" className="mt-4">
                <OpportunityAnalysis
                  opportunity={o}
                  contact={detail.powerSponsorContact}
                  contactCanView={canOpenRecord(links, "person", detail.powerSponsorContact?.id)}
                  contactOptions={contactOptions}
                  canEdit={canEdit && editor.editing}
                  onSave={saveField}
                />
              </TabsContent>

              <TabsContent value="remarks" className="mt-4">
                <Card>
                  <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-medium text-muted-foreground">
                        Renewal Opportunity?
                      </div>
                      {canEdit && editor.editing ? (
                        <Switch
                          checked={o.isRenewal}
                          onCheckedChange={(v) => saveField({ isRenewal: v })}
                        />
                      ) : (
                        <div className="text-sm">{o.isRenewal ? "True" : "False"}</div>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-medium text-muted-foreground">
                        Show Dashboards
                      </div>
                      {canEdit && editor.editing ? (
                        <Switch
                          checked={o.showDashboards}
                          onCheckedChange={(v) => saveField({ showDashboards: v })}
                        />
                      ) : (
                        <div className="text-sm">{o.showDashboards ? "True" : "False"}</div>
                      )}
                    </div>
                    <div>
                      <div className="text-xs font-medium text-muted-foreground">
                        Assigned Presales
                      </div>
                      <div className="text-sm">
                        {canEdit && editor.editing ? (
                          <DraftValue
                            value={o.assignedPresales ?? ""}
                            display={o.assignedPresales || "—"}
                            title="Click to edit assigned presales"
                            onSave={(next) => saveField({ assignedPresales: next || null })}
                          />
                        ) : (
                          o.assignedPresales || "—"
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-medium text-muted-foreground">Competitor</div>
                      <div className="text-sm">
                        {canEdit && editor.editing ? (
                          <DraftValue
                            value={o.competitor ?? ""}
                            display={o.competitor || "—"}
                            title="Click to edit competitor"
                            onSave={(next) => saveField({ competitor: next || null })}
                          />
                        ) : (
                          o.competitor || "—"
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="documents" className="mt-4">
                <DocumentsSection
                  uploadType="opportunity_container"
                  uploadId={o.id}
                  documents={documents}
                  revalidate={revalidate}
                />
              </TabsContent>
      </DetailTabs>
    </fieldset>
  )
}

/** Controlled scalar input: all edits belong to the record's Save/Cancel draft. */
function DraftValue({ value, type = "text", multiline, title, onSave }: React.ComponentProps<typeof InlineValue>) {
  const props = { value, "aria-label": title?.replace(/^Click to (edit|change) /, ""), onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { void onSave(event.target.value) } }
  return multiline ? <Textarea {...props} rows={3} /> : <Input {...props} type={type} step={type === "number" ? "0.01" : undefined} />
}
