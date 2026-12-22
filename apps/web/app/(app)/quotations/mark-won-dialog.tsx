"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, CheckCircle2, FileUp, Paperclip, RefreshCw, X } from "lucide-react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { showActionError } from "@/lib/show-action-error"
import { attachmentSizeError, formatUploadError, MAX_ATTACHMENT_LABEL } from "@/lib/attachment-limits"
import { hasWonBlocker, wonSuccessTitle, type RealisationKind, type WonCheck } from "@/lib/quotation-won"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import type { StatusTone } from "@/components/status-badge"
import type { UndoWonPreflight, WonPreflight } from "@/server/services/quotation-won"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { StatusCallout } from "@/components/status-callout"
import { ProjectCodePicker } from "@/components/project-code-picker"
import { MissingStageFieldsForm } from "@/components/missing-stage-fields-form"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { CloneFunnelDialog } from "@/app/(app)/funnel/clone-funnel-dialog"
import { createQuotationRevision } from "./actions"
import { getWonPreflightAction, markQuotationWonAction } from "./won-actions"
import { useAppQuery, useDebouncedState } from "@/hooks/use-app-query"
import { swapWon, undoWon, undoWonPreflight } from "@/lib/api-v2/client"

function todayInMalaysia() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date())
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const CHECK_TONE: Record<WonCheck["level"], StatusTone> = { blocker: "danger", warning: "warning", info: "neutral" }
const NO_PROOF_REASON_MAX = 500
const ACCEPTANCE_STEP_CODES = new Set<WonCheck["code"]>(["no_proof", "date", "bom_mismatch", "existing_realised"])

export type WonStepId = "blockers" | "acceptance" | "classification" | "confirm"

const WON_STEP_LABEL: Record<WonStepId, string> = {
  blockers: "Requirements",
  acceptance: "Acceptance",
  classification: "Classification",
  confirm: "Review",
}

/** Pure step resolver for the hybrid stepped Mark as Won flow. */
export function computeWonSteps({
  hasBlockers,
  funnelOnly,
  askClassification,
}: {
  hasBlockers: boolean
  funnelOnly: boolean
  askClassification: boolean
}): WonStepId[] {
  const steps: WonStepId[] = []
  if (hasBlockers) steps.push("blockers")
  if (!funnelOnly) steps.push("acceptance")
  if (askClassification) steps.push("classification")
  steps.push("confirm")
  return steps
}

/** Clean Cococart-style top progress strip (hidden when there is only 1 step). */
export function StepProgress({
  steps,
  activeIndex,
}: {
  steps: { id: string; label: string }[]
  activeIndex: number
}) {
  if (steps.length <= 1) return null
  const pct = Math.round(((activeIndex + 1) / steps.length) * 100)
  return (
    <div className="grid gap-2" aria-label={`Step ${activeIndex + 1} of ${steps.length}`}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          {steps[activeIndex]?.label}
        </span>
        <span className="tabular-nums text-muted-foreground">
          Step {activeIndex + 1} of {steps.length}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {steps.map((step, idx) => (
          <span
            key={step.id}
            className={cn(
              "inline-flex items-center gap-1",
              idx === activeIndex && "font-medium text-foreground",
              idx < activeIndex && "text-primary"
            )}
          >
            {idx < activeIndex ? (
              <Check className="size-3" aria-hidden />
            ) : (
              <span
                className={cn(
                  "inline-flex size-3.5 items-center justify-center rounded-full text-[10px]",
                  idx === activeIndex ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                )}
              >
                {idx + 1}
              </span>
            )}
            {step.label}
          </span>
        ))}
      </div>
    </div>
  )
}

/** What submitting will do, built from the preflight outcome. */
export function wonEffects(pre: WonPreflight): string[] {
  const quote = pre.quotation.quoteNumber
  const funnelOnly = pre.quotation.status === "won"
  const has = (code: WonCheck["code"]) => pre.checks.some((check) => check.code === code)
  const kind = pre.realisationKind ?? "full"
  const milestones = [
    ...(has("relink") ? ["Re-link the payment milestones to this quotation."] : []),
    ...(has("seed_milestone")
      ? [
          kind === "addendum"
            ? "Seed a payment milestone for any unallocated BOM balance."
            : kind === "partial"
              ? "Link or create payment milestones preserving BOM total."
              : "Create a single 100% payment milestone.",
        ]
      : []),
  ]
  const wonActionLine =
    kind === "partial"
      ? `Mark ${quote} as Realised (partial), keeping the existing BOM total.`
      : kind === "addendum"
        ? `Mark ${quote} as Realised (additional) against the current BOM.`
        : `Mark ${quote} as Won.`
  if (pre.outcome === "approval") {
    return [
      `Ask your manager to approve moving the Funnel from ${pre.funnel.stageName} to Closed Won.`,
      ...(funnelOnly ? [] : [`Show ${quote} as “Won — waiting for approval” and lock it from edits until then.`]),
      funnelOnly
        ? "Move the Funnel to Closed Won when approved."
        : `Mark ${quote} as Won and move the Funnel to Closed Won together when approved.`,
    ]
  }
  if (pre.outcome === "already_won") {
    return [wonActionLine, "Keep the Funnel at Closed Won.", ...milestones]
  }
  return [
    ...(funnelOnly ? [] : [wonActionLine]),
    `Move the Funnel from ${pre.funnel.stageName} to Closed Won.`,
    ...milestones,
    "Make the Funnel’s accounts Clients.",
  ]
}

/** Embeddable stepped Mark as Won flow (used by both MarkWonDialog and StageAdvanceDialog). */
export function MarkWonFlow({
  quotationId,
  manageAny,
  canCreateRevision,
  projectNatures,
  active = true,
  onWon,
  onBack,
  onCancel,
  backLabel = "Back",
}: {
  quotationId: string
  manageAny: boolean
  canCreateRevision: boolean
  projectNatures: { code: string; name: string }[]
  active?: boolean
  onWon?: (result: { funnelId: string; outcome: "moved" | "approval_requested" | "already_won" }) => void
  onBack?: () => void
  onCancel?: () => void
  backLabel?: string
}) {
  const router = useRouter()
  const canCloneFunnel = usePermissions().has(PERMISSIONS.OPPORTUNITY_CREATE)
  const fileInputRef = React.useRef<HTMLInputElement>(null)
  const today = todayInMalaysia()
  const [acceptedOn, setAcceptedOn] = React.useState(today)
  const [note, setNote] = React.useState("")
  const [file, setFile] = React.useState<File | null>(null)
  const [fileError, setFileError] = React.useState("")
  const [noProof, setNoProof] = React.useState(false)
  const { value: noProofReason, debouncedValue: debouncedNoProofReason, setValue: setNoProofReason } = useDebouncedState("", 300)
  const [nature, setNature] = React.useState("")
  const [codeChoice, setCodeChoice] = React.useState<ProjectCodeChoice | null>(null)
  const [realisationKind, setRealisationKind] = React.useState<RealisationKind | undefined>(undefined)
  const [stepId, setStepId] = React.useState<WonStepId | null>(null)
  const [busy, setBusy] = React.useState(false)

  const usingNoProof = manageAny && noProof
  const reasonForCheck = usingNoProof ? debouncedNoProofReason.trim() || null : null
  const hasProof = !usingNoProof && !!file

  const preflightQuery = useAppQuery<WonPreflight>({
    queryKey: ["won-preflight", quotationId, acceptedOn, hasProof, reasonForCheck, realisationKind ?? ""],
    queryFn: async () => {
      const res = await getWonPreflightAction({
        quotationId,
        acceptedOn,
        hasProof,
        noProofReason: reasonForCheck,
        ...(realisationKind ? { realisationKind } : {}),
      })
      if (!res.ok) throw new Error(res.error)
      return res.data
    },
    enabled: active,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const preflight = preflightQuery.data ?? null
  const preflightError = preflightQuery.error instanceof Error
    ? preflightQuery.error.message
    : preflightQuery.isError
      ? "Could not check this quotation."
      : ""
  const checking = active && preflightQuery.isFetching

  function onFile(next: File | null) {
    const error = next ? attachmentSizeError(next) : null
    setFileError(error ?? "")
    setFile(error ? null : next)
  }

  async function onCreateRevision() {
    setBusy(true)
    try {
      const res = await createQuotationRevision(quotationId)
      if (!res.ok) return showActionError(res)
      onCancel?.()
      toast.success("Revision created")
      router.push(`/quotations/${res.data.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the revision.")
    } finally {
      setBusy(false)
    }
  }

  const funnelOnly = preflight?.quotation.status === "won"
  const quoteMatchesBom =
    preflight?.bomTotal == null ||
    Math.round(Number(preflight.quotation.net) * 100) === Math.round(Number(preflight.bomTotal) * 100)
  const showRealisationSelector = !!preflight && !funnelOnly && (preflight.otherRealised.length > 0 || preflight.funnel.status === "won" || !quoteMatchesBom)
  const allowFullRealisation = !!preflight && preflight.otherRealised.length === 0 && quoteMatchesBom
  const currentKind: RealisationKind =
    (realisationKind ?? preflight?.realisationKind) === "addendum"
      ? "partial"
      : (realisationKind ?? preflight?.realisationKind ?? "full")
  const askNature = !!preflight?.ask.nature
  const askCode = !!preflight?.ask.projectCode
  const codeMissing = askCode && (!codeChoice || (codeChoice.mode !== "new" && !codeChoice.code.trim()))
  const reasonTooLong = usingNoProof && noProofReason.trim().length > NO_PROOF_REASON_MAX
  const allBlockers = preflight?.checks.filter((c) => c.level === "blocker") ?? []
  const preAcceptanceBlockers = funnelOnly
    ? allBlockers
    : allBlockers.filter((c) => !ACCEPTANCE_STEP_CODES.has(c.code))
  const acceptanceBlockers = funnelOnly
    ? []
    : allBlockers.filter((c) => c.code === "date" || c.code === "bom_mismatch" || c.code === "existing_realised")
  const hasStageFieldsBlocker = preAcceptanceBlockers.some((c) => c.code === "stage_fields") && (preflight?.missingStageFieldKeys.length ?? 0) > 0
  const otherPreBlockers = preAcceptanceBlockers.filter((c) => !(c.code === "stage_fields" && hasStageFieldsBlocker))
  const nonBlockerChecks = preflight?.checks.filter((c) => c.level !== "blocker") ?? []

  const steps = computeWonSteps({
    hasBlockers: preAcceptanceBlockers.length > 0,
    funnelOnly,
    askClassification: askNature || askCode,
  })
  const activeStep: WonStepId = stepId && steps.includes(stepId) ? stepId : steps[0]
  const stepIndex = steps.indexOf(activeStep)

  const proofReady = usingNoProof
    ? noProofReason.trim().length > 0 && !reasonTooLong
    : !!file && !fileError
  const acceptanceReady =
    !preflightError &&
    !!acceptedOn &&
    proofReady &&
    acceptanceBlockers.length === 0
  const classificationReady = !(askNature && !nature) && !codeMissing
  const blocked = !preflight || hasWonBlocker(preflight.checks)
  const canSubmit = !busy && !checking && !preflightError && !blocked && classificationReady && !reasonTooLong && !fileError

  function goBack() {
    if (stepIndex > 0) {
      setStepId(steps[stepIndex - 1])
      return
    }
    onBack?.()
  }

  function goNext() {
    if (stepIndex < steps.length - 1) {
      setStepId(steps[stepIndex + 1])
    }
  }

  async function submit() {
    if (!preflight) return
    const sizeErr = file ? attachmentSizeError(file) : null
    if (sizeErr) {
      toast.error(sizeErr)
      return
    }
    setBusy(true)
    try {
      const form = new FormData()
      form.set("quotationId", quotationId)
      form.set("acceptedOn", acceptedOn)
      form.set("note", note)
      const selectedKind = realisationKind ?? preflight?.realisationKind
      if (selectedKind) form.set("realisationKind", selectedKind)
      if (!funnelOnly && !usingNoProof && file) form.set("file", file)
      if (!funnelOnly && usingNoProof) form.set("noProofReason", noProofReason)
      if (askNature && nature) form.set("projectNatureCode", nature)
      if (askCode && codeChoice) {
        form.set("projectCodeMode", codeChoice.mode)
        if (codeChoice.mode !== "new") form.set("projectCode", codeChoice.code)
      }
      const res = await markQuotationWonAction(form)
      if (!res.ok) {
        showActionError(res)
        void preflightQuery.refetch()
        return
      }
      const { funnelId, outcome, approverName, needsReplan } = res.data
      const viewFunnel = { label: "View Funnel", onClick: () => router.push(`/funnel/${funnelId}`) }
      toast.success(wonSuccessTitle(res.data.quoteNumber, outcome, approverName), {
        duration: 10000,
        action: viewFunnel,
      })
      if (needsReplan) {
        toast.warning("Payment milestones need review", {
          description: "Existing milestones could not be auto-relinked. Open Payment milestones to align them with the BOM total.",
          action: { label: "Open milestones", onClick: () => router.push(`/funnel/${funnelId}?tab=milestones`) },
          duration: 12000,
        })
      }
      onWon?.({ funnelId, outcome })
      router.refresh()
    } catch (err) {
      toast.error(formatUploadError(err))
    } finally {
      setBusy(false)
    }
  }

  function fixFor(check: WonCheck): React.ReactNode {
    if (!preflight || check.level !== "blocker") return null
    const funnelHref = `/funnel/${preflight.funnel.id}`
    switch (check.code) {
      case "lapsed":
        return canCreateRevision ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCreateRevision}>Create revision</Button> : null
      case "other_won":
      case "existing_realised": {
        const firstOther = preflight.otherRealised?.[0] ?? preflight.otherWon
        return (
          <>
            {canCloneFunnel ? (
              <CloneFunnelDialog sourceFunnelId={preflight.funnel.id} sourceFunnelName={preflight.funnel.name} label="Create Funnel for VO" />
            ) : null}
            {manageAny && firstOther ? <Link className="link text-sm" href={`/quotations/${firstOther.id}`} target="_blank">Undo Won on {firstOther.quoteNumber} ↗</Link> : null}
          </>
        )
      }
      case "bom_mismatch":
        return <Link className="link text-sm" href={`${funnelHref}?tab=products`} target="_blank">Open Funnel BOM ↗</Link>
      case "billing_mismatch":
        return <Link className="link text-sm" href={`${funnelHref}?tab=milestones`} target="_blank">Adjust milestones ↗</Link>
      case "account_code":
        return manageAny ? <Link className="link text-sm" href={`/accounts/${preflight.funnel.accountId}`} target="_blank">Open the account ↗</Link> : null
      default:
        return null
    }
  }

  if (preflightError && !preflight) {
    return (
      <div className="grid gap-4">
        <StatusCallout tone="danger">{preflightError}</StatusCallout>
        <DialogFooter>
          {onBack ? <Button type="button" variant="outline" onClick={onBack}>{backLabel}</Button> : onCancel ? <Button type="button" variant="outline" onClick={onCancel}>Close</Button> : null}
          <Button type="button" onClick={() => void preflightQuery.refetch()} disabled={checking}>
            <RefreshCw className={cn("mr-1.5 size-3.5", checking && "animate-spin")} />
            Retry
          </Button>
        </DialogFooter>
      </div>
    )
  }

  if (!preflight) {
    return (
      <div className="grid gap-4">
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">Checking this quotation…</p>
        <DialogFooter>
          {onBack ? <Button type="button" variant="outline" onClick={onBack}>{backLabel}</Button> : onCancel ? <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button> : null}
        </DialogFooter>
      </div>
    )
  }

  return (
    <div className="grid gap-5">
      <StepProgress
        steps={steps.map((id) => ({ id, label: WON_STEP_LABEL[id] }))}
        activeIndex={stepIndex}
      />

      {preflightError ? <StatusCallout tone="danger">{preflightError}</StatusCallout> : null}

      {activeStep === "blockers" ? (
        <div className="grid gap-4">
          {otherPreBlockers.length > 0 ? (
            <ul className="grid gap-2.5" aria-label="Items to resolve before marking as Won">
              {otherPreBlockers.map((check, idx) => {
                const fix = fixFor(check)
                return (
                  <li key={`${check.code}-${idx}`}>
                    <StatusCallout tone={CHECK_TONE[check.level]} className="grid gap-2">
                      <p>{check.message}</p>
                      {fix ? <div className="flex flex-wrap items-center gap-3">{fix}</div> : null}
                    </StatusCallout>
                  </li>
                )
              })}
            </ul>
          ) : null}

          {hasStageFieldsBlocker ? (
            <section className="grid gap-3 rounded-lg border bg-card p-4">
              <div className="grid gap-0.5">
                <h3 className="text-sm font-medium">Complete required fields</h3>
                <p className="text-xs text-muted-foreground">Fill these in right here to keep moving.</p>
              </div>
              <MissingStageFieldsForm
                funnelId={preflight.funnel.id}
                missingKeys={preflight.missingStageFieldKeys}
                onSaved={async () => {
                  await preflightQuery.refetch()
                }}
                footer={({ saving, canSubmit: canSaveFields, submit: saveFields }) => (
                  <DialogFooter className="pt-2">
                    {onBack ? (
                      <Button type="button" variant="outline" onClick={onBack} disabled={saving}>{backLabel}</Button>
                    ) : onCancel ? (
                      <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>
                    ) : null}
                    {otherPreBlockers.length > 0 ? (
                      <Button type="button" variant="outline" onClick={() => void preflightQuery.refetch()} disabled={checking || saving}>
                        <RefreshCw className={cn("mr-1.5 size-3.5", checking && "animate-spin")} />
                        Re-check
                      </Button>
                    ) : null}
                    <Button type="button" onClick={saveFields} disabled={!canSaveFields}>
                      {saving ? "Saving…" : "Save & continue"}
                    </Button>
                  </DialogFooter>
                )}
              />
            </section>
          ) : (
            <DialogFooter>
              {onBack ? (
                <Button type="button" variant="outline" onClick={onBack}>{backLabel}</Button>
              ) : onCancel ? (
                <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
              ) : null}
              <Button type="button" onClick={() => void preflightQuery.refetch()} disabled={checking}>
                <RefreshCw className={cn("mr-1.5 size-3.5", checking && "animate-spin")} />
                Re-check
              </Button>
            </DialogFooter>
          )}
        </div>
      ) : null}

      {activeStep === "acceptance" ? (
        <div className="grid gap-4">
          {showRealisationSelector ? (
            <div className="grid gap-2">
              <Label>How is this quotation closing the Funnel?</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                {allowFullRealisation ? (
                  <button
                    type="button"
                    aria-pressed={currentKind === "full"}
                    onClick={() => setRealisationKind("full")}
                    className={cn(
                      "grid gap-0.5 rounded-lg border p-3 text-left transition-colors",
                      currentKind === "full"
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "hover:bg-muted/50"
                    )}
                  >
                    <span className="text-sm font-medium">Full deal</span>
                    <span className="text-xs text-muted-foreground">Closes the full Funnel BOM</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-pressed={currentKind === "partial"}
                  onClick={() => setRealisationKind("partial")}
                  className={cn(
                    "grid gap-0.5 rounded-lg border p-3 text-left transition-colors",
                    currentKind === "partial"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "hover:bg-muted/50"
                  )}
                >
                  <span className="text-sm font-medium">Partial / Additional</span>
                  <span className="text-xs text-muted-foreground">Keeps the existing BOM total</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="won-accepted-on" required>Date accepted</Label>
            <Input
              id="won-accepted-on"
              type="date"
              value={acceptedOn}
              max={today}
              min={preflight.quotation.quoteDate ?? undefined}
              onChange={(event) => setAcceptedOn(event.target.value)}
            />
          </div>

          {!usingNoProof ? (
            <div className="grid gap-2">
              <Label htmlFor="won-proof" required>Proof of Purchase (PO / LOA)</Label>
              <input
                ref={fileInputRef}
                id="won-proof"
                type="file"
                className="sr-only"
                aria-invalid={!!fileError}
                onChange={(event) => onFile(event.target.files?.[0] ?? null)}
              />
              {file ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Paperclip className="size-4 shrink-0 text-primary" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{file.name}</p>
                      <p className="text-xs text-muted-foreground">{formatFileSize(file.size)}</p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    aria-label="Remove file"
                    onClick={() => {
                      onFile(null)
                      if (fileInputRef.current) fileInputRef.current.value = ""
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    "flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center transition-colors hover:bg-muted/40",
                    fileError && "border-destructive"
                  )}
                >
                  <FileUp className="size-5 text-muted-foreground" aria-hidden />
                  <span className="text-sm font-medium">Upload PO, signed quote, or acceptance email</span>
                  <span className="text-xs text-muted-foreground">Max {MAX_ATTACHMENT_LABEL}</span>
                </button>
              )}
              {fileError ? <p role="alert" className="text-sm text-destructive">{fileError}</p> : null}
            </div>
          ) : null}

          {manageAny ? (
            <div className="grid gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={noProof} onCheckedChange={(value) => setNoProof(value === true)} />
                No Proof of Purchase available
              </label>
              {noProof ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="won-no-proof-reason" required>Reason</Label>
                  <Textarea
                    id="won-no-proof-reason"
                    value={noProofReason}
                    maxLength={NO_PROOF_REASON_MAX}
                    placeholder="e.g. Verbal acceptance by phone; PO to follow"
                    onChange={(event) => setNoProofReason(event.target.value)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {acceptanceBlockers.length > 0 ? (
            <ul className="grid gap-2">
              {acceptanceBlockers.map((check, idx) => {
                const fix = fixFor(check)
                return (
                  <li key={`${check.code}-${idx}`}>
                    <StatusCallout tone="danger" className="grid gap-2">
                      <p>{check.message}</p>
                      {fix ? <div className="flex flex-wrap items-center gap-3">{fix}</div> : null}
                    </StatusCallout>
                  </li>
                )
              })}
            </ul>
          ) : null}

          <DialogFooter>
            {stepIndex > 0 || onBack ? (
              <Button type="button" variant="outline" onClick={goBack}>{stepIndex > 0 ? "Back" : backLabel}</Button>
            ) : onCancel ? (
              <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            ) : null}
            <Button type="button" onClick={goNext} disabled={!acceptanceReady || checking}>
              Continue
            </Button>
          </DialogFooter>
        </div>
      ) : null}

      {activeStep === "classification" ? (
        <div className="grid gap-4">
          {askNature ? (
            <div className="grid gap-2">
              <Label required>Project Nature</Label>
              <div className="flex flex-wrap gap-2">
                {projectNatures.map((item) => (
                  <ChoiceChip
                    key={item.code}
                    selected={nature === item.code}
                    onClick={() => setNature(item.code)}
                  >
                    {item.name}
                  </ChoiceChip>
                ))}
              </div>
            </div>
          ) : null}

          {askCode ? (
            <section className="grid gap-3 rounded-lg border p-4" aria-labelledby="won-code-title">
              <h3 id="won-code-title" className="text-sm font-medium">Project Code <span className="text-destructive">*</span></h3>
              <ProjectCodePicker
                funnelId={preflight.funnel.id}
                value={codeChoice}
                onChange={setCodeChoice}
                currentCode={preflight.funnel.projectCode}
              />
            </section>
          ) : null}

          <DialogFooter>
            {stepIndex > 0 || onBack ? (
              <Button type="button" variant="outline" onClick={goBack}>{stepIndex > 0 ? "Back" : backLabel}</Button>
            ) : onCancel ? (
              <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            ) : null}
            <Button type="button" onClick={goNext} disabled={!classificationReady}>
              Continue
            </Button>
          </DialogFooter>
        </div>
      ) : null}

      {activeStep === "confirm" ? (
        <div className="grid gap-4">
          <div className="grid gap-2 rounded-lg border bg-card p-3.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Quotation</span>
              <span className="font-medium">{preflight.quotation.quoteNumber}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Funnel</span>
              <span className="truncate font-medium">{preflight.funnel.name}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Stage move</span>
              <span className="font-medium">{preflight.funnel.stageName} → Closed Won</span>
            </div>
            {!funnelOnly ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Accepted on</span>
                  <span className="tabular-nums font-medium">{acceptedOn}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Proof</span>
                  <span className="truncate font-medium">
                    {usingNoProof ? "No proof (reason logged)" : file?.name ?? "—"}
                  </span>
                </div>
              </>
            ) : null}
            {askNature && nature ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Project Nature</span>
                <span className="font-medium">{projectNatures.find((n) => n.code === nature)?.name ?? nature}</span>
              </div>
            ) : null}
            {askCode && codeChoice ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Project Code</span>
                <span className="font-mono text-xs font-medium">
                  {codeChoice.mode === "new" ? "Generate new code" : codeChoice.code}
                </span>
              </div>
            ) : null}
          </div>

          {nonBlockerChecks.length > 0 ? (
            <ul className="grid gap-1.5">
              {nonBlockerChecks.map((check, idx) => (
                <li key={`${check.code}-${idx}`}>
                  <StatusCallout tone={CHECK_TONE[check.level]} className="py-2 text-xs">
                    {check.message}
                  </StatusCallout>
                </li>
              ))}
            </ul>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="won-note">Note (optional)</Label>
            <Textarea
              id="won-note"
              rows={2}
              value={note}
              maxLength={2000}
              placeholder="e.g. PO 4500123 received by email"
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5 rounded-lg border bg-muted/40 p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <CheckCircle2 className="size-3.5 text-primary" aria-hidden />
              What happens next
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              {wonEffects(preflight).map((line) => <li key={line}>{line}</li>)}
            </ul>
          </div>

          <DialogFooter>
            {stepIndex > 0 || onBack ? (
              <Button type="button" variant="outline" onClick={goBack} disabled={busy}>{stepIndex > 0 ? "Back" : backLabel}</Button>
            ) : onCancel ? (
              <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
            ) : null}
            <Button type="button" onClick={submit} disabled={!canSubmit}>
              {busy ? "Saving…" : preflight.outcome === "approval" ? "Mark as Won & request approval" : "Mark as Won"}
            </Button>
          </DialogFooter>
        </div>
      ) : null}
    </div>
  )
}

export function MarkWonDialog({
  quotationId,
  quoteNumber,
  manageAny,
  canCreateRevision,
  projectNatures,
  onWon,
}: {
  quotationId: string
  quoteNumber: string
  /** Sales Admin / Admin (`quotation.manage_any`): no-proof reason, fix links to other records. */
  manageAny: boolean
  canCreateRevision: boolean
  canCreateProject: boolean
  projectNatures: { code: string; name: string }[]
  /** Called after a successful Mark as Won (moved, or approval requested), e.g. to close a parent dialog. */
  onWon?: (result: { funnelId: string; outcome: "moved" | "approval_requested" | "already_won" }) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [sessionKey, setSessionKey] = React.useState(0)

  function onOpenChange(next: boolean) {
    setOpen(next)
    if (!next) setSessionKey((k) => k + 1)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={<Button variant="default">Mark as Won</Button>} />
      <DialogContent size="wide" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Mark {quoteNumber} as Won</DialogTitle>
          <DialogDescription>
            Record acceptance and close the Funnel in a few quick steps.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <MarkWonFlow
            key={sessionKey}
            quotationId={quotationId}
            manageAny={manageAny}
            canCreateRevision={canCreateRevision}
            projectNatures={projectNatures}
            active={open}
            onCancel={() => onOpenChange(false)}
            onWon={(result) => {
              onOpenChange(false)
              onWon?.(result)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function UndoWonDialog({
  quotationId,
  quoteNumber,
  open: controlledOpen,
  onOpenChange: onOpenChangeProp,
  hideTrigger = false,
}: {
  quotationId: string
  quoteNumber: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}) {
  const router = useRouter()
  const [internalOpen, setInternalOpen] = React.useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : internalOpen
  const [reason, setReason] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const undoPreflightQuery = useAppQuery<UndoWonPreflight>({
    queryKey: ["undo-won-preflight", quotationId],
    queryFn: () => undoWonPreflight<UndoWonPreflight>(quotationId),
    enabled: open,
    staleTime: 0,
    retry: false,
  })
  const preflight = open ? (undoPreflightQuery.data ?? null) : null
  const preflightError =
    open && undoPreflightQuery.isError
      ? undoPreflightQuery.error instanceof Error
        ? undoPreflightQuery.error.message
        : "Could not check Undo Won eligibility."
      : ""

  function handleOpenChange(next: boolean) {
    if (busy) return
    if (!isControlled) setInternalOpen(next)
    onOpenChangeProp?.(next)
    if (!next) {
      setReason("")
    }
  }

  async function submit() {
    setBusy(true)
    try {
      const data = await undoWon<{ status: string; funnelReopened: boolean }>(quotationId, reason)
      if (!isControlled) setInternalOpen(false)
      onOpenChangeProp?.(false)
      toast.success(`Won undone on ${quoteNumber}`, {
        description: `Status is now ${data.status.replace("_", " ")}.${data.funnelReopened ? " The Funnel is back at 4a." : ""}`,
      })
      router.refresh()
    } catch (err) {
      toast.error(formatUploadError(err))
    } finally {
      setBusy(false)
    }
  }

  const loading = open && !preflight && !preflightError
  const blocked = !!preflight && !preflight.canUndo

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {!hideTrigger ? <DialogTrigger render={<Button variant="outline">Undo Won</Button>} /> : null}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Undo Won on {quoteNumber}?</DialogTitle>
          <DialogDescription>
            The quotation returns to its previous status and uninvoiced milestones are unlinked (never deleted). If this is the last Won quotation, the Funnel reopens at 4a.
          </DialogDescription>
        </DialogHeader>
        {loading ? <p role="status" className="text-sm text-muted-foreground">Checking blockers…</p> : null}
        {preflightError ? <StatusCallout tone="danger">{preflightError}</StatusCallout> : null}
        {blocked && preflight ? (
          <div className="grid gap-2">
            {preflight.blockers.map((blocker, idx) => (
              <StatusCallout key={`${blocker.code}-${idx}`} tone="danger" className="grid gap-2">
                <p>{blocker.message}</p>
                {blocker.records?.length ? (
                  <div className="flex flex-wrap gap-2">
                    {blocker.records.map((rec) =>
                      rec.href ? (
                        <Link key={rec.id} href={rec.href} className="rounded border bg-background px-2 py-0.5 text-xs font-medium hover:underline">
                          {rec.label} ↗
                        </Link>
                      ) : (
                        <span key={rec.id} className="rounded border bg-background px-2 py-0.5 text-xs">{rec.label}</span>
                      )
                    )}
                    {blocker.moreCount ? <span className="text-xs text-muted-foreground">+{blocker.moreCount} more</span> : null}
                  </div>
                ) : null}
              </StatusCallout>
            ))}
          </div>
        ) : null}
        <div className="grid gap-2">
          <Label htmlFor="undo-won-reason" required>Reason</Label>
          <Textarea id="undo-won-reason" value={reason} maxLength={2000} disabled={blocked} onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={submit} disabled={busy || loading || !!preflightError || blocked || !reason.trim()}>
            {busy ? "Undoing…" : "Undo Won"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SwapWonDialog({
  oldQuotationId,
  oldQuoteNumber,
  candidates,
  open,
  onOpenChange,
}: {
  oldQuotationId: string
  oldQuoteNumber: string
  candidates: { id: string; quoteNumber: string }[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const [targetId, setTargetId] = React.useState(candidates[0]?.id ?? "")
  const [reason, setReason] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const effectiveTargetId = candidates.some((c) => c.id === targetId) ? targetId : (candidates[0]?.id ?? "")

  async function submit() {
    if (!effectiveTargetId || !reason.trim()) return
    setBusy(true)
    try {
      const data = await swapWon<{ oldQuoteNumber: string; newQuoteNumber: string; relinkedMilestones: number }>(
        oldQuotationId,
        { newQuotationId: effectiveTargetId, reason }
      )
      onOpenChange(false)
      setReason("")
      toast.success(`Replaced ${data.oldQuoteNumber} with ${data.newQuoteNumber}`, {
        description: `Closed Won status, close date, and invoiced milestones were preserved.${data.relinkedMilestones ? ` ${data.relinkedMilestones} pending milestone(s) re-linked.` : ""}`,
      })
      router.push(`/quotations/${effectiveTargetId}`)
      router.refresh()
    } catch (err) {
      toast.error(formatUploadError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Replace Won quotation {oldQuoteNumber}</DialogTitle>
          <DialogDescription>
            Atomically switch to another approved quotation on this Funnel while keeping Closed Won, close date, and existing invoiced milestones intact.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-2">
            <Label htmlFor="swap-target-quote" required>Replacement quotation</Label>
            <Select
              value={effectiveTargetId}
              onValueChange={(value) => setTargetId((value as string) ?? "")}
              items={candidates.map((c) => ({ value: c.id, label: c.quoteNumber }))}
            >
              <SelectTrigger id="swap-target-quote" width="full">
                <SelectValue placeholder="Choose approved quotation…">
                  {candidates.find((c) => c.id === effectiveTargetId)?.quoteNumber ?? "Choose approved quotation…"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {candidates.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.quoteNumber}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="swap-won-reason" required>Reason</Label>
            <Textarea id="swap-won-reason" value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={busy || !effectiveTargetId || !reason.trim()}>
            {busy ? "Replacing…" : "Replace quotation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
