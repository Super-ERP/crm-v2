"use client"

import { CRM_TERMS } from "@/lib/crm-terminology"
import { ProjectCodeLink, ProjectCodeLinks } from "@/components/project-code-link"
import * as React from "react"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { OPPORTUNITY_RECORD_TABS } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useDirectRecord } from "@/hooks/use-direct-record"
import { RecordHeaderActions } from "@/components/record-header-actions"
import {
  InlineChoiceChipsField,
  InlineComboboxField,
  InlineTextField,
} from "@/components/inline-field"
import Link from "next/link"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { TabsContent, TabsList } from "@/components/ui/tabs"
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
  const direct = useDirectRecord<OpportunityContainerDetail["opportunity"]>({
    initial: detail.opportunity,
    onSave: (_draft, changes) => updateOpportunityContainer(detail.opportunity.id, changes),
  })
  const o = direct.record
  const saveField = (patch: OpportunityContainerUpdateInput) =>
    direct.savePatch(patch as Partial<OpportunityContainerDetail["opportunity"]>)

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

  const selectedNatures = o.projectNatures ?? (o.projectNatureCode ? [o.projectNatureCode] : [])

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
    <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left column — opportunity highlights */}
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="opportunity"
            eyebrow="Opportunity"
            actions={
              <RecordHeaderActions
                canEdit={canEdit}
                saving={direct.saving}
                voidTarget={canEdit ? { type: "opportunity", id: detail.opportunity.id } : undefined}
              />
            }
          />
          {direct.error ? <p role="alert" className="px-6 text-sm text-destructive">{direct.error}</p> : null}
          <CardContent className="grid gap-3 text-sm">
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
              <InlineChoiceChipsField
                values={selectedNatures}
                options={projectNatures}
                editable={canEdit}
                label="opportunity nature"
                emptyCatalogMessage="No project natures configured. Add them in Settings."
                onSave={(next) => saveField({ projectNatures: next })}
              />
            </FieldRow>
            <FieldRow inline label="Opportunity Owner Contact">
              <InlineComboboxField
                value={o.ownerContactId ?? ""}
                editable={canEdit}
                label="owner contact"
                hasLink={Boolean(o.ownerContactId && detail.ownerContact && o.ownerContactId === detail.opportunity.ownerContactId)}
                display={
                  detail.ownerContact ? (
                    <>
                      <RecordReference
                        href={`/persons/${detail.ownerContact.id}`}
                        label={detail.ownerContact.name}
                        available={canOpenRecord(links, "person", detail.ownerContact.id)}
                      />
                      {detail.ownerContact.designation && o.ownerContactId === detail.opportunity.ownerContactId ? (
                        <span className="text-muted-foreground"> · {detail.ownerContact.designation}</span>
                      ) : null}
                    </>
                  ) : undefined
                }
                options={[{ value: "", label: "None" }, ...contactOptions]}
                onSave={(next) => saveField({ ownerContactId: next || null })}
                placeholder="—"
                searchPlaceholder="Search contacts…"
                emptyMessage="No contacts for this account."
              />
            </FieldRow>
            <FieldRow inline label="Opportunity Owner Budget Limit">
              <InlineTextField
                value={o.ownerBudgetLimit ?? ""}
                display={o.ownerBudgetLimit === null ? "Not set" : formatMoney(o.ownerBudgetLimit, o.currency)}
                editable={canEdit}
                type="number"
                label="budget limit"
                emptyText="Not set"
                onSave={(next) => saveField({ ownerBudgetLimit: next || null })}
              />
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
            ...sourceLeads.map((lead) => ({ kind: "lead" as const, label: lead.name, meta: "Lead", href: `/leads/${lead.id}` })),
          ]}
        />
      </DetailAside>

      {/* Right column — related lists (tabbed, like the funnel view) */}
      <DetailTabs value={tab} onValueChange={setTab}>
              <TabsList>
                <CountTab value="funnels" count={detail.funnels.length}>
                  Funnels
                </CountTab>
                <CountTab value="activity">Activity</CountTab>
                <CountTab value="quotations" count={detail.quotations.length}>
                  Quotations
                </CountTab>
                <CountTab value="products" count={detail.products.length}>
                  Products
                </CountTab>
                <CountTab value="analysis">Analysis</CountTab>
                <CountTab value="remarks">Remarks</CountTab>
                <CountTab value="documents" count={documents.length}>
                  Documents
                </CountTab>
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
                  canEdit={canEdit}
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
                      {canEdit ? (
                        <Switch
                          checked={o.isRenewal}
                          onCheckedChange={(v) => { void saveField({ isRenewal: v }) }}
                        />
                      ) : (
                        <div className="text-sm">{o.isRenewal ? "True" : "False"}</div>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-medium text-muted-foreground">
                        Show Dashboards
                      </div>
                      {canEdit ? (
                        <Switch
                          checked={o.showDashboards}
                          onCheckedChange={(v) => { void saveField({ showDashboards: v }) }}
                        />
                      ) : (
                        <div className="text-sm">{o.showDashboards ? "True" : "False"}</div>
                      )}
                    </div>
                    <div>
                      <div className="text-xs font-medium text-muted-foreground">
                        Assigned Presales
                      </div>
                      <div className="mt-1 text-sm">
                        <InlineTextField
                          value={o.assignedPresales ?? ""}
                          editable={canEdit}
                          label="assigned presales"
                          onSave={(next) => saveField({ assignedPresales: next || null })}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-medium text-muted-foreground">Competitor</div>
                      <div className="mt-1 text-sm">
                        <InlineTextField
                          value={o.competitor ?? ""}
                          editable={canEdit}
                          label="competitor"
                          onSave={(next) => saveField({ competitor: next || null })}
                        />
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
    </div>
  )
}
