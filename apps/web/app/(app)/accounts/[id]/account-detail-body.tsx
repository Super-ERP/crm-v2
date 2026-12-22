"use client"

import { accountKindLabel } from "@/lib/account-kind"
import { LocationField } from "@/components/location-fields"

import * as React from "react"
import Link from "next/link"
import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { formatOpportunityEstimatedTotals } from "@/lib/opportunity-currency"
import { FunnelCreateAction } from "./funnel-create-action"
import { accountRecordTabs } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { DealValue } from "@/components/deal-value"
import { dealValue } from "@/lib/deal-value"
import { useDirectRecord } from "@/hooks/use-direct-record"
import { RecordHeaderActions } from "@/components/record-header-actions"
import {
  InlineComboboxField,
  InlinePhoneField,
  InlineTextField,
} from "@/components/inline-field"
import type { AccountRow } from "../actions"
import type { ColumnDef } from "@tanstack/react-table"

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
  quotations: AccountQuotationItem[]
  /** Leads converted into this account that the viewer can open. */
  sourceLeads?: { id: string; name: string }[]
  childAccounts: AccountChild[]
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  /** "New funnel" toolbar button (OPPORTUNITY_CREATE, resolved server-side). */
  newFunnelButton?: React.ReactNode
  /** QUOTATION_CREATE, resolved server-side — gates the empty-state CTA. */
  canCreateQuotation: boolean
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
    quotations,
    sourceLeads = [],
    childAccounts,
    activity,
    documents,
    newFunnelButton,
    canCreateQuotation,
  } = props

  const availableTabs = accountRecordTabs(!!projectCodes)
  const canManageCode = usePermissions().has(PERMISSIONS.ACCOUNT_CODE_MANAGE)
  const [tab, setTab] = useRecordTab<string>("contacts", availableTabs)
  const [pendingOwnerId, setPendingOwnerId] = React.useState<string | null>(null)
  const direct = useDirectRecord({
    initial: savedRecord,
    onSave: (draft) => updateAccount(accountId, draft),
  })
  const { record, saving: detailsBusy } = direct
  const changeTab = (next: string) => { if (!detailsBusy) setTab(next) }
  const revalidate = `/accounts/${accountId}`
  const saveField = (patch: Partial<AccountInput>) => direct.savePatch(patch)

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
  const pendingOwnerName = pendingOwnerId
    ? memberOptions.find((m) => m.value === pendingOwnerId)?.label ?? "this member"
    : ""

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
    if (d.editKey === "endUserAccountId" && record.accountType !== "reseller") return null
    if (d.editKey === "accountType" || d.editKey === "name") return null

    const key = canEdit && (d.editKey !== "code" || canManageCode) ? d.editKey : undefined
    const addressSub =
      key && key.startsWith("address.")
        ? (key.slice("address.".length) as AccountAddressKey)
        : null
    const scalarKey =
      key &&
      !addressSub &&
      key !== "endUserAccountId" &&
      key !== "industry" &&
      key !== "parent" &&
      key !== "owner" &&
      key !== "currency"
        ? (key as "code" | "phone" | "website" | "registrationNumber")
        : null
    const endUserOption = record.endUserAccountId
      ? parentOptions.find((o) => o.id === record.endUserAccountId)
      : null
    const parentOption = record.parentAccountId
      ? parentOptions.find((o) => o.id === record.parentAccountId)
      : null

    return (
      <FieldRow key={d.label} label={d.label} required={key === "code"}>
        {!key ? (
          d.label === "Phone" ? <PhoneNumberDisplay value={record.phone} /> : d.value
        ) : key === "endUserAccountId" ? (
          <InlineComboboxField
            value={record.endUserAccountId ?? ""}
            label="default end user"
            hasLink={Boolean(endUserOption)}
            display={
              endUserOption ? (
                <Link href={`/accounts/${endUserOption.id}`} className="link">
                  {endUserOption.name}
                </Link>
              ) : undefined
            }
            options={[
              { value: "", label: "No default end user" },
              ...parentOptions.map((option) => ({ value: option.id, label: option.name })),
            ]}
            onSave={(next) => saveField({ endUserAccountId: next || null })}
            placeholder="—"
            searchPlaceholder="Search accounts…"
            emptyMessage="No accounts found."
          />
        ) : addressSub ? (
          ["country", "state", "city"].includes(addressSub) ? (
            <LocationField
              variant="ghost"
              required={addressSub === "country"}
              kind={addressSub as "country" | "state" | "city"}
              value={record.billingAddress ?? {}}
              onChange={() => {}}
              onCommit={(next) => { void saveField({ billingAddress: { ...record.billingAddress, ...next } }) }}
            />
          ) : (
            <InlineTextField
              value={record.billingAddress?.[addressSub] ?? ""}
              label={d.label.toLowerCase()}
              onSave={(next) => saveAddress(addressSub, next)}
            />
          )
        ) : key === "industry" ? (
          <InlineComboboxField
            value={record.industry ?? ""}
            label="industry"
            options={industryOptions}
            onSave={(next) => saveField({ industry: next || null })}
            searchPlaceholder="Search industries…"
            emptyMessage="No industries configured."
          />
        ) : key === "owner" ? (
          <InlineComboboxField
            value={record.ownerMemberId ?? ""}
            label="owner"
            options={memberOptions}
            onSave={(next) => {
              if (next && next !== record.ownerMemberId) setPendingOwnerId(next)
            }}
            searchPlaceholder="Search members…"
            emptyMessage="No members found."
          />
        ) : key === "parent" ? (
          <InlineComboboxField
            value={record.parentAccountId ?? ""}
            label="parent account"
            hasLink={Boolean(parentOption)}
            display={
              parentOption ? (
                <Link href={`/accounts/${parentOption.id}`} className="link">
                  {parentOption.name}
                </Link>
              ) : undefined
            }
            options={[
              { value: "", label: "No parent account" },
              ...parentOptions.map((option) => ({
                value: option.id,
                label: option.name,
              })),
            ]}
            onSave={(next) => saveField({ parentAccountId: next || null })}
            placeholder="—"
            searchPlaceholder="Search parent accounts…"
            emptyMessage="No parent accounts found."
          />
        ) : key === "currency" ? (
          <InlineComboboxField
            value={record.currency}
            label="currency"
            options={currencyOptions}
            onSave={(next) => saveField({ currency: next })}
            searchPlaceholder="Search currencies…"
            emptyMessage="No currencies configured."
          />
        ) : scalarKey === "phone" ? (
          <InlinePhoneField
            value={record.phone}
            defaultCountry={record.billingAddress?.country}
            onSave={(next) => saveField({ phone: next })}
          />
        ) : scalarKey === "website" ? (
          <InlineTextField
            value={record.website ?? ""}
            type="url"
            label="website"
            href={record.website || undefined}
            external
            onSave={(next) => saveField({ website: next || null })}
          />
        ) : scalarKey ? (
          <InlineTextField
            value={record[scalarKey] ?? ""}
            label={d.label.toLowerCase()}
            allowEmpty={scalarKey !== "code"}
            onSave={(next) => saveField({ [scalarKey]: next || null })}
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
    <div aria-label="Account details" className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left column — account highlights + related quick links */}
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="account"
            eyebrow="Account"
            actions={
              <RecordHeaderActions
                canEdit={canEdit}
                saving={detailsBusy}
                voidTarget={canEdit ? { type: "account", id: accountId } : undefined}
                relatedTarget={canVoidRelated ? { type: "account", id: accountId } : undefined}
              />
            }
          />
          <CardContent className="grid gap-5 text-sm">
            {direct.error ? <p role="alert" className="text-sm text-destructive">{direct.error}</p> : null}
            {sections.map((section) => (
              <FieldSection key={section.title} title={section.title}>
                {section.fields.map(renderField)}
              </FieldSection>
            ))}
          </CardContent>
        </Card>
        <AlertDialog open={pendingOwnerId !== null} onOpenChange={(open) => { if (!open) setPendingOwnerId(null) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Transfer account ownership?</AlertDialogTitle>
              <AlertDialogDescription>
                Changing the owner to {pendingOwnerName} also transfers related contacts and sales records under this account.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const nextOwner = pendingOwnerId
                  setPendingOwnerId(null)
                  if (nextOwner) void saveField({ ownerMemberId: nextOwner })
                }}
              >
                Transfer owner
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <RelatedCard
          items={[
            { kind: "contact", label: "Contacts", count: contacts.length, onSelect: () => changeTab("contacts") },
            { kind: "opportunity", label: "Opportunities", count: opportunities.length, onSelect: () => changeTab("opportunities") },
            { kind: "funnel", label: "Funnels", count: pipelines.length, onSelect: () => changeTab("pipelines") },
            { kind: "quotation", label: "Quotations", count: quotations.length, onSelect: () => changeTab("quotations") },
            { kind: "account", label: "Child accounts", count: childAccounts.length, onSelect: () => changeTab("children") },
            ...sourceLeads.map((lead) => ({ kind: "lead" as const, label: lead.name, meta: "Lead", href: `/leads/${lead.id}` })),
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
    </div>
  )
}
