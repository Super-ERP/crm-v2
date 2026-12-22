"use client"

import * as React from "react"
import { contactRecordTabs } from "@/lib/crm-record-tabs"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useDirectRecord } from "@/hooks/use-direct-record"
import { RecordHeaderActions } from "@/components/record-header-actions"
import {
  InlineComboboxField,
  InlinePhoneField,
  InlineTextField,
} from "@/components/inline-field"
import Link from "next/link"
import type { ColumnDef } from "@tanstack/react-table"

import { Card, CardContent } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { TabsContent, TabsList } from "@/components/ui/tabs"
import {
  DataTable,
  SortableHeader,
  linkCell,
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
import { DealValue } from "@/components/deal-value"
import { dealValue } from "@/lib/deal-value"
import { StageBadge } from "@/app/(app)/funnel/stage-badge"
import {
  updatePerson,
  type PersonInput,
  type PersonOpportunity,
} from "../actions"

// Status pills render via the app-wide <StatusBadge> tone map.

/** Raw scalar fields the page marks inline-editable (Salesforce-style). */
export type PersonEditKey =
  | "firstName"
  | "lastName"
  | "title"
  | "department"
  | "email"
  | "phone"
  | "accountId"
  | "isPrimary"

export type PersonDetailSection = {
  title: string
  fields: { label: string; value: React.ReactNode; editKey?: PersonEditKey }[]
}

export type PersonDetailData = {
  projectCodes?: React.ReactNode
  projectCodeCount?: number
  personId: string
  sections: PersonDetailSection[]
  /** Raw field values — updatePerson is full-replace, so each inline save
   *  merges the one edited field into this snapshot. */
  record: PersonInput
  /** Gates every inline editor (PERSON_UPDATE, resolved server-side). */
  canEdit: boolean
  /** Account picker options for the linked-account inline combobox. */
  accounts: { id: string; name: string }[]
  funnels: PersonOpportunity[]
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
}

/** Contact detail: a highlights + related-links panel on the left; tabbed
 *  Funnels / Activity / Documents on the right. */
export function PersonDetailBody({
  personId,
  projectCodes,projectCodeCount,
  sections,
  record: initialRecord,
  canEdit,
  accounts,
  funnels,
  activity,
  documents,
}: PersonDetailData) {
  const availableTabs = contactRecordTabs(!!projectCodes)
  const [tab, setTab] = useRecordTab<string>("pipelines", availableTabs)
  const revalidate = `/persons/${personId}`


  const direct = useDirectRecord<PersonInput>({
    initial: initialRecord,
    onSave: (draft) => updatePerson(personId, draft),
  })
  const record = direct.record
  const saveField = (patch: Partial<PersonInput>) => direct.savePatch(patch)

  const accountOptions = React.useMemo(
    () => accounts.map((a) => ({ value: a.id, label: a.name })),
    [accounts]
  )
  const linkedAccount = accounts.find((a) => a.id === record.accountId)

  // Contacts don't own funnels/projects — those live on the linked account, so
  // the empty states point there.
  const accountLink = record.accountId ? (
    <Link href={`/accounts/${record.accountId}`} className="link text-sm">
      Go to account
    </Link>
  ) : undefined

  const funnelColumns = React.useMemo<ColumnDef<PersonOpportunity>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Funnel" />,
        cell: linkCell((r) => `/funnel/${r.id}`, (r) => r.name),
      },
      {
        id: "stage",
        header: "Stage",
        cell: ({ row }) =>
          row.original.stageName ? (
            <StageBadge
              kind={row.original.stageKind}
              name={row.original.stageName}
              probability={row.original.stageProbability}
            />
          ) : (
            "—"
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

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start">
      {/* Left column — contact highlights + related quick links */}
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="contact"
            eyebrow="Contact"
            actions={
              <RecordHeaderActions
                canEdit={canEdit}
                saving={direct.saving}
                voidTarget={canEdit ? { type: "person", id: personId } : undefined}
              />
            }
          />
          {direct.error ? <p role="alert" className="px-6 text-sm text-destructive">{direct.error}</p> : null}
          <CardContent className="grid gap-5 text-sm">
            {sections.map((section) => (
              <FieldSection key={section.title} title={section.title}>
                {section.fields.map((d) => {
                  const key = canEdit ? d.editKey : undefined
                  return (
                    <FieldRow key={d.label} label={d.label}>
                      {!key ? (
                        d.label === "Phone" ? (
                          <PhoneNumberDisplay value={record.phone} />
                        ) : d.label === "Primary" ? (
                          record.isPrimary ? "Yes" : "No"
                        ) : (
                          d.value
                        )
                      ) : key === "isPrimary" ? (
                        <Switch
                          checked={record.isPrimary ?? false}
                          onCheckedChange={(v) => { void saveField({ isPrimary: v }) }}
                          aria-label="Primary contact"
                        />
                      ) : key === "accountId" ? (
                        <InlineComboboxField
                          value={record.accountId}
                          label="account"
                          hasLink={Boolean(linkedAccount)}
                          display={
                            linkedAccount ? (
                              <Link href={`/accounts/${linkedAccount.id}`} className="link">
                                {linkedAccount.name}
                              </Link>
                            ) : undefined
                          }
                          options={accountOptions}
                          onSave={(next) => saveField({ accountId: next })}
                          searchPlaceholder="Search accounts…"
                          emptyMessage="No accounts found."
                        />
                      ) : key === "phone" ? (
                        <InlinePhoneField
                          value={record.phone}
                          onSave={(next) => saveField({ phone: next })}
                        />
                      ) : key === "email" ? (
                        <InlineTextField
                          value={record.email ?? ""}
                          type="email"
                          label="email"
                          href={record.email ? `mailto:${record.email}` : undefined}
                          onSave={(next) => saveField({ email: next || null })}
                        />
                      ) : (
                        <InlineTextField
                          value={record[key] ?? ""}
                          label={d.label.toLowerCase()}
                          allowEmpty={key !== "firstName"}
                          onSave={(next) =>
                            saveField(
                              key === "firstName" ? { firstName: next } : { [key]: next || null }
                            )
                          }
                        />
                      )}
                    </FieldRow>
                  )
                })}
              </FieldSection>
            ))}
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            { kind: "funnel", label: "Funnels", count: funnels.length, onSelect: () => setTab("pipelines") },
          ]}
        />
      </DetailAside>

      {/* Right column — tabbed related lists */}
      <DetailTabs value={tab} onValueChange={setTab}>
        <TabsList>
          <CountTab value="pipelines" count={funnels.length}>
            Funnels
          </CountTab>
          {availableTabs.includes("project-codes") ? <CountTab value="project-codes" count={projectCodeCount}>Project codes</CountTab> : null}
          <CountTab value="activity">Activity</CountTab>
          <CountTab value="documents" count={documents.length}>
            Documents
          </CountTab>
        </TabsList>

        <TabsContent value="pipelines" className="mt-4">
          <div>
          <p className="mb-3 text-xs text-muted-foreground">Funnels where this person is the primary contact. Account membership, owner-contact and sponsor roles do not add rows here.</p>
          <DataTable
            columns={funnelColumns}
            data={funnels}
            tableId="person-pipelines"
            searchColumn="name"
            searchPlaceholder="Search funnels…"
            emptyMessage="No Funnels with this person as primary contact."
            emptyDescription="Only the Funnel primary-contact relationship counts here."
            emptyAction={accountLink}
            pageSize={5}
          />
          </div>
        </TabsContent>

        {availableTabs.includes("project-codes") ? <TabsContent value="project-codes" className="mt-4">{projectCodes}</TabsContent> : null}

        <TabsContent value="activity" className="mt-4">
          <ActivityTimeline
            entityType="person"
            entityId={personId}
            items={activity}
            revalidate={revalidate}
          />
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <DocumentsSection
            uploadType="person"
            uploadId={personId}
            documents={documents}
            revalidate={revalidate}
          />
        </TabsContent>
      </DetailTabs>
    </div>
  )
}
