"use client"

import * as React from "react"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useRecordEditor } from "@/hooks/use-record-editor"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { DraftField, DraftSelect } from "@/components/draft-fields"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { TabsContent, TabsList } from "@/components/ui/tabs"
import { ActivityTimeline } from "@/components/activity/activity-timeline"
import { DocumentsSection } from "@/components/documents-section"
import {
  DetailAside,
  DetailCardHeader,
  DetailTabs,
  RelatedCard,
  CountTab,
  FieldRow,
} from "@/components/detail-page"
import { PROJECT_STATUS_OPTIONS } from "@/lib/status-meta"
import { ProjectSalesOrders } from "@/app/(app)/sales-orders/project-sales-orders"
import { updateProject } from "../actions"
import { MilestonesPanel } from "./milestones-panel"
import { BillingPanel } from "./billing-panel"
import type { ProjectBillingSummary } from "@/app/(app)/billing/actions"

/** Raw scalar fields the page marks inline-editable (Salesforce-style). */
type ProjectRecord = { name: string; startDate: string | null; value: string | null; status: string; quotationId: string | null; notes: string | null }

export type ProjectEditKey = "name" | "startDate" | "value" | "status" | "quotationId"

export type ProjectDetailData = {
  projectId: string
  fields: { label: string; value: React.ReactNode; editKey?: ProjectEditKey }[]
  /** Raw values behind the inline-editable fields (updateProject is patch-style). */
  record: ProjectRecord
  quotationOptions: { id: string; quoteNumber: string }[]
  notes: string | null
  milestones: React.ComponentProps<typeof MilestonesPanel>["milestones"]
  projectValue: string | null
  currency: string
  canManage: boolean
  salesOrders: React.ComponentProps<typeof ProjectSalesOrders>["orders"]
  /** Whether the sales-orders plugin is enabled (gates the Sales orders tab). */
  salesOrdersEnabled: boolean
  canSubmit: boolean
  canApprove: boolean
  activity: React.ComponentProps<typeof ActivityTimeline>["items"]
  documents: React.ComponentProps<typeof DocumentsSection>["documents"]
  /** Finance-module billing rollup; null when the module is off. */
  billing?: ProjectBillingSummary | null
}

/** Project detail: a details panel on the left; tabbed Milestones / Sales
 *  orders / Activity / Documents on the right. */
export function ProjectDetailBody({
  projectId,
  fields,
  record: initialRecord,
  notes: initialNotes,
  quotationOptions,
  milestones,
  projectValue,
  currency,
  canManage,
  salesOrders,
  salesOrdersEnabled,
  canSubmit,
  canApprove,
  activity,
  documents,
  billing = null,
}: ProjectDetailData) {
  const [tab, setTab] = useRecordTab<string>("milestones", ["milestones", ...(salesOrdersEnabled ? ["orders"] : []), ...(billing ? ["billing"] : []), "activity", "documents"])
  const revalidate = `/projects/${projectId}`

  const editor = useRecordEditor<ProjectRecord>({ initial: { ...initialRecord, notes: initialNotes }, onSave: (_draft, changes) => updateProject(projectId, changes) })
  const record = editor.record
  const notes = record.notes
  const saveField = editor.stage


  const statusItems = React.useMemo(
    () =>
      PROJECT_STATUS_OPTIONS.filter((option) => option.value !== "cancelled" || record.status === "cancelled").map((option) => ({
        value: option.value,
        label: option.label,
      })),
    [record.status]
  )
  const quotationItems = React.useMemo(
    () => [
      { value: "__none__", label: "No quotation" },
      ...(record.quotationId && !quotationOptions.some((option) => option.id === record.quotationId)
        ? [{ value: record.quotationId, label: "Current quotation" }]
        : []),
      ...quotationOptions.map((option) => ({ value: option.id, label: option.quoteNumber })),
    ],
    [record.quotationId, quotationOptions]
  )
  const quotationVal = record.quotationId ?? "__none__"

  return (
    <fieldset key={editor.session} disabled={editor.saving} className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start" onInputCapture={editor.markDirty}>
      {/* Left column — project details */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="project" eyebrow="Project" title="Details" actions={<RecordHeaderActions canEdit={canManage} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={canManage ? { type: "project", id: projectId } : undefined} />} />
          {editor.error ? <p role="alert" className="px-6 text-sm text-destructive">{editor.error}</p> : null}
          <CardContent className="grid gap-3 text-sm">
            {fields.map((d) => {
              const key = canManage && editor.editing ? d.editKey : undefined
              return (
                <FieldRow key={d.label} label={d.label}>
                  {!key ? (
                    d.value
                  ) : key === "status" ? (
                    <DraftSelect
                      value={record.status}
                      label="Status"
                      options={statusItems}
                      onChange={(next) => {
                        if (next) void saveField({ status: next })
                      }}
                    />
                  ) : key === "quotationId" ? (
                    <DraftSelect
                      value={quotationVal}
                      label="Quotation"
                      options={quotationItems}
                      onChange={(next) => {
                        void saveField({ quotationId: !next || next === "__none__" ? null : next })
                      }}
                    />
                  ) : key === "value" ? (
                    <DraftField value={record.value ?? ""} type="number" label="value" onChange={next => saveField({ value: next || null })} />
                  ) : key === "startDate" ? (
                    <DraftField
                      value={record.startDate ?? ""}
                      type="date"
                      label="start date"
                      onChange={(next) => saveField({ startDate: next || null })}
                    />
                  ) : (
                    <DraftField
                      value={record.name}
                      label="name"
                      onChange={(next) => saveField({ name: next })}
                    />
                  )}
                </FieldRow>
              )
            })}
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            { kind: "milestone", label: "Milestones", count: milestones.length, onSelect: () => setTab("milestones") },
            ...(salesOrdersEnabled
              ? [{ kind: "salesOrder" as const, label: "Sales orders", count: salesOrders.length, onSelect: () => setTab("orders") }]
              : []),
            { kind: "document", label: "Documents", count: documents.length, onSelect: () => setTab("documents") },
          ]}
        />

        {notes || canManage ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Notes</CardTitle>
            </CardHeader>
            <CardContent>
              {canManage && editor.editing ? (
                <DraftField
                  value={notes ?? ""}
                  multiline
                  label="notes"
                  onChange={(next) => saveField({ notes: next || null })}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap text-muted-foreground">
                  {notes}
                </p>
              )}
            </CardContent>
          </Card>
        ) : null}
      </DetailAside>

      {/* Right column — tabbed related lists */}
      <DetailTabs value={tab} onValueChange={setTab}>
        <TabsList>
          <CountTab value="milestones" count={milestones.length}>
            Milestones
          </CountTab>
          {salesOrdersEnabled ? (
            <CountTab value="orders" count={salesOrders.length}>
              Sales orders
            </CountTab>
          ) : null}
          {billing ? (
            <CountTab value="billing" count={billing.docs.length}>
              Billing
            </CountTab>
          ) : null}
          <CountTab value="activity">Activity</CountTab>
          <CountTab value="documents" count={documents.length}>
            Documents
          </CountTab>
        </TabsList>

        <TabsContent value="milestones" className="mt-4">
          <MilestonesPanel
            projectId={projectId}
            milestones={milestones}
            projectValue={projectValue}
            currency={currency}
            canManage={canManage}
          />
        </TabsContent>

        {salesOrdersEnabled ? (
          <TabsContent value="orders" className="mt-4">
            <ProjectSalesOrders
              projectId={projectId}
              orders={salesOrders}
              canSubmit={canSubmit}
              canApprove={canApprove}
            />
          </TabsContent>
        ) : null}

        {billing ? (
          <TabsContent value="billing" className="mt-4">
            <BillingPanel
              summary={billing}
            />
          </TabsContent>
        ) : null}

        <TabsContent value="activity" className="mt-4">
          <ActivityTimeline
            entityType="project"
            entityId={projectId}
            items={activity}
            revalidate={revalidate}
          />
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <DocumentsSection
            uploadType="project"
            uploadId={projectId}
            documents={documents}
            revalidate={revalidate}
          />
        </TabsContent>
      </DetailTabs>
    </fieldset>
  )
}
