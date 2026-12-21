"use client"

import { accountKindFields, accountKindLabel, accountKindOf } from "@/lib/account-kind"
import { AccountKindToggle } from "@/components/account-kind-toggle"
import { LocationField } from "@/components/location-fields"

import * as React from "react"
import Link from "next/link"
import { ProjectCodeLink } from "@/components/project-code-link"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { formatOpportunityEstimatedTotals } from "@/lib/opportunity-currency"
import { useRouter, useSearchParams } from "next/navigation"
import { AccountDraftPhone } from "./account-draft-phone"
import { FunnelCreateAction } from "./funnel-create-action"
import { accountRecordTabs } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { DealValue } from "@/components/deal-value"
import { dealValue } from "@/lib/deal-value"
import { useRecordEditor } from "@/hooks/use-record-editor"
import { RecordHeaderActions } from "@/components/record-header-actions"
import type { AccountRow } from "../actions"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { StatusBadge } from "@/components/status-badge"
import { TabsContent, TabsList } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  linkCell,
  moneyCell,
  rightHeader,
} from "@/components/data-table"
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { DocumentsSection } from "@/components/documents-section"
import {
  CountTab,
  DetailAside,
  DetailCardHeader,
  DetailTabs,
  FieldRow,
  FieldSection,
  RelatedCard,
} from "@/components/detail-page"
import { PhoneNumberDisplay } from "@/components/phone-input"
import { InlineValue } from "@/components/inline-value"
import { InlineCombobox } from "@/components/inline-combobox"
import type { MemberOption, Option, CountryOption } from "@/lib/lookups"
import { StageBadge } from "@/app/(app)/funnel/stage-badge"
import { AccountContacts } from "./account-contacts"
import {
  listAccountFunnelPage,
  listAccountOpportunityPage,
  listAccountQuotationPage,
  updateAccount,
  type AccountFunnelItem,
  type AccountInput,
  type AccountOpportunityItem,
  type AccountProjectItem,
  type AccountQuotationItem,
  type BillingAddress,
  type PersonRow,
} from "../actions"
import type { ServerTableQuery } from "@/lib/table-pagination"

// Status pills render via the app-wide <StatusBadge> tone map.

export type AccountChild = {
  id: string
  name: string
  accountType: string | null
  isCustomer?: boolean | null
}

/** Structured billing-address subfields, each its own inline editor. */
export type AccountAddressKey = keyof BillingAddress

/** Raw scalar fields the page marks inline-editable (Salesforce-style). */
export type AccountEditKey =
  | "name"
  | "code"
  | "endUserAccountId"
  | "accountType"
  | "owner"
  | "industry"
  | "parent"
  | "phone"
  | "website"
  | "registrationNumber"
  | "currency"
  | `address.${AccountAddressKey}`

export type AccountDetailSection = {
  title: string
  fields: { label: string; value: React.ReactNode; editKey?: AccountEditKey }[]
}

export type AccountDetailData = {
  projectCodes?: React.ReactNode
  projectCodeCount?: number
  accountId: string
  editAccount: AccountRow
  countrySettings: CountryOption[]
  sections: AccountDetailSection[]
  /** Raw values used to initialize the account draft for an explicit save. */
  record: AccountInput
  /** Gates every inline editor (ACCOUNT_UPDATE, resolved server-side). */
  canEdit: boolean
  canVoidRelated?: boolean
  industries: string[]
  parentOptions: Option[]
  currencies: string[]
  /** Country picklist for the inline billing-address country combobox. */
  countries: string[]
  /** Tenant members, for the inline account-owner picker. */
  members: MemberOption[]
  contacts: PersonRow[]
  opportunities: AccountOpportunityItem[]
  pipelines: AccountFunnelItem[]
  projects: AccountProjectItem[]
  projectsEnabled: boolean
  quotations: AccountQuotationItem[]
  /** Leads converted into this account that the viewer can open. */
  sourceLeads?: { id: string; name: string }[]
  links?: LinkAccess
  childAccounts: AccountChild[]
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  /** "New funnel" toolbar button (OPPORTUNITY_CREATE, resolved server-side). */
  newFunnelButton?: React.ReactNode
  /** QUOTATION_CREATE, resolved server-side — gates the empty-state CTA. */
  canCreateQuotation: boolean
  /** projects module + PROJECT_CREATE, resolved server-side. */
  canCreateProject: boolean
}

/** Salesforce-style account detail: highlights + related quick-links on the
 *  left, a tabbed panel of related lists (top 5 + search) on the right. */
export function AccountDetailBody(props: AccountDetailData) {
  const {
    accountId,
    projectCodes,projectCodeCount,
    sections,
    record: savedRecord,
    canEdit,
    canVoidRelated,
    industries,
    parentOptions,
    currencies,
    countries: _countries,
    members,
    contacts,
    opportunities,
    pipelines,
    projects,
    projectsEnabled,
    quotations,
    sourceLeads = [],
    links,
    childAccounts,
    activity,
    documents,
    newFunnelButton,
    canCreateQuotation,
    canCreateProject,
  } = props

  const availableTabs = accountRecordTabs(projectsEnabled, !!projectCodes)
  const canManageCode = usePermissions().has(PERMISSIONS.ACCOUNT_CODE_MANAGE)
  const [tab, setTab] = useRecordTab<string>("contacts", availableTabs)
  const searchParams = useSearchParams()
  const router = useRouter()
  const editor = useRecordEditor({ initial: savedRecord,
    initialEditing: canEdit && searchParams.get("edit") === "1",
    onSave: (draft) => updateAccount(accountId, draft) })
  const { record, editing: editingDetails, saving: detailsBusy, session: editSession } = editor
  const clearEditParam = () => { if (searchParams.get("edit") === "1") router.replace(`/accounts/${accountId}`, { scroll: false }) }
  const closeEditor = () => { if (editor.cancel()) clearEditParam() }
  const saveDetails = async () => { if (await editor.save()) clearEditParam() }
  const changeTab = (next: string) => { if (!detailsBusy) setTab(next) }
  const revalidate = `/accounts/${accountId}`
  const saveField = async (patch: Partial<AccountInput>): Promise<void> => { editor.stage(patch) }

  const typeEditor = () => (
    <AccountKindToggle
      value={accountKindOf(record)}
      title="Click to change account type"
      onChange={(next) => {
        const fields = accountKindFields(next)
        void saveField({
          ...fields,
          ...(fields.accountType === "client" ? { endUserAccountId: null } : {}),
        })
      }}
    />
  )

  const industryOptions = React.useMemo(
    () => industries.map((i) => ({ value: i, label: i })),
    [industries]
  )
  const currencyOptions = React.useMemo(
    () => currencies.map((currency) => ({ value: currency, label: currency })),
    [currencies]
  )
  const memberOptions = React.useMemo(
    () => members.map((m) => ({ value: m.memberId, label: m.name })),
    [members]
  )
  const ownerName =
    memberOptions.find((o) => o.value === record.ownerMemberId)?.label ?? "—"
  const parentName =
    parentOptions.find((o) => o.id === record.parentAccountId)?.name ?? "—"

  /** Merge one edited billing-address subfield into the structured jsonb. */
  const saveAddress = (sub: AccountAddressKey, next: string) =>
    saveField({
      billingAddress: { ...record.billingAddress, [sub]: next || null },
    })

  const opportunityColumns = React.useMemo<ColumnDef<AccountOpportunityItem>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Opportunity" />,
        cell: linkCell((r) => `/opportunities/${r.id}`, (r) => r.name),
      },
      {
        accessorKey: "code",
        header: "Code",
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.code}
          </span>
        ),
      },
      {
        accessorKey: "funnelCount",
        header: rightHeader("Funnels"),
        cell: ({ row }) => (
          <div className="text-right">
            <Link href={`/opportunities/${row.original.id}`} aria-label={`${row.original.name}: ${row.original.funnelCount} funnels`}>
              <Badge variant="secondary" className="tabular-nums">
                {row.original.funnelCount}
              </Badge>
            </Link>
          </div>
        ),
      },
      {
        accessorKey: "totalEstimatedFunnelAmount",
        header: rightHeader("Deal value total (excl. tax)"),
        cell: ({ row }) => (
          <div className="text-right tabular-nums whitespace-nowrap">
            {formatOpportunityEstimatedTotals(row.original.estimatedTotalsByCurrency, row.original.currency)}
          </div>
        ),
      },
    ],
    []
  )

  const funnelColumns = React.useMemo<ColumnDef<AccountFunnelItem>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Funnel" />,
        cell: linkCell((r) => `/funnel/${r.funnelId}`, (r) => r.name),
      },
      {
        id: "stage",
        header: "Stage",
        cell: ({ row }) => (
          <StageBadge
            kind={row.original.stageKind}
            code={row.original.stageCode}
            name={row.original.stageName}
          />
        ),
      },
      {
        id: "amount",
        accessorFn: (row) => dealValue(row).amount,
        header: rightHeader("Deal value (excl. tax)"),
        cell: ({ row }) => <DealValue row={row.original} />,
      },
    ],
    []
  )

  const projectColumns = React.useMemo<ColumnDef<AccountProjectItem>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Name" />,
        cell: linkCell((r) => `/projects/${r.id}`, (r) => r.name),
      },
      {
        accessorKey: "projectCode",
        header: "Code",
        cell: ({ row }) => (
          canOpenRecord(links, "projectCode", row.original.projectCode)
            ? <ProjectCodeLink code={row.original.projectCode} />
            : <span className="font-mono text-xs">{row.original.projectCode}</span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
    ],
    [links]
  )

  const quotationColumns = React.useMemo<ColumnDef<AccountQuotationItem>[]>(
    () => [
      {
        accessorKey: "quoteNumber",
        header: ({ column }) => <SortableHeader column={column} title="Quotation" />,
        cell: linkCell((r) => `/quotations/${r.id}`, (r) => r.quoteNumber),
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
        cell: moneyCell(
          (r) => r.netValue,
          (r) => r.currency
        ),
      },
      {
        accessorKey: "total",
        header: rightHeader("Total (incl. tax)"),
        cell: moneyCell(
          (r) => r.total,
          (r) => r.currency
        ),
      },
    ],
    []
  )

  const childColumns = React.useMemo<ColumnDef<AccountChild>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Name" />,
        cell: linkCell((r) => `/accounts/${r.id}`, (r) => r.name),
      },
      {
        accessorKey: "accountType",
        header: "Type",
        cell: ({ row }) => (
          <Badge variant="outline">
            {accountKindLabel(row.original)}
          </Badge>
        ),
      },
    ],
    []
  )

  function renderField(d: AccountDetailSection["fields"][number]) {
    if (d.editKey === "endUserAccountId" && (editingDetails ? record : savedRecord).accountType !== "reseller") return null

    const key = canEdit && editingDetails && (d.editKey !== "code" || canManageCode) ? d.editKey : undefined
    const addressSub =
      key && key.startsWith("address.")
        ? (key.slice("address.".length) as AccountAddressKey)
        : null
    // What's left after the industry/owner/address branches below.
    const scalarKey =
        key &&
        !addressSub &&
        key !== "endUserAccountId" &&
        key !== "accountType" &&
        key !== "industry" &&
        key !== "parent" &&
        key !== "owner" &&
        key !== "currency"
        ? (key as "name" | "code" | "phone" | "website" | "registrationNumber")
        : null
    return (
      <FieldRow key={`${editSession}-${d.label}`} label={d.label} required={key === "code"}>
        {!key ? (
          d.label === "Phone" ? <PhoneNumberDisplay value={savedRecord.phone} /> : d.value
        ) : key === "accountType" ? typeEditor() : key === "endUserAccountId" ? (
          <InlineCombobox value={record.endUserAccountId ?? ""}
            display={parentOptions.find(option => option.id === record.endUserAccountId)?.name ?? "—"}
            options={[{ value: "", label: "No default end user" }, ...parentOptions.map(option => ({ value: option.id, label: option.name }))]}
            onSave={next => saveField({ endUserAccountId: next || null })}
            title="Click to change default end user" />
        ) : addressSub ? (
          ["country","state","city"].includes(addressSub) ? (
            <LocationField required={addressSub === "country"} kind={addressSub as "country"|"state"|"city"} value={record.billingAddress ?? {}} onChange={next=>saveField({billingAddress:{...record.billingAddress,...next}})} />
          ) : (
            <InlineValue
              value={record.billingAddress?.[addressSub] ?? ""}
              display={record.billingAddress?.[addressSub] || "—"}
              title={`Click to edit ${d.label.toLowerCase()}`}
              onSave={(next) => saveAddress(addressSub, next)}
            />
          )
        ) : key === "industry" ? (
          <InlineCombobox
            value={record.industry ?? ""}
            display={record.industry || "—"}
            options={industryOptions}
            onSave={(next) => saveField({ industry: next || null })}
            searchPlaceholder="Search industries…"
            emptyMessage="No industries configured."
            title="Click to change industry"
          />
        ) : key === "owner" ? (
          <InlineCombobox
            value={record.ownerMemberId ?? ""}
            display={ownerName}
            options={memberOptions}
            onSave={(next) =>
              next ? saveField({ ownerMemberId: next }) : undefined
            }
            searchPlaceholder="Search members…"
            emptyMessage="No members found."
            title="Click to change owner"
          />
        ) : key === "parent" ? (
          <InlineCombobox
            value={record.parentAccountId ?? ""}
            display={parentName}
            options={[{ value: "", label: "No parent account" }, ...parentOptions.map((option) => ({
              value: option.id,
              label: option.name,
            }))]}
            onSave={(next) =>
              saveField({ parentAccountId: next || null })
            }
            placeholder="No parent account"
            searchPlaceholder="Search parent accounts…"
            emptyMessage="No parent accounts found."
            title="Click to change parent account"
          />
        ) : key === "currency" ? (
          <InlineCombobox
            value={record.currency}
            display={record.currency}
            options={currencyOptions}
            onSave={(next) => saveField({ currency: next })}
            searchPlaceholder="Search currencies…"
            emptyMessage="No currencies configured."
            title="Click to change currency"
          />
        ) : scalarKey === "phone" ? (
          <AccountDraftPhone
            value={record.phone}
            defaultCountry={record.billingAddress?.country}
            onChange={(next) => { void saveField({ phone: next || null }) }}
          />
        ) : scalarKey ? (
          <InlineValue
            value={record[scalarKey] ?? ""}
            display={record[scalarKey] || "—"}
            title={`Click to edit ${d.label.toLowerCase()}`}
            onSave={(next) => {
              // Keep required-field validation at the final server save.
              if (scalarKey === "name") {
                return saveField({ name: next })
              }
              return saveField({ [scalarKey]: next || null })
            }}
          />
        ) : (
          d.value
        )}
      </FieldRow>
    )
  }

  const initialOpportunities = React.useMemo(() => opportunities.slice(0, 25), [opportunities])
  const initialPipelines = React.useMemo(() => pipelines.slice(0, 25), [pipelines])
  const initialQuotations = React.useMemo(() => quotations.slice(0, 25), [quotations])
  const loadOpportunityPage = React.useCallback(
    (query: ServerTableQuery) => listAccountOpportunityPage(accountId, query),
    [accountId]
  )
  const loadFunnelPage = React.useCallback(
    (query: ServerTableQuery) => listAccountFunnelPage(accountId, query),
    [accountId]
  )
  const loadQuotationPage = React.useCallback(
    (query: ServerTableQuery) => listAccountQuotationPage(accountId, query),
    [accountId]
  )

  return (
    <fieldset aria-label="Account details" disabled={detailsBusy} className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start" onInputCapture={editor.markDirty}>
      {/* Left column — account highlights + related quick links */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="account" eyebrow="Account" actions={<RecordHeaderActions
            canEdit={canEdit} editing={editingDetails} saving={detailsBusy}
            onEdit={editor.start} onSave={saveDetails} onCancel={closeEditor}
            voidTarget={canEdit ? { type: "account", id: accountId } : undefined}
            relatedTarget={canVoidRelated ? { type: "account", id: accountId } : undefined} />} />
          <CardContent className="grid gap-5 text-sm">
            {editor.error ? <p role="alert" className="text-sm text-destructive">{editor.error}</p> : null}
            {editingDetails ? <p className="text-sm text-muted-foreground">Click a field to edit. Changing the owner also transfers related contacts and sales records.</p> : null}
            {sections.map((section) => (
              <FieldSection key={section.title} title={section.title}>
                {section.fields.map(renderField)}
              </FieldSection>
            ))}
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            { kind: "contact", label: "Contacts", count: contacts.length, onSelect: () => changeTab("contacts") },
            { kind: "opportunity", label: "Opportunities", count: opportunities.length, onSelect: () => changeTab("opportunities") },
            { kind: "funnel", label: "Funnels", count: pipelines.length, onSelect: () => changeTab("pipelines") },
            ...(projectsEnabled
              ? [{ kind: "project" as const, label: "Projects", count: projects.length, onSelect: () => changeTab("projects") }]
              : []),
            { kind: "quotation", label: "Quotations", count: quotations.length, onSelect: () => changeTab("quotations") },
            { kind: "account", label: "Child accounts", count: childAccounts.length, onSelect: () => changeTab("children") },
            ...sourceLeads.map((lead) => ({ kind: "lead" as const, label: `Lead: ${lead.name}`, href: `/leads/${lead.id}` })),
          ]}
        />
      </DetailAside>

      {/* Right column — tabbed related lists */}
      <DetailTabs value={tab} onValueChange={changeTab}>
        <TabsList>
          <CountTab value="contacts" count={contacts.length}>
            Contacts
          </CountTab>
          <CountTab value="opportunities" count={opportunities.length}>
            Opportunities
          </CountTab>
          <CountTab value="pipelines" count={pipelines.length}>
            Funnels
          </CountTab>
          {availableTabs.includes("projects") ? (
            <CountTab value="projects" count={projects.length}>
              Projects
            </CountTab>
          ) : null}
          <CountTab value="quotations" count={quotations.length}>
            Quotations
          </CountTab>
          <CountTab value="children" count={childAccounts.length}>
            Child accounts
          </CountTab>
          {availableTabs.includes("project-codes") ? <CountTab value="project-codes" count={projectCodeCount}>Project codes</CountTab> : null}
          <CountTab value="activity">Activity</CountTab>
          <CountTab value="documents" count={documents.length}>
            Documents
          </CountTab>
        </TabsList>

        <TabsContent value="contacts" className="mt-4">
          <AccountContacts accountId={accountId} contacts={contacts} />
        </TabsContent>

        <TabsContent value="opportunities" className="mt-4">
          <DataTable
            columns={opportunityColumns}
            data={initialOpportunities}
            server={{ total: opportunities.length, loadPage: loadOpportunityPage }}
            tableId="account-opportunities"
            searchColumn="name"
            searchPlaceholder="Search opportunities…"
            emptyMessage="No opportunities for this account yet."
            emptyDescription="An opportunity is created automatically when you add a funnel or convert a lead."
            pageSize={25}
          />
        </TabsContent>

        <TabsContent value="pipelines" className="mt-4">
          <DataTable
            columns={funnelColumns}
            data={initialPipelines}
            server={{ total: pipelines.length, loadPage: loadFunnelPage }}
            tableId="account-pipelines"
            searchColumn="name"
            searchPlaceholder="Search funnels…"
            emptyMessage="No funnels for this account yet."
            pageSize={25}
            toolbar={newFunnelButton}
          />
        </TabsContent>

        {availableTabs.includes("projects") ? <TabsContent value="projects" className="mt-4">
          <DataTable
            columns={projectColumns}
            data={projects}
            tableId="account-projects"
            searchColumn="name"
            searchPlaceholder="Search projects…"
            emptyMessage="No projects for this account yet."
            emptyDescription={
              pipelines.length
                ? "Projects are created from a funnel."
                : "Projects are created from a funnel — create a funnel for this account first."
            }
            emptyAction={
              canCreateProject && pipelines.length ? (
                <FunnelCreateAction funnels={pipelines} accountId={accountId} kind="project" />
              ) : undefined
            }
            pageSize={5}
          />
        </TabsContent> : null}

        <TabsContent value="quotations" className="mt-4">
          <DataTable
            columns={quotationColumns}
            data={initialQuotations}
            server={{ total: quotations.length, loadPage: loadQuotationPage }}
            tableId="account-quotations"
            searchColumn="quoteNumber"
            searchPlaceholder="Search quotations…"
            emptyMessage="No quotations for this account yet."
            emptyDescription={
              pipelines.length
                ? "Quotations are raised on a funnel."
                : "Quotations are raised on a funnel — create a funnel for this account first."
            }
            emptyAction={
              canCreateQuotation && pipelines.length ? (
                <FunnelCreateAction
                  funnels={pipelines}
                  accountId={accountId}
                  kind="quotation"
                  billToAccountId={record.parentAccountId ? accountId : undefined}
                />
              ) : undefined
            }
            pageSize={25}
          />
        </TabsContent>

        <TabsContent value="children" className="mt-4">
          <DataTable
            columns={childColumns}
            data={childAccounts}
            tableId="account-children"
            searchColumn="name"
            searchPlaceholder="Search child accounts…"
            emptyMessage="No child accounts."
            pageSize={5}
          />
        </TabsContent>

        {availableTabs.includes("project-codes") ? <TabsContent value="project-codes" className="mt-4">{projectCodes}</TabsContent> : null}

        <TabsContent value="activity" className="mt-4">
          <ActivityTimeline
            entityType="account"
            entityId={accountId}
            items={activity}
            revalidate={revalidate}
          />
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <DocumentsSection
            uploadType="account"
            uploadId={accountId}
            documents={documents}
            revalidate={revalidate}
          />
        </TabsContent>
      </DetailTabs>
    </fieldset>
  )
}
