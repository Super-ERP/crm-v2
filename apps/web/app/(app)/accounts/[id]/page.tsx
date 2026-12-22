
import { accountKindLabel, isPureResellerAccount } from "@/lib/account-kind"
import Link from "next/link"
import { listRelatedProjectCodes } from "@/app/(app)/_shared/project-code-actions"
import { ProjectCodePanel } from "@/app/(app)/_shared/project-code-panel"
import { notFound } from "next/navigation"

import { Plus } from "lucide-react"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

import { formatDate } from "@/lib/format"
import { requireContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { getEntitledModuleMap } from "@/lib/modules.server"
import {
  listIndustries,
  listCountries,
  listMembers,
  listFunnelsWithStages,
  listCurrencies,
} from "@/lib/lookups"
import { listPersonsWithAccount } from "@/app/(app)/funnel/actions"
import { OpportunityForm } from "@/app/(app)/funnel/opportunity-form"
import { listEntityTimeline } from "@/app/(app)/_shared/activity-actions"
import { listEntityDocuments } from "@/app/(app)/_shared/attachment-actions"
import {
  getAccount,
  listParentOptions,
  listAccountOpportunities,
  listAccountProjects,
  listAccountQuotations,
  type BillingAddress,
} from "../actions"
import { listSourceLeads } from "@/app/(app)/leads/actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { AccountDetailBody, type AccountDetailSection } from "./account-detail-body"

export default async function AccountDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [data, parentOptions, industries, countries, currencies, members, ctx, modules] =
    await Promise.all([
      getAccount(id),
      listParentOptions(id),
      listIndustries(),
      listCountries(),
      listCurrencies(),
      listMembers(),
      requireContext(),
      getEntitledModuleMap(),
    ])

  if (!data) notFound()
  const projectCodes = ctx.can(PERMISSIONS.OPPORTUNITY_VIEW) ? await listRelatedProjectCodes("account", id) : null
  const {
    account,
    parent,
    endUserAccount,
    children,
    contacts,
    pipelines,
    ownerName,
  } = data

  const [
    activity,
    documents,
    accountOpportunities,
    accountProjects,
    accountQuotations,
    sourceLeads,
  ] = await Promise.all([
    listEntityTimeline("account", id),
    listEntityDocuments("account", id),
    listAccountOpportunities(id),
    listAccountProjects(id),
    listAccountQuotations(id),
    listSourceLeads({ accountId: id }),
  ])
  const links = await pageLinkAccess({ projectCode: accountProjects.map((project) => project.projectCode) })

  // "New funnel" in the Funnels tab (account preset). Pure Reseller accounts
  // cannot own Opportunities/Funnels, so hide the shortcut on those pages.
  const canCreateFunnel = ctx.can(PERMISSIONS.OPPORTUNITY_CREATE) && !isPureResellerAccount(account)
  let newFunnelButton: React.ReactNode
  if (canCreateFunnel) {
    const [persons, members, funnelDefs] =
      await Promise.all([
        listPersonsWithAccount(id),
        listMembers(),
        listFunnelsWithStages(),
      ])
    const accountOptions = [
      {
        id: account.id,
        name: account.name,
        currency: account.currency,
        ownerMemberId: account.ownerMemberId,
        accountType: account.accountType,
        isCustomer: account.isCustomer,
      },
    ]
    newFunnelButton = (
      <OpportunityForm
        key="new-funnel"
        presetAccountId={account.id}
        accounts={accountOptions}
        persons={persons}
        members={members}
        pipelines={funnelDefs}
        currencies={currencies}
        trigger={
          <Button size="sm">
            <Plus className="size-4" />
            New funnel
          </Button>
        }
      />
    )
  }

// Salesforce-named field sections (SPEC §6). Account Information groups the
  // company/registration/owner fields; Address Information holds the billing
  // address. Only fields already fetched are included.
  const accountInformation: AccountDetailSection["fields"] = [
    { label: "Name", value: account.name, editKey: "name" },
    { label: "Currency", value: account.currency, editKey: "currency" },
    { label: "Code", value: account.code ?? "—", editKey: "code" },
    {
      label: "Type",
      editKey: "accountType",
      value: (
        <Badge key="account-type" variant="outline">
          {accountKindLabel(account)}
        </Badge>
      ),
    },
    { label: "Default end user", editKey: "endUserAccountId", value: endUserAccount ? <Link key="default-end-user" href={`/accounts/${endUserAccount.id}`} className="link">{endUserAccount.name}</Link> : "—" },
    { label: "Industry", value: account.industry ?? "—", editKey: "industry" },
    { label: "Phone", value: account.phone ?? "—", editKey: "phone" },
    { label: "Account owner", value: ownerName ?? "—", editKey: "owner" },
    {
      label: "Company registration number",
      value: account.registrationNumber ?? "—",
      editKey: "registrationNumber" as const,
    },
    {
      label: "Website",
      editKey: "website",
      value: account.website ? (
        <a
          key="website"
          href={account.website}
          target="_blank"
          rel="noreferrer"
          className="link"
        >
          {account.website}
        </a>
      ) : (
        "—"
      ),
    },
    {
      label: "Parent account",
      value: parent ? (
        <Link
          key="parent-account"
          href={`/accounts/${parent.id}`}
          className="link"
        >
          {parent.name}
        </Link>
      ) : (
        "—"
      ),
      editKey: "parent",
    },
    { label: "Created", value: formatDate(account.createdAt) },
  ]

  // One inline-editable row per structured subfield (the jsonb column can't
  // round-trip a single free-text blob).
  const billing = account.billingAddress as BillingAddress | null
  const addressInformation: AccountDetailSection["fields"] = [
    { label: "Street line 1", value: billing?.line1 ?? "—", editKey: "address.line1" },
    { label: "Street line 2", value: billing?.line2 ?? "—", editKey: "address.line2" },
    { label: "Country", value: billing?.country ?? "—", editKey: "address.country" },
    { label: "State/Province", value: billing?.state ?? "—", editKey: "address.state" },
    { label: "City/Town", value: billing?.city ?? "—", editKey: "address.city" },
    { label: "Postcode", value: billing?.postcode ?? "—", editKey: "address.postcode" },
  ]

  const sections: AccountDetailSection[] = [
    { title: "Account Information", fields: accountInformation },
    { title: "Address Information", fields: addressInformation },
  ]

  // Raw snapshot for the inline editors — updateAccount is full-replace, so
  // the client merges the one edited field into this.
  const record = {
    name: account.name,
    currency: account.currency,
    code: account.code,
    parentAccountId: account.parentAccountId,
    accountType: account.accountType,
    isCustomer: account.isCustomer,
    endUserAccountId: account.endUserAccountId,
    ownerMemberId: account.ownerMemberId,
    industry: account.industry,
    website: account.website,
    phone: account.phone,
    registrationNumber: account.registrationNumber,
    billingAddress: account.billingAddress as BillingAddress | null,
  }

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Accounts", href: "/accounts" },
            ...(parent ? [{ label: parent.name, href: `/accounts/${parent.id}` }] : []),
            { label: account.name },
          ]}
          title={account.name}
          badges={<Badge variant="outline">{accountKindLabel(account)}</Badge>}
          meta={
            <>
              {account.code ? <span className="font-mono">{account.code}</span> : null}
              {account.industry ? <span>{account.industry}</span> : null}
              {ownerName ? <span>Owner: {ownerName}</span> : null}
              <span>{account.currency}</span>
            </>
          }
        />
        <AccountDetailBody
          projectCodes={projectCodes ? <ProjectCodePanel key="project-codes" kind="account" recordId={id} initialPage={projectCodes} /> : null}
          projectCodeCount={projectCodes?.total}
          accountId={account.id}
          editAccount={account}
          countrySettings={countries}
          sections={sections}
          record={record}
          canEdit={data.canEdit}
          canVoidRelated={ctx.can(PERMISSIONS.OPPORTUNITY_VIEW) && ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE)}
          industries={industries}
          parentOptions={parentOptions}
          currencies={currencies}
          countries={countries.map((c) => c.name)}
          members={members}
          contacts={contacts}
          opportunities={accountOpportunities}
          pipelines={pipelines}
          projects={accountProjects}
          projectsEnabled={modules.projects}
          quotations={accountQuotations}
          sourceLeads={sourceLeads}
          links={links}
          childAccounts={children}
          activity={activity}
          documents={documents}
          newFunnelButton={newFunnelButton}
          canCreateQuotation={ctx.can(PERMISSIONS.QUOTATION_CREATE)}
          canCreateProject={
            modules.projects && ctx.can(PERMISSIONS.PROJECT_CREATE)
          }
        />
      </PageBody>
    </>
  )
}
