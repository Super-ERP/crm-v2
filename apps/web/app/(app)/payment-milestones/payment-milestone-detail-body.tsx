"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { showActionError } from "@/lib/show-action-error"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Input } from "@/components/ui/input"
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "@/components/ui/select"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { CRM_TERMS } from "@/lib/crm-terminology"
import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { BILLING_MONTHS } from "@/lib/billing-schedule"
import { canRevertInvoicedMilestone, MILESTONE_PHASE_OPTIONS } from "@/lib/payment-milestone-lifecycle"
import * as React from "react"
import { RecordHeaderActions } from "@/components/record-header-actions"
import { useRecordEditor } from "@/hooks/use-record-editor"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  DetailAside,
  DetailCardHeader,
  FieldRow,
  FieldSection,
  RelatedCard,
} from "@/components/detail-page"
import { RecordReference } from "@/components/record-reference"
import { canOpenRecord, type LinkAccess } from "@/lib/record-link-access"
import { InlineValue } from "@/components/inline-value"
import { StagePathView, type PathStep } from "@/components/stage-path-view"
import { formatDate, formatMoney } from "@/lib/format"
import {
  revertMilestoneInvoiced,
  updateFunnelMilestone,
  type PaymentMilestoneDetail,
} from "./actions"
import { requestReversalAction } from "@/app/(app)/approvals/reversal-actions"

/** Planning-only milestone detail. Finance documents are intentionally absent. */
export function PaymentMilestoneDetailBody({
  milestone: initial,
  links,
  funnelProducts = [],
  accountFamily = [],
  canManage,
  canReverse,
}: {
  milestone: PaymentMilestoneDetail
  links?: LinkAccess
  funnelProducts?: { id: string; productId?: string | null; description: string; totalPrice: string }[]
  accountFamily?: { id: string; name: string; label?: string }[]
  canManage: boolean
  canReverse?: boolean
}) {
  const router = useRouter()
  const permissions = usePermissions()
  const canViewQuote = permissions.has(PERMISSIONS.QUOTATION_VIEW)
  const resolvedCanReverse = canReverse ?? permissions.has(PERMISSIONS.FINANCE_REVERSE)
  const editor = useRecordEditor({ initial, onSave: async (_draft, changes) => updateFunnelMilestone(initial.id, changes) })
  const milestone = editor.record
  const productOptions = funnelProducts.length ? funnelProducts : (milestone.funnelProducts ?? [])
  const catalogProductId = funnelProducts.find((p) => p.id === milestone.opportunityProductId)?.productId
  const familyOptions = accountFamily.length ? accountFamily : (milestone.accountFamily ?? [])
  const resolvedProductDescription =
    productOptions.find((p) => p.id === milestone.opportunityProductId)?.description ??
    milestone.funnelProductDescription ??
    null
  const resolvedAccountName =
    familyOptions.find((a) => a.id === milestone.accountId)?.name ?? milestone.accountName ?? null
  const plannedMoney = (amount: string) => milestone.currency ? formatMoney(amount, milestone.currency) : `${amount} (currency unavailable)`
  const saveField = (
    patch: Partial<
      Pick<
        PaymentMilestoneDetail,
        | "soNumber"
        | "amount"
        | "title"
        | "dueDate"
        | "description"
        | "expectedInvoiceMonth"
        | "expectedInvoiceYear"
        | "opportunityProductId"
        | "accountId"
      >
    >
  ) => {
    editor.stage(patch)
  }
  const [pending, startTransition] = React.useTransition()
  const [markInvoicedOpen, setMarkInvoicedOpen] = React.useState(false)
  const [revertOpen, setRevertOpen] = React.useState(false)
  const [revertReason, setRevertReason] = React.useState("")
  const [requestRevertOpen, setRequestRevertOpen] = React.useState(false)
  const [requestRevertReason, setRequestRevertReason] = React.useState("")
  const canRevert =
    canManage &&
    canRevertInvoicedMilestone({
      status: milestone.status,
      hasActiveFinanceDocs: !!milestone.hasFinanceHistory,
      canReverse: resolvedCanReverse,
    })
  const canRequestRevert =
    canManage &&
    !canRevert &&
    milestone.status === "invoiced" &&
    !milestone.hasFinanceHistory
  const historyLocked = milestone.status === "invoiced" || !!milestone.hasFinanceHistory
  const editable = canManage && !historyLocked
  const canEditPeriod = canManage && editor.editing
  const canEditAmount = editable && editor.editing
  const phase = milestone.status === "invoiced" ? "invoiced" : (milestone.phase ?? "planned")
  const currentIndex = MILESTONE_PHASE_OPTIONS.findIndex((option) => option.value === phase)
  const steps: PathStep[] = MILESTONE_PHASE_OPTIONS.map(({ value, label }, index) => ({
    id: value,
    label,
    // Invoiced is terminal: once reached it shows as completed, not in progress.
    state:
      index < currentIndex || (index === currentIndex && index === MILESTONE_PHASE_OPTIONS.length - 1)
        ? "done"
        : index === currentIndex
          ? "current"
          : "upcoming",
    tone: "default",
  }))

  return (
    <fieldset disabled={editor.saving} className="grid min-w-0 gap-4 border-0 p-0 lg:grid-cols-3 lg:items-start">
      <DetailAside>
        <Card>
          <DetailCardHeader
            kind="milestone"
            eyebrow="Payment milestone"
            title={milestone.title}
            actions={<RecordHeaderActions canEdit={canManage} editing={editor.editing} saving={editor.saving} onEdit={editor.start} onSave={editor.save} onCancel={editor.cancel} />}
          />
          <CardContent key={editor.session} onChangeCapture={editor.markDirty} className="grid gap-3">
            <p className="text-sm text-muted-foreground">Planned amount (excl. tax)</p>
            {canEditAmount ? (
              <InlineValue
                value={milestone.amount}
                display={
                  <span className="text-2xl font-semibold tabular-nums">
                    {plannedMoney(milestone.amount)}
                  </span>
                }
                formatDraft={(value) => (
                  <span className="text-2xl font-semibold tabular-nums">
                    {plannedMoney(value || "0")}
                  </span>
                )}
                type="number"
                title="Click to edit amount"
                onSave={(next) => saveField({ amount: next })}
              />
            ) : (
              <div
                className="text-2xl font-semibold tabular-nums"
                title={
                  canManage && milestone.status === "invoiced"
                    ? "Amount is locked once the milestone is invoiced."
                    : undefined
                }
              >
                {plannedMoney(milestone.amount)}
              </div>
            )}
            {canViewQuote && milestone.quotationId ? <Link className="link text-sm" href={`/quotations/${milestone.quotationId}?tab=milestones`}>Edit payment plan</Link> : null}
            {historyLocked ? <p className="text-xs text-muted-foreground">Finance history is locked. Expected invoice month/year and BOM item can still be updated.</p> : null}
          </CardContent>
        </Card>

        <RelatedCard
          items={[
            ...(milestone.funnelId
              ? [{ kind: "funnel" as const, label: milestone.funnelName || "Funnel", href: `/funnel/${milestone.funnelId}?tab=milestones` }]
              : []),
            ...(milestone.projectId && canOpenRecord(links, "project", milestone.projectId)
              ? [{ kind: "project" as const, label: "Project", href: `/projects/${milestone.projectId}` }]
              : []),
            ...(canViewQuote && milestone.quotationId
              ? [{ kind: "quotation" as const, label: milestone.quoteNumber || "Quotation", href: `/quotations/${milestone.quotationId}?tab=milestones` }]
              : []),
          ]}
        />
      </DetailAside>

      <div className="grid gap-4 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Workflow actions</CardTitle>
          </CardHeader>
          <CardContent>
            <StagePathView steps={steps} />
            <p className="mt-3 text-sm text-muted-foreground">This status records planning progress only; it does not create an invoice or record payment. Manage invoice and receipt evidence in Billing.</p>
            {canManage && milestone.status === "pending_invoicing" ? (
              <AlertDialog open={markInvoicedOpen} onOpenChange={setMarkInvoicedOpen}>
                <AlertDialogTrigger
                  render={
                    <Button className="mt-4" disabled={pending || editor.editing}>
                      Mark invoiced
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Mark milestone as invoiced?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This marks &ldquo;{milestone.title}&rdquo; ({plannedMoney(milestone.amount)}) as invoiced and locks its amount and title. Only forecast month/year and product links remain editable unless reverted by Finance/Admin.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={pending}
                      onClick={(e) => {
                        e.preventDefault()
                        startTransition(async () => {
                          const res = await updateFunnelMilestone(milestone.id, { status: "invoiced" })
                          if (!res.ok) {
                            showActionError(res)
                            return
                          }
                          toast.success("Milestone marked as invoiced")
                          setMarkInvoicedOpen(false)
                          router.refresh()
                        })
                      }}
                    >
                      {pending ? "Saving…" : "Mark invoiced"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {canRevert ? (
              <AlertDialog open={revertOpen} onOpenChange={setRevertOpen}>
                <AlertDialogTrigger
                  render={
                    <Button variant="outline" className="mt-4" disabled={pending || editor.editing}>
                      Undo invoiced
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Undo invoiced on this milestone?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This unlocks &ldquo;{milestone.title}&rdquo; ({plannedMoney(milestone.amount)}) so it can be edited, split, or removed from the payment schedule.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <div className="grid gap-2">
                    <Label htmlFor={`revert-reason-${milestone.id}`} required>
                      Reason for reversal
                    </Label>
                    <Textarea
                      id={`revert-reason-${milestone.id}`}
                      value={revertReason}
                      onChange={(e) => setRevertReason(e.target.value)}
                      placeholder="Why is this invoiced marking being reversed?"
                      maxLength={500}
                      rows={3}
                      disabled={pending}
                    />
                  </div>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>Back</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={pending || revertReason.trim().length < 3}
                      onClick={(e) => {
                        e.preventDefault()
                        startTransition(async () => {
                          const res = await revertMilestoneInvoiced(milestone.id, revertReason.trim())
                          if (!res.ok) {
                            showActionError(res)
                            return
                          }
                          toast.success("Milestone is no longer marked invoiced")
                          setRevertOpen(false)
                          setRevertReason("")
                          router.refresh()
                        })
                      }}
                    >
                      {pending ? "Undoing…" : "Undo invoiced"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
            {canRequestRevert ? (
              <AlertDialog open={requestRevertOpen} onOpenChange={setRequestRevertOpen}>
                <AlertDialogTrigger
                  render={
                    <Button variant="outline" className="mt-4" disabled={pending || editor.editing}>
                      Request undo invoiced
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Request undo invoiced?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Sends a reversal request to an authorised financial reviewer in Approvals. Nothing changes until approved.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <div className="grid gap-2">
                    <Label htmlFor={`request-revert-reason-${milestone.id}`} required>
                      Reason for reversal
                    </Label>
                    <Textarea
                      id={`request-revert-reason-${milestone.id}`}
                      value={requestRevertReason}
                      onChange={(e) => setRequestRevertReason(e.target.value)}
                      placeholder="Why should this invoiced milestone be reverted?"
                      maxLength={2000}
                      rows={3}
                      disabled={pending}
                    />
                  </div>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>Back</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      disabled={pending || requestRevertReason.trim().length < 3}
                      onClick={(e) => {
                        e.preventDefault()
                        startTransition(async () => {
                          const res = await requestReversalAction({
                            kind: "revert_invoiced",
                            entityId: milestone.id,
                            reason: requestRevertReason.trim(),
                          })
                          if (!res.ok) {
                            showActionError(res)
                            return
                          }
                          toast.success(
                            res.data.completedDirectly
                              ? "Milestone is no longer marked invoiced"
                              : "Reversal request sent for approval"
                          )
                          setRequestRevertOpen(false)
                          setRequestRevertReason("")
                          router.refresh()
                        })
                      }}
                    >
                      {pending ? "Submitting…" : "Submit request"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Planning details</CardTitle>
          </CardHeader>
          <CardContent key={editor.session} onChangeCapture={editor.markDirty}>
            <div className="grid gap-6">
              <FieldSection title="Payment Milestone">
                <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
                  {editor.editing ? <>{/* Name is already the record heading in read mode. */}                  <FieldRow label="Name">
                    {editable && editor.editing ? (
                      <InlineValue
                        value={milestone.title}
                        display={milestone.title}
                        title="Click to edit name"
                        onSave={(next) => {
                          if (!next.trim()) return
                          return saveField({ title: next })
                        }}
                      />
                    ) : (
                      milestone.title
                    )}
                  </FieldRow>
</> : null}
                  <FieldRow label="Expected invoice month">
                    {canEditPeriod ? <Select value={milestone.expectedInvoiceMonth || null} onValueChange={month=>saveField({expectedInvoiceMonth:month || ""})} items={BILLING_MONTHS.map(month=>({value:month,label:month}))}><SelectTrigger width="full" aria-label="Expected invoice month"><SelectValue placeholder="Select month"/></SelectTrigger><SelectContent alignItemWithTrigger={false}>{BILLING_MONTHS.map(month=><SelectItem key={month} value={month}>{month}</SelectItem>)}</SelectContent></Select> : milestone.expectedInvoiceMonth || "Not set"}
                  </FieldRow>
                  <FieldRow label="Expected invoice year">
                    {canEditPeriod ? <InlineValue type="number" value={String(milestone.expectedInvoiceYear ?? "")} display={milestone.expectedInvoiceYear ?? "Not set"} onSave={year => saveField({ expectedInvoiceYear: Number(year) })} /> : milestone.expectedInvoiceYear || "Not set"}
                  </FieldRow>
                  <FieldRow label="BOM item">
                    {canManage && editor.editing && productOptions.length > 0 ? (
                      <Select
                        value={milestone.opportunityProductId || "__none__"}
                        onValueChange={(value) => saveField({ opportunityProductId: value === "__none__" ? null : value })}
                        items={[
                          { value: "__none__", label: "Whole deal (flexible)" },
                          ...productOptions.map((prod) => ({ value: prod.id, label: prod.description })),
                        ]}
                      >
                        <SelectTrigger width="full" aria-label="BOM item">
                          <SelectValue placeholder="Whole deal (flexible)" />
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          <SelectItem value="__none__">Whole deal (flexible)</SelectItem>
                          {productOptions.map((prod) => (
                            <SelectItem key={prod.id} value={prod.id}>{prod.description}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      canOpenRecord(links, "product", catalogProductId)
                        ? <RecordReference href={`/products/${catalogProductId}`} label={resolvedProductDescription || "View product"} />
                        : resolvedProductDescription || "Whole deal (flexible)"
                    )}
                  </FieldRow>
                  {familyOptions.length > 1 || resolvedAccountName ? (
                    <FieldRow label="Subaccount">
                      {editable && editor.editing && familyOptions.length > 1 ? (
                        <Select
                          value={milestone.accountId || "__none__"}
                          onValueChange={(value) => saveField({ accountId: value === "__none__" ? null : value })}
                          items={[
                            { value: "__none__", label: "Default customer" },
                            ...familyOptions.map((acc) => ({ value: acc.id, label: acc.label ?? acc.name })),
                          ]}
                        >
                          <SelectTrigger width="full" aria-label="Subaccount">
                            <SelectValue placeholder="Default customer" />
                          </SelectTrigger>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectItem value="__none__">Default customer</SelectItem>
                            {familyOptions.map((acc) => (
                              <SelectItem key={acc.id} value={acc.id}>{acc.label ?? acc.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        resolvedAccountName && milestone.accountId
                          ? <RecordReference href={`/accounts/${milestone.accountId}`} label={resolvedAccountName} available={canOpenRecord(links, "account", milestone.accountId)} />
                          : resolvedAccountName || "Default customer"
                      )}
                    </FieldRow>
                  ) : null}
                  <FieldRow label="Finance SO number">
                    {editable && editor.editing ? <Input aria-label="Finance SO number" maxLength={100} value={milestone.soNumber ?? ""} onChange={event => saveField({soNumber: event.target.value || null})}/> : milestone.soNumber || "—"}
                  </FieldRow>
                  <details open={editor.editing} className="border-t pt-3 sm:col-span-2"><summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Remarks &amp; Due Date</summary><div className="mt-4 grid gap-4 sm:grid-cols-2">                  <FieldRow label="Payment due date">
                    {editable && editor.editing ? (
                      <Input aria-label="Payment due date" type="date" value={milestone.dueDate ?? ""} onChange={event=>saveField({dueDate:event.target.value || null})}/>
                    ) : (
                      formatDate(milestone.dueDate)
                    )}
                  </FieldRow>
                  <FieldRow label="Remarks" className="sm:col-span-2">
                    {editable && editor.editing ? (
                      <Textarea aria-label="Remarks" rows={3} maxLength={4000} placeholder="Add remarks…" value={milestone.description ?? ""} onChange={event=>saveField({description:event.target.value || null})}/>
                    ) : (
                      <span className="whitespace-pre-wrap">
                        {milestone.description || "—"}
                      </span>
                    )}
                  </FieldRow><FieldRow label={CRM_TERMS.productCategory}>{milestone.productCategory || "Not set"}</FieldRow><FieldRow label={CRM_TERMS.productSubcategory}>{milestone.productSubcategory || "Not set"}</FieldRow></div></details>
                </div>
              </FieldSection>
            </div>
          </CardContent>
        </Card>
      </div>
    </fieldset>
  )
}
