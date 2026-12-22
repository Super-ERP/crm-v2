"use client"

import * as React from "react"
import { useRecordTab } from "@/hooks/use-record-tab"
import { useRecordEditor } from "@/hooks/use-record-editor"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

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
import type { InlineValue } from "@/components/inline-value"
import { PROJECT_STATUS_OPTIONS } from "@/lib/status-meta"
import { formatDate } from "@/lib/format"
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
  const statusLabel = statusItems.find((option) => option.value === record.status)?.label ?? record.status
  const quotationVal = record.quotationId ?? "__none__"
  const quotationLabel = quotationItems.find((option) => option.value === quotationVal)?.label ?? "No quotation"

  return (
    <fieldset key={editor.session} disabled={editor.saving} className="grid min-w-0 gap-4 lg:grid-cols-3 lg:items-start" onInputCapture={editor.markDirty}>
      {/* Left column — project details */}
      <DetailAside>
        <Card>
          <DetailCardHeader kind="project" eyebrow="Project" title={record.name} actions={<RecordHeaderActions canEdit={canManage} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} voidTarget={canManage ? { type: "project", id: projectId } : undefined} />} />
          {editor.error ? <p role="alert" className="px-6 text-sm text-destructive">{editor.error}</p> : null}
          <CardContent className="grid gap-3 text-sm">
            {fields.map((d) => {
              const key = canManage && editor.editing ? d.editKey : undefined
              return (
                <FieldRow key={d.label} label={d.label}>
                  {!key ? (
                    d.value
                  ) : key === "status" ? (
                    <Select
                      value={record.status}
                      onValueChange={(next) => {
                        if (next) void saveField({ status: next })
                      }}
                      items={statusItems}
                    >
                      <SelectTrigger width="full" aria-label="Status">
                        <SelectValue>{statusLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        {statusItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : key === "quotationId" ? (
                    <Select
                      value={quotationVal}
                      onValueChange={(next) => {
                        void saveField({ quotationId: !next || next === "__none__" ? null : next })
                      }}
                      items={quotationItems}
                    >
                      <SelectTrigger width="full" aria-label="Quotation">
                        <SelectValue>{quotationLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        {quotationItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : key === "value" ? (
                    <DraftValue value={record.value ?? ""} display={record.value ?? "—"} type="number" title="Click to edit value" onSave={next => saveField({ value: next || null })} />
                  ) : key === "startDate" ? (
                    <DraftValue
                      value={record.startDate ?? ""}
                      display={formatDate(record.startDate)}
                      formatDraft={(v) => (v ? formatDate(v) : "—")}
                      type="date"
                      title="Click to edit start date"
                      onSave={(next) => saveField({ startDate: next || null })}
                    />
                  ) : (
                    <DraftValue
                      value={record.name}
                      display={record.name}
                      title="Click to edit name"
                      onSave={(next) => {
                        return saveField({ name: next })
                      }}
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
                <DraftValue
                  value={notes ?? ""}
                  multiline
                  display={
                    <span className="text-sm whitespace-pre-wrap text-muted-foreground">
                      {notes || "Add notes"}
                    </span>
                  }
                  title="Click to edit notes"
                  onSave={(next) => saveField({ notes: next || null })}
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

/** Controlled scalar input: all edits belong to the record's Save/Cancel draft. */
function DraftValue({ value, type = "text", multiline, title, onSave }: React.ComponentProps<typeof InlineValue>) {
  const props = { value, "aria-label": title?.replace(/^Click to (edit|change) /, ""), onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { void onSave(event.target.value) } }
  return multiline ? <Textarea {...props} rows={3} /> : <Input {...props} type={type} step={type === "number" ? "0.01" : undefined} />
}
