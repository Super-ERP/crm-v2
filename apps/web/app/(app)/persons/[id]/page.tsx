
import Link from "next/link"
import { listRelatedProjectCodes } from "@/app/(app)/_shared/project-code-actions"
import { ProjectCodePanel } from "@/app/(app)/_shared/project-code-panel"
import { notFound } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { RecordPageHeader } from "@/components/record-page-header"
import { Badge } from "@/components/ui/badge"
import { formatDate } from "@/lib/format"
import { requireContext } from "@/lib/server-context"
import { canManageAllRecords, ownsOrManages } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { withTenant } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { listAccountOptions } from "@/lib/lookups"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { listEntityTimeline } from "../../_shared/activity-actions"
import { listEntityDocuments } from "../../_shared/attachment-actions"
import { pageLinkAccess } from "@/server/services/record-link-access"
import { getPerson } from "../actions"
import { PersonDetailBody, type PersonDetailSection } from "./person-detail-body"

export default async function PersonDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const [data, accounts, ctx, modules] = await Promise.all([
    getPerson(id),
    listAccountOptions(),
    requireContext(),
    getEntitledModuleMap(),
  ])

  if (!data) notFound()
  const projectCodes = ctx.can(PERMISSIONS.OPPORTUNITY_VIEW) ? await listRelatedProjectCodes("person", id) : null
  const { person, accountName, funnels, projects } = data

  const [activity, documents] = await Promise.all([
    listEntityTimeline("person", id),
    listEntityDocuments("person", id),
  ])
  const links = await pageLinkAccess({ projectCode: projects.map((project) => project.projectCode) })

  // Salesforce-named field section (SPEC §7): a single "Contact Information"
  // section grouping the contact's own fields. Only fields already fetched are
  // included.
  const contactInformation: PersonDetailSection["fields"] = [
    { label: "First name", value: person.firstName, editKey: "firstName" },
    { label: "Last name", value: person.lastName ?? "—", editKey: "lastName" },
    { label: "Designation", value: person.title ?? "—", editKey: "title" },
    { label: "Department", value: person.department ?? "—", editKey: "department" },
    {
      label: "Email",
      editKey: "email",
      value: person.email ? (
        <a
          key="email"
          href={`mailto:${person.email}`}
          className="link"
        >
          {person.email}
        </a>
      ) : (
        "—"
      ),
    },
    { label: "Phone", value: person.phone ?? "—", editKey: "phone" },
    {
      label: "Account",
      editKey: "accountId",
      value: person.accountId ? (
        <Link
          key="account"
          href={`/accounts/${person.accountId}`}
          className="link"
        >
          {accountName ?? "—"}
        </Link>
      ) : (
        "—"
      ),
    },
    {
      label: "Primary",
      editKey: "isPrimary",
      value: person.isPrimary ? (
        <Badge key="primary" variant="secondary">Primary</Badge>
      ) : (
        "—"
      ),
    },
    { label: "Created", value: formatDate(person.createdAt) },
  ]

  const sections: PersonDetailSection[] = [
    { title: "Contact Information", fields: contactInformation },
  ]

  // Raw snapshot for the inline editors — updatePerson is full-replace, so
  // the client merges the one edited field into this.
  const record = {
    accountId: person.accountId,
    firstName: person.firstName,
    lastName: person.lastName,
    title: person.title,
    department: person.department,
    email: person.email,
    phone: person.phone,
    isPrimary: person.isPrimary,
  }

  const fullName = [person.firstName, person.lastName].filter(Boolean).join(" ")

  return (
    <>
      <PageBody>
        <RecordPageHeader
          breadcrumbs={[
            { label: "Contacts", href: "/persons" },
            ...(person.accountId && accountName
              ? [{ label: accountName, href: `/accounts/${person.accountId}` }]
              : []),
            { label: fullName },
          ]}
          title={fullName}
          badges={person.isPrimary ? <Badge variant="secondary">Primary</Badge> : null}
          meta={
            <>
              {person.title ? <span>{person.title}</span> : null}
              {person.department ? <span>{person.department}</span> : null}
              {person.email ? <span>{person.email}</span> : null}
            </>
          }
        />
        <PersonDetailBody
          projectCodes={projectCodes ? <ProjectCodePanel key="project-codes" kind="person" recordId={id} initialPage={projectCodes} /> : null}
          projectCodeCount={projectCodes?.total}
          personId={id}
          sections={sections}
          record={record}
          canEdit={
            ctx.can(PERMISSIONS.PERSON_UPDATE) &&
            (canManageAllRecords(ctx) ||
              person.ownerMemberId === ctx.memberId ||
              ownsOrManages(
                await withTenant(PERMISSIONS.PERSON_UPDATE, (tx, tctx) => manageableMemberIds(tx, tctx)),
                person.ownerMemberId ?? null
              ))
          }
          accounts={accounts}
          funnels={funnels}
          projects={projects}
          links={links}
          projectsEnabled={modules.projects}
          activity={activity}
          documents={documents}
        />
      </PageBody>
    </>
  )
}
