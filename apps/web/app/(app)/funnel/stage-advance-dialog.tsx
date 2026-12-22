"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowLeft, ChevronRight } from "lucide-react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { showActionError } from "@/lib/show-action-error"
import { useAppQuery } from "@/hooks/use-app-query"
import {
  missingFromKeys,
  requiresCloseRemarks,
  closeRemarksLabel,
  stagesRequiredBefore,
  requiredKeysForStages,
  isRollbackTransition,
  requiresApprovalForTransition,
  requiresTransitionReason,
  type StageGate,
  type CustomFunnelField,
} from "@/lib/stage-gate"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { canSeeMarkAsWon, closedWonRoute } from "@/lib/quotation-won"
import { isQuotationLapsed } from "@/lib/quotation-role-rules"
import { businessToday } from "@/lib/dates"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import { MarkWonFlow, StepProgress } from "@/app/(app)/quotations/mark-won-dialog"
import { MissingStageFieldsForm } from "@/components/missing-stage-fields-form"
import { StatusCallout } from "@/components/status-callout"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { AttachmentUpload } from "@/components/attachments/attachment-upload"
import { formatPercent } from "@/lib/format"
import type { PpvvcPatch } from "@/lib/ppvvc"
import { StageBadge } from "./stage-badge"
import { requiresCommitSetup, type ProjectCodeChoice } from "@/lib/commit-stage"
import { ProjectCodePicker } from "@/components/project-code-picker"
import { MilestoneAllocation } from "@/components/payment-milestone-table"
import { BillingScheduleEditor, type ScheduleErrors } from "@/components/billing-schedule-editor"
import { BILLING_MONTHS, validateBillingSchedule, type BillingScheduleInput } from "@/lib/billing-schedule"
import { getCommitSetup, getStageAdvanceContext, type StageAdvanceContext } from "./commit-setup-actions"
import { advanceStageAction, canMoveStageDirectly } from "./actions"
import { selectableTargets } from "./stage-transitions"

type Stage = {
  id: string
  code: string
  name: string
  kind: string
  probability: string
  sortOrder: number
  requiresApprovalToEnter: boolean
  /** Configurable entry requirements (field keys) for this stage. */
  requiredFields: string[]
}

/** The Funnel's Primary quotation and what the viewer may do with it (JIE-113). */
export type StageWonQuotation = {
  id: string
  quoteNumber: string
  status: QuotationStatus
  validUntil: string | null
  /** The viewer holds `quotation.accept`. */
  canMarkWon: boolean
  /** `quotation.manage_any`. */
  manageAny: boolean
  canCreateRevision: boolean
  canCreateProject: boolean
  projectNatures: { code: string; name: string }[]
}

export type AdvanceStepId =
  | "target"
  | "won_quote"
  | "won"
  | "missing"
  | "project_code"
  | "payment_plan"
  | "confirm"

const ADVANCE_STEP_LABEL: Record<AdvanceStepId, string> = {
  target: "Stage",
  won_quote: "Quotation",
  won: "Mark Won",
  missing: "Details",
  project_code: "Project Code",
  payment_plan: "Payment Plan",
  confirm: "Confirm",
}

/** Pure step resolver for the hybrid stepped Stage Advance flow. */
export function computeAdvanceSteps({
  hasPreselectedTarget,
  hasMissingFields,
  commitRequired,
  showReason,
  wonMode,
  needsQuotePicker = false,
}: {
  hasPreselectedTarget: boolean
  hasMissingFields: boolean
  commitRequired: boolean
  showReason: boolean
  wonMode: boolean
  needsQuotePicker?: boolean
}): AdvanceStepId[] {
  const steps: AdvanceStepId[] = []
  if (!hasPreselectedTarget) steps.push("target")
  if (wonMode) {
    if (needsQuotePicker) steps.push("won_quote")
    steps.push("won")
    return steps
  }
  if (hasMissingFields) steps.push("missing")
  if (commitRequired) {
    steps.push("project_code")
    steps.push("payment_plan")
  }
  if (showReason || steps.length === 0 || !commitRequired) {
    steps.push("confirm")
  }
  return steps
}

function displayStageTitle(s: Stage): string {
  if (s.kind === "WON" || s.kind === "LOST") return s.name
  return s.name.toLowerCase().startsWith(s.code.toLowerCase() + " —")
    ? s.name
    : `${s.code} — ${s.name}`
}

export function StageAdvanceDialog({
  funnelId,
  currentStageId,
  stages,
  trigger,
  open: openProp,
  onOpenChange,
  initialTargetStageId,
  gate,
  skipPpvvc = false,
  wonQuotation,
  eligibleWonQuotations,
  pendingRevisionQuote,
}: {
  funnelId: string
  currentStageId: string
  stages: Stage[]
  trigger?: React.ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  initialTargetStageId?: string
  gate?: StageGate
  customFieldDefs?: CustomFunnelField[]
  customValues?: Record<string, string>
  opportunityId?: string
  opportunityName?: string
  ppvvc?: PpvvcPatch | null
  canEditPpvvc?: boolean
  skipPpvvc?: boolean
  wonQuotation?: StageWonQuotation | null
  eligibleWonQuotations?: StageWonQuotation[]
  pendingRevisionQuote?: { id: string; quoteNumber: string } | null
}) {
  const router = useRouter()
  const contentRef = React.useRef<HTMLDivElement>(null)
  const focusError = () =>
    requestAnimationFrame(() => {
      const root = contentRef.current
      const target =
        root?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
        root?.querySelector<HTMLElement>("[data-validation-summary]")
      target?.focus()
    })

  const [openState, setOpenState] = React.useState(false)
  const isControlled = openProp !== undefined
  const open = isControlled ? openProp : openState
  const setOpen = React.useCallback(
    (o: boolean) => {
      if (!isControlled) setOpenState(o)
      onOpenChange?.(o)
    },
    [isControlled, onOpenChange]
  )

  const [targetStageId, setTargetStageId] = React.useState(initialTargetStageId ?? "")
  const [stepId, setStepId] = React.useState<AdvanceStepId | null>(null)
  const [changingStage, setChangingStage] = React.useState(false)
  const [reason, setReason] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [approvalRequestId, setApprovalRequestId] = React.useState<string | null>(null)
  const [refreshedContext, setRefreshedContext] = React.useState<{ funnelId: string; data: StageAdvanceContext } | null>(null)
  const [attempted, setAttempted] = React.useState(false)
  const [validationError, setValidationError] = React.useState("")
  const [projectCodeChoice, setProjectCodeChoice] = React.useState<ProjectCodeChoice | null>(null)
  const [billingSchedule, setBillingSchedule] = React.useState<BillingScheduleInput[] | undefined>(undefined)
  const [selectedWonQuoteId, setSelectedWonQuoteId] = React.useState("")

  const ordered = React.useMemo(
    () => [...stages].sort((a, b) => a.sortOrder - b.sortOrder),
    [stages]
  )
  const selectable = selectableTargets(ordered, currentStageId)
  const target = ordered.find((s) => s.id === targetStageId)
  const from = ordered.find((s) => s.id === currentStageId)
  const rollback = !!from && !!target && isRollbackTransition(from, target)

  const directQuery = useAppQuery({
    queryKey: ["can-move-stage-directly"],
    queryFn: () => canMoveStageDirectly(),
    enabled: open,
    staleTime: 30_000,
    retry: false,
  })
  const movesDirectly = Boolean(directQuery.data)
  const needsApproval = !!from && !!target && requiresApprovalForTransition(from, target, ordered) && !movesDirectly
  const commitRequired = !!from && !!target && !rollback && requiresCommitSetup(from, target, ordered)

  const setupQuery = useAppQuery({
    queryKey: ["commit-setup", funnelId],
    queryFn: () => getCommitSetup(funnelId),
    enabled: open && commitRequired,
    staleTime: 0,
    retry: false,
  })
  const setup = setupQuery.data ?? null
  const setupError = setupQuery.error instanceof Error
    ? setupQuery.error.message
    : setupQuery.isError
      ? "Could not load commit requirements"
      : ""
  const effectiveProjectCodeChoice = projectCodeChoice ?? (setup?.code ? { mode: "existing" as const, code: setup.code } : null)

  const needsContext = gate === undefined
  const contextQuery = useAppQuery<StageAdvanceContext>({
    queryKey: ["stage-advance-context", funnelId],
    queryFn: () => getStageAdvanceContext(funnelId),
    enabled: open && needsContext,
    staleTime: 0,
    retry: false,
  })
  const fetchedContext = React.useMemo(
    () =>
      refreshedContext?.funnelId === funnelId
        ? refreshedContext
        : contextQuery.data
          ? { funnelId, data: contextQuery.data }
          : null,
    [refreshedContext, contextQuery.data, funnelId]
  )
  const contextError = contextQuery.error instanceof Error
    ? contextQuery.error.message
    : contextQuery.isError
      ? "Could not load stage requirements"
      : ""
  const contextReady = !needsContext || fetchedContext?.funnelId === funnelId
  const contextLoading = open && needsContext && !contextReady && !contextError

  const resolvedGate =
    refreshedContext?.funnelId === funnelId
      ? refreshedContext.data.gate
      : (gate ?? (fetchedContext?.funnelId === funnelId ? fetchedContext.data.gate : undefined))
  const resolvedEligibleQuotes = React.useMemo(
    () =>
      eligibleWonQuotations !== undefined
        ? eligibleWonQuotations
        : wonQuotation !== undefined
          ? wonQuotation
            ? [wonQuotation]
            : []
          : fetchedContext?.funnelId === funnelId
            ? fetchedContext.data.eligibleWonQuotations
            : [],
    [eligibleWonQuotations, wonQuotation, fetchedContext, funnelId]
  )
  const resolvedPendingRevision =
    pendingRevisionQuote !== undefined
      ? pendingRevisionQuote
      : fetchedContext?.funnelId === funnelId
        ? fetchedContext.data.pendingRevisionQuote
        : null
  const resolvedWonQuotation =
    resolvedEligibleQuotes.find((q) => q.id === selectedWonQuoteId) ??
    resolvedEligibleQuotes[0] ??
    null

  const targetId = target?.id
  const targetKind = target?.kind
  const wonRoute = closedWonRoute({
    targetKind: targetKind ?? "",
    hasEligibleQuote: resolvedEligibleQuotes.length > 0,
    hasAnyQuote: resolvedEligibleQuotes.length > 0 || !!resolvedPendingRevision,
  })
  const wonRedirect = wonRoute === "mark_won" && !!resolvedWonQuotation
  const needsApprovedQuoteForWon = wonRoute === "no_eligible_quote"
  const canMarkWonHere =
    wonRedirect &&
    !!resolvedWonQuotation &&
    resolvedWonQuotation.canMarkWon &&
    canSeeMarkAsWon(
      resolvedWonQuotation.status,
      "open",
      resolvedWonQuotation.manageAny,
      isQuotationLapsed(resolvedWonQuotation.validUntil, businessToday())
    )
  const wonMode = wonRedirect && canMarkWonHere
  const needsQuotePicker = wonMode && resolvedEligibleQuotes.length > 1

  const requiredStages = targetId ? stagesRequiredBefore(ordered, currentStageId, targetId) : []
  const requiredKeys = requiredKeysForStages(requiredStages, {
    skipPpvvcForWonTransition: skipPpvvc || targetKind === "WON",
  })
  const allMissing = contextLoading
    ? []
    : missingFromKeys(requiredKeys, resolvedGate ?? { satisfied: {}, labels: {} })
  const missing = commitRequired
    ? allMissing.filter((field) => field.key !== "expectedInvoice")
    : allMissing
  const isTerminal = target ? requiresCloseRemarks(target.kind) : false
  const needsReason = !!from && !!target && requiresTransitionReason(from, target)
  const showReason = needsApproval || needsReason

  const hasPreselectedTarget = !!initialTargetStageId && !changingStage
  const isWonBlockedTarget = !wonMode && !!target && (needsApprovedQuoteForWon || (wonRedirect && !canMarkWonHere))
  const steps = target
    ? isWonBlockedTarget
      ? (hasPreselectedTarget ? (["confirm"] as AdvanceStepId[]) : (["target", "confirm"] as AdvanceStepId[]))
      : computeAdvanceSteps({
          hasPreselectedTarget,
          hasMissingFields: !rollback && !wonRedirect && !needsApprovedQuoteForWon && missing.length > 0,
          commitRequired,
          showReason,
          wonMode,
          needsQuotePicker,
        })
    : (["target"] as AdvanceStepId[])

  const fallbackStep: AdvanceStepId =
    hasPreselectedTarget && steps[0] !== "target"
      ? steps[0]
      : steps[0] ?? "target"
  const activeStep: AdvanceStepId =
    stepId && steps.includes(stepId) ? stepId : fallbackStep
  const stepIndex = steps.indexOf(activeStep)

  const planRows = billingSchedule ?? setup?.rows ?? []
  const codeMissing =
    !effectiveProjectCodeChoice ||
    (effectiveProjectCodeChoice.mode !== "new" && !effectiveProjectCodeChoice.code.trim())
  const fieldErrors: ScheduleErrors = {}
  if (attempted) {
    planRows.forEach((row, index) => {
      const errors: ScheduleErrors[number] = {}
      if (!row.title.trim()) errors.title = "Enter a milestone title."
      if (!/^\d+(\.\d{1,2})?$/.test(row.amount) || Number(row.amount) <= 0)
        errors.amount = "Enter a positive amount in cents."
      if (
        !(BILLING_MONTHS as readonly string[]).includes(row.expectedInvoiceMonth) ||
        !Number.isInteger(row.expectedInvoiceYear) ||
        row.expectedInvoiceYear < 1900 ||
        row.expectedInvoiceYear > 9999
      )
        errors.period = "Select an invoice month and valid year."
      if (Object.keys(errors).length) fieldErrors[index] = errors
    })
  }

  function reset() {
    setAttempted(false)
    setValidationError("")
    setTargetStageId(initialTargetStageId ?? "")
    setStepId(null)
    setChangingStage(false)
    setProjectCodeChoice(null)
    setBillingSchedule(undefined)
    setReason("")
    setApprovalRequestId(null)
    setSubmitting(false)
    setSelectedWonQuoteId("")
  }

  function selectTargetStage(stage: Stage) {
    setTargetStageId(stage.id)
    setChangingStage(false)
    setValidationError("")
    setAttempted(false)
    const nextRollback = !!from && isRollbackTransition(from, stage)
    const nextCommit = !!from && !nextRollback && requiresCommitSetup(from, stage, ordered)
    const nextNeedsApproval = !!from && requiresApprovalForTransition(from, stage, ordered) && !movesDirectly
    const nextNeedsReason = !!from && requiresTransitionReason(from, stage)
    const nextWonRoute = closedWonRoute({
      targetKind: stage.kind,
      hasEligibleQuote: resolvedEligibleQuotes.length > 0,
      hasAnyQuote: resolvedEligibleQuotes.length > 0 || !!resolvedPendingRevision,
    })
    const nextWonQuote = resolvedEligibleQuotes[0] ?? null
    const nextWonMode =
      nextWonRoute === "mark_won" &&
      !!nextWonQuote &&
      nextWonQuote.canMarkWon &&
      canSeeMarkAsWon(
        nextWonQuote.status,
        "open",
        nextWonQuote.manageAny,
        isQuotationLapsed(nextWonQuote.validUntil, businessToday())
      )
    const nextRequired = requiredKeysForStages(
      stagesRequiredBefore(ordered, currentStageId, stage.id),
      { skipPpvvcForWonTransition: skipPpvvc || stage.kind === "WON" }
    )
    const nextAllMissing = contextLoading
      ? []
      : missingFromKeys(nextRequired, resolvedGate ?? { satisfied: {}, labels: {} })
    const nextMissing = nextCommit
      ? nextAllMissing.filter((f) => f.key !== "expectedInvoice")
      : nextAllMissing

    if (nextWonRoute === "no_eligible_quote" || (nextWonRoute === "mark_won" && !nextWonMode)) {
      setStepId("confirm")
      return
    }
    const nextSteps = computeAdvanceSteps({
      hasPreselectedTarget: false,
      hasMissingFields: !nextRollback && !nextWonMode && nextMissing.length > 0,
      commitRequired: nextCommit,
      showReason: nextNeedsApproval || nextNeedsReason,
      wonMode: nextWonMode,
      needsQuotePicker: nextWonMode && resolvedEligibleQuotes.length > 1,
    })
    const afterTarget = nextSteps.find((s) => s !== "target")
    setStepId(afterTarget ?? "confirm")
  }

  function goBack() {
    setValidationError("")
    if (stepIndex > 0) {
      setStepId(steps[stepIndex - 1])
      return
    }
    if (hasPreselectedTarget) {
      setChangingStage(true)
      setStepId("target")
    }
  }

  function goNext() {
    setValidationError("")
    if (stepIndex < steps.length - 1) {
      setStepId(steps[stepIndex + 1])
    }
  }

  async function refreshGateAfterSave() {
    try {
      const fresh = await getStageAdvanceContext(funnelId)
      setRefreshedContext({ funnelId, data: fresh })
    } catch {
      void contextQuery.refetch()
    }
    router.refresh()
  }

  async function onSubmit() {
    if (!targetStageId) {
      toast.error("Pick a target stage")
      return
    }
    if (missing.length > 0) {
      setStepId("missing")
      toast.error(`${missing.length} required field${missing.length > 1 ? "s" : ""} still missing`)
      return
    }
    if (needsReason && !reason.trim()) {
      toast.error(isTerminal ? "Close remarks are required" : "A reason is required for this stage")
      return
    }
    setAttempted(true)
    setValidationError("")
    if (commitRequired) {
      if (codeMissing) {
        setStepId("project_code")
        focusError()
        return
      }
      if (!setup || setupError) {
        setValidationError("Load the payment plan before advancing.")
        focusError()
        return
      }
      if (setup.canManageSchedule) {
        try {
          validateBillingSchedule(planRows, {
            allowEmpty: Math.round(Number(setup.targetNet) * 100) === 0,
            lockedZeroIds: new Set(
              planRows
                .filter((row) => row.id && setup.lockedIds.includes(row.id) && Number(row.amount) === 0)
                .map((row) => row.id!)
            ),
          })
          if (
            planRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) !==
            Math.round(Number(setup.targetNet) * 100)
          ) {
            throw new Error("Payment milestones must equal the BOM total excluding tax.")
          }
        } catch (error) {
          setValidationError(error instanceof Error ? error.message : "Check the payment plan.")
          focusError()
          return
        }
      }
    }
    setSubmitting(true)
    try {
      const res = await advanceStageAction({
        funnelId,
        targetStageId,
        reason: reason.trim() || undefined,
        skipPpvvc,
        projectCodeChoice: commitRequired ? effectiveProjectCodeChoice ?? undefined : undefined,
        billingSchedule: commitRequired ? billingSchedule : undefined,
      })
      if (!res.ok) {
        showActionError(res)
        return
      }
      const result = res.data
      if (result.moved) {
        toast.success(rollback ? "Stage moved back" : "Stage advanced")
        setOpen(false)
        reset()
        router.refresh()
      } else {
        toast.success("Sent for approval")
        if (result.approvalRequestId) {
          setApprovalRequestId(result.approvalRequestId)
        } else {
          setOpen(false)
          reset()
        }
        router.refresh()
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not advance stage")
    } finally {
      setSubmitting(false)
    }
  }

  const isWidePlan = !approvalRequestId && activeStep === "payment_plan" && commitRequired
  const isCodeWide = !approvalRequestId && activeStep === "project_code"
  const dialogTitle = approvalRequestId
    ? "Approval requested"
    : activeStep === "won" && resolvedWonQuotation
      ? `Mark ${resolvedWonQuotation.quoteNumber} as Won`
      : commitRequired && target && target.kind !== "WON" && !isWonBlockedTarget
        ? `Advance to ${target.code} — Commit`
        : rollback
          ? "Move back"
          : "Advance stage"
  const dialogDescription = approvalRequestId
    ? "Your request is awaiting manager approval."
    : activeStep === "won"
      ? "Record acceptance and close this Funnel in a few quick steps."
      : activeStep === "target"
        ? "Choose the stage to move this Funnel into."
        : activeStep === "missing"
          ? "Complete the required details right here without leaving this dialog."
          : activeStep === "project_code"
            ? "Assign the Project Code for this Commit deal."
            : activeStep === "payment_plan"
              ? setup?.funnelName ?? "Align payment milestones with the BOM total."
              : needsApproval
                ? "Your reporting manager must approve this move before it takes effect."
                : rollback
                  ? "Move this Funnel back to an earlier stage."
                  : target
                    ? `Moving from ${from?.code ?? "current"} to ${displayStageTitle(target)}.`
                    : "Move this Funnel to a new stage."

  const isWonBlockedNotice =
    !wonMode && !!target && (needsApprovedQuoteForWon || (wonRedirect && !canMarkWonHere))
  const showProgressStrip = !approvalRequestId && activeStep !== "won" && !isWonBlockedNotice && steps.length > 1

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (submitting) return
        setOpen(o)
        if (!o) reset()
      }}
    >
      {isControlled && !trigger ? null : (
        <DialogTrigger render={trigger ?? <Button>Advance stage</Button>} />
      )}
      <DialogContent
        ref={contentRef}
        size="wide"
        className={cn(
          isWidePlan
            ? `flex max-h-[90svh] flex-col overflow-hidden ${(setup?.familyAccounts.length ?? 0) > 1 ? "sm:max-w-[min(1340px,calc(100vw-2rem))]" : "sm:max-w-[min(1180px,calc(100vw-2rem))]"}`
            : isCodeWide
              ? "sm:max-w-xl"
              : "sm:max-w-lg"
        )}
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>{dialogDescription}</DialogDescription>
        </DialogHeader>

        {approvalRequestId ? (
          <div className="grid gap-4">
            <div className="rounded-md border bg-muted/40 p-3 text-sm">
              Your request is pending approval. You can attach supporting documents below, or manage it from{" "}
              <Link href={`/approvals?tab=mine&kind=stage&id=${approvalRequestId}`} className="font-medium underline">
                Approvals
              </Link>
              .
            </div>
            <div className="grid gap-2">
              <Label>Attachments</Label>
              <AttachmentUpload
                attachableType="stage_approval_request"
                attachableId={approvalRequestId}
              />
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  setOpen(false)
                  reset()
                }}
              >
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className={isWidePlan ? "flex min-h-0 flex-1 flex-col gap-4" : "grid gap-4"}>
            {showProgressStrip ? (
              <StepProgress
                steps={steps.map((id) => ({ id, label: ADVANCE_STEP_LABEL[id] }))}
                activeIndex={stepIndex}
              />
            ) : null}

            {activeStep !== "target" && target && activeStep !== "won" && hasPreselectedTarget ? (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-1.5 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-muted-foreground">Target</span>
                  <StageBadge name={target.name} kind={target.kind} probability={target.probability} />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setChangingStage(true)
                    setStepId("target")
                  }}
                  className="shrink-0 font-medium text-primary hover:underline"
                >
                  Change stage
                </button>
              </div>
            ) : null}

            {contextError ? <StatusCallout tone="danger">{contextError}</StatusCallout> : null}

            {activeStep === "target" ? (
              <div className="grid gap-2">
                {selectable.map((stage) => {
                  const stageWon = stage.kind === "WON"
                  const stageRollback = !!from && isRollbackTransition(from, stage)
                  const stageApproval = !!from && requiresApprovalForTransition(from, stage, ordered) && !movesDirectly
                  const stageCommit = !stageWon && !!from && !stageRollback && requiresCommitSetup(from, stage, ordered)
                  const selected = stage.id === targetStageId
                  return (
                    <button
                      key={stage.id}
                      type="button"
                      onClick={() => selectTargetStage(stage)}
                      className={cn(
                        "flex w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-card"
                      )}
                    >
                      <div className="grid min-w-0 gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <StageBadge name={stage.name} kind={stage.kind} probability={stage.probability} />
                          <span className="text-sm font-medium text-foreground">
                            {displayStageTitle(stage)}
                          </span>
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {formatPercent(stage.probability)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {stageWon ? (
                            <Badge variant="secondary" className="text-[11px] font-normal">Closes deal</Badge>
                          ) : null}
                          {stageApproval ? (
                            <Badge variant="secondary" className="text-[11px] font-normal">Approval required</Badge>
                          ) : null}
                          {stageCommit ? (
                            <Badge variant="secondary" className="text-[11px] font-normal">Setup required</Badge>
                          ) : null}
                          {stageRollback ? (
                            <Badge variant="outline" className="text-[11px] font-normal">Move back</Badge>
                          ) : null}
                        </div>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                  )
                })}
                <DialogFooter className="pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setOpen(false)
                      reset()
                    }}
                  >
                    Cancel
                  </Button>
                </DialogFooter>
              </div>
            ) : null}

            {activeStep === "won_quote" ? (
              <div className="grid gap-3">
                <p className="text-sm text-muted-foreground">Choose the approved quotation to mark as Won.</p>
                <div className="grid gap-2">
                  {resolvedEligibleQuotes.map((q) => {
                    const selected = q.id === resolvedWonQuotation?.id
                    return (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => {
                          setSelectedWonQuoteId(q.id)
                          setStepId("won")
                        }}
                        className={cn(
                          "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors hover:bg-muted/60",
                          selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-card"
                        )}
                      >
                        <div className="grid gap-0.5">
                          <span className="font-medium">{q.quoteNumber}</span>
                          <span className="text-xs text-muted-foreground capitalize">{q.status.replace("_", " ")}</span>
                        </div>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      </button>
                    )
                  })}
                </div>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={goBack}>
                    <ArrowLeft className="mr-1.5 size-3.5" />
                    Back
                  </Button>
                </DialogFooter>
              </div>
            ) : null}

            {activeStep === "won" && resolvedWonQuotation ? (
              <MarkWonFlow
                quotationId={resolvedWonQuotation.id}
                manageAny={resolvedWonQuotation.manageAny}
                canCreateRevision={resolvedWonQuotation.canCreateRevision}
                projectNatures={resolvedWonQuotation.projectNatures}
                active={open && activeStep === "won"}
                backLabel={needsQuotePicker ? "Back" : "Change stage"}
                onBack={() => {
                  if (needsQuotePicker) {
                    setStepId("won_quote")
                  } else {
                    setChangingStage(true)
                    setStepId("target")
                  }
                }}
                onCancel={() => {
                  setOpen(false)
                  reset()
                }}
                onWon={() => {
                  setOpen(false)
                  reset()
                }}
              />
            ) : null}

            {activeStep === "missing" ? (
              contextLoading ? (
                <p role="status" className="py-4 text-sm text-muted-foreground">Loading stage requirements…</p>
              ) : (
                <MissingStageFieldsForm
                  funnelId={funnelId}
                  missingKeys={missing.map((m) => m.key)}
                  labels={Object.fromEntries(missing.map((m) => [m.key, m.label]))}
                  onSaved={refreshGateAfterSave}
                  footer={({ saving, canSubmit: canSaveFields, submit: saveFields }) => (
                    <DialogFooter className="pt-2">
                      <Button type="button" variant="outline" onClick={goBack} disabled={saving}>
                        {hasPreselectedTarget && stepIndex === 0 ? "Change stage" : "Back"}
                      </Button>
                      <Button type="button" onClick={saveFields} disabled={!canSaveFields}>
                        {saving ? "Saving…" : "Save & continue"}
                      </Button>
                    </DialogFooter>
                  )}
                />
              )
            ) : null}

            {activeStep === "project_code" ? (
              <div className="grid gap-4">
                {setup?.missingAccountCode ? (
                  <StatusCallout tone="danger">
                    <Link className="underline" href={`/accounts/${setup.accountId}`}>
                      {setup.accountName || "Funnel account"}
                    </Link>{" "}
                    needs an Account Code before 4A. Ask Sales Admin to open the account and assign its code.
                  </StatusCallout>
                ) : null}
                <ProjectCodePicker
                  funnelId={funnelId}
                  value={effectiveProjectCodeChoice}
                  onChange={setProjectCodeChoice}
                  currentCode={setup?.code}
                  validationError={attempted && codeMissing ? "Generate a new code or select an existing code." : undefined}
                />
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={goBack}>
                    {hasPreselectedTarget && stepIndex === 0 ? "Change stage" : "Back"}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      setAttempted(true)
                      if (codeMissing) {
                        focusError()
                        return
                      }
                      goNext()
                    }}
                    disabled={!setup || setup.missingAccountCode || !!setupError || codeMissing}
                  >
                    Continue
                  </Button>
                </DialogFooter>
              </div>
            ) : null}

            {activeStep === "payment_plan" ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Allocate 100% of the BOM total across payment milestones.</span>
                  {setup?.quote ? (
                    <Link className="link text-xs" href={`/quotations/${setup.quote.id}?tab=milestones`} target="_blank">
                      Open {setup.quote.number} milestones ↗
                    </Link>
                  ) : null}
                </div>
                <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto px-1 pb-2">
                  {setupError ? (
                    <StatusCallout tone="danger">{setupError}</StatusCallout>
                  ) : !setup ? (
                    <p role="status" className="text-sm text-muted-foreground">Loading payment plan…</p>
                  ) : (
                    <>
                      <MilestoneAllocation
                        total={setup.targetNet}
                        scheduled={planRows.reduce((sum, row) => sum + Math.round(Number(row.amount || 0) * 100), 0) / 100}
                        currency={setup.currency}
                        totalLabel="BOM"
                      />
                      <BillingScheduleEditor
                        currency={setup.currency}
                        disabled={submitting}
                        readOnly={!setup.canManageSchedule}
                        quotationId={setup.quote?.id}
                        lockedIds={setup.lockedIds}
                        targetNet={setup.targetNet}
                        products={setup.funnelProducts}
                        accounts={setup.familyAccounts}
                        rows={planRows}
                        phases={Object.fromEntries(setup.invoicedIds.map((id) => [id, "invoiced" as const]))}
                        onChange={setBillingSchedule}
                        lines={setup.lines}
                        errors={fieldErrors}
                      />
                    </>
                  )}
                </div>
                {validationError ? (
                  <p role="alert" tabIndex={-1} data-validation-summary className="text-sm text-destructive">
                    {validationError}
                  </p>
                ) : null}
                <DialogFooter className="shrink-0">
                  <Button type="button" variant="outline" onClick={goBack} disabled={submitting}>
                    Back
                  </Button>
                  {stepIndex < steps.length - 1 ? (
                    <Button
                      type="button"
                      onClick={() => {
                        setAttempted(true)
                        setValidationError("")
                        if (setup?.canManageSchedule) {
                          try {
                            validateBillingSchedule(planRows, {
                              allowEmpty: Math.round(Number(setup.targetNet) * 100) === 0,
                              lockedZeroIds: new Set(
                                planRows
                                  .filter((row) => row.id && setup.lockedIds.includes(row.id) && Number(row.amount) === 0)
                                  .map((row) => row.id!)
                              ),
                            })
                            if (
                              planRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) !==
                              Math.round(Number(setup.targetNet) * 100)
                            ) {
                              throw new Error("Payment milestones must equal the BOM total excluding tax.")
                            }
                          } catch (error) {
                            setValidationError(error instanceof Error ? error.message : "Check the payment plan.")
                            focusError()
                            return
                          }
                        }
                        goNext()
                      }}
                      disabled={!setup || !!setupError || setup.missingAccountCode}
                    >
                      Continue
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      onClick={onSubmit}
                      disabled={submitting || !setup || setup.missingAccountCode || !!setupError || missing.length > 0}
                    >
                      {submitting ? "Advancing…" : `Advance to ${target?.code ?? "stage"}`}
                    </Button>
                  )}
                </DialogFooter>
              </div>
            ) : null}

            {activeStep === "confirm" ? (
              <div className="grid gap-4">
                {contextLoading ? (
                  <p role="status" className="py-4 text-sm text-muted-foreground">Loading stage requirements…</p>
                ) : needsApprovedQuoteForWon ? (
                  <StatusCallout tone="info" className="grid gap-2 p-3.5">
                    <p className="font-medium">
                      {resolvedPendingRevision
                        ? `Approve ${resolvedPendingRevision.quoteNumber} before marking as Won`
                        : "Approve a quotation before marking as Won"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {resolvedPendingRevision
                        ? "This Funnel has an updated quotation waiting for approval."
                        : "Create and approve a quotation from the Funnel’s BOM first."}
                    </p>
                    {resolvedPendingRevision ? (
                      <Link href={`/quotations/${resolvedPendingRevision.id}`} className="text-xs font-medium underline">
                        Open {resolvedPendingRevision.quoteNumber} →
                      </Link>
                    ) : (
                      <Link href={`/quotations/new?funnelId=${funnelId}`} className="text-xs font-medium underline">
                        New quotation →
                      </Link>
                    )}
                  </StatusCallout>
                ) : wonRedirect && resolvedWonQuotation && !canMarkWonHere ? (
                  <StatusCallout tone="info" className="grid gap-2 p-3.5">
                    <p className="font-medium">Close this Funnel from {resolvedWonQuotation.quoteNumber}</p>
                    <p className="text-sm text-muted-foreground">
                      {resolvedWonQuotation.canMarkWon
                        ? `${resolvedWonQuotation.quoteNumber} can’t be marked as Won by you right now (it may have passed its Valid Until date or isn’t approved yet).`
                        : `You don’t have permission to mark ${resolvedWonQuotation.quoteNumber} as Won. Ask your manager or Sales Admin.`}
                    </p>
                    <Link href={`/quotations/${resolvedWonQuotation.id}`} className="text-xs font-medium underline">
                      Open {resolvedWonQuotation.quoteNumber} ↗
                    </Link>
                  </StatusCallout>
                ) : (
                  <>
                    {target ? (
                      <div className="grid gap-2 rounded-lg border bg-card p-3.5 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">From</span>
                          <span className="font-medium">{from ? displayStageTitle(from) : "Current stage"}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">To</span>
                          <StageBadge name={target.name} kind={target.kind} probability={target.probability} />
                        </div>
                        {commitRequired && effectiveProjectCodeChoice ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Project Code</span>
                            <span className="font-mono text-xs font-medium">
                              {effectiveProjectCodeChoice.mode === "new" ? "Generate new code" : effectiveProjectCodeChoice.code}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {showReason ? (
                      <div className="grid gap-2">
                        <Label htmlFor="advance-reason">
                          {isTerminal && target
                            ? closeRemarksLabel(target.kind)
                            : needsReason ? "Reopen reason" : "Approval note (optional)"}{" "}
                          {needsReason ? <span className="text-destructive">*</span> : null}
                        </Label>
                        <Textarea
                          id="advance-reason"
                          placeholder={
                            isTerminal
                              ? "Why is this funnel being closed?"
                              : needsReason
                                ? `Why is this ${from?.kind === "WON" ? "Closed Won" : "Closed Lost"} funnel being reopened?`
                                : "Optional context for the reviewer"
                          }
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          rows={3}
                        />
                      </div>
                    ) : null}
                  </>
                )}

                {validationError ? (
                  <p role="alert" tabIndex={-1} data-validation-summary className="text-sm text-destructive">
                    {validationError}
                  </p>
                ) : null}

                <DialogFooter>
                  <Button
                    disabled={submitting}
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (isWonBlockedNotice || (stepIndex > 0 && !hasPreselectedTarget)) {
                        setChangingStage(true)
                        setStepId("target")
                      } else if (stepIndex > 0) {
                        goBack()
                      } else {
                        setOpen(false)
                        reset()
                      }
                    }}
                  >
                    {isWonBlockedNotice ? "Change stage" : stepIndex > 0 ? "Back" : "Cancel"}
                  </Button>
                  {isWonBlockedNotice ? null : (
                    <Button
                      type="button"
                      onClick={onSubmit}
                      disabled={
                        submitting ||
                        contextLoading ||
                        missing.length > 0 ||
                        (needsReason && !reason.trim()) ||
                        (commitRequired && (!setup || setup.missingAccountCode || !!setupError || codeMissing))
                      }
                    >
                      {submitting
                        ? needsApproval ? "Submitting…" : "Advancing…"
                        : needsApproval
                          ? "Request approval"
                          : rollback
                            ? "Move back"
                            : commitRequired
                              ? `Advance to ${target?.code}`
                              : "Advance"}
                    </Button>
                  )}
                </DialogFooter>
              </div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
