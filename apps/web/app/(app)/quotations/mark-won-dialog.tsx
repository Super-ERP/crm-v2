"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { showActionError } from "@/lib/show-action-error"
import { attachmentSizeError, formatUploadError, MAX_ATTACHMENT_LABEL } from "@/lib/attachment-limits"
import { hasWonBlocker, wonSuccessTitle, type RealisationKind, type WonCheck } from "@/lib/quotation-won"
import { OPPORTUNITY_STAGE_FIELD_KEYS } from "@/lib/stage-gate"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import type { StatusTone } from "@/components/status-badge"
import type { WonPreflight } from "@/server/services/quotation-won"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { StatusCallout } from "@/components/status-callout"
import { ProjectCodePicker } from "@/components/project-code-picker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { CloneFunnelDialog } from "@/app/(app)/funnel/clone-funnel-dialog"
import { createQuotationRevision } from "./actions"
import { getUndoWonPreflightAction, getWonPreflightAction, markQuotationWonAction, swapWonQuotationAction, undoQuotationWonAction } from "./won-actions"
import type { UndoWonPreflight } from "@/server/services/quotation-won"

function todayInMalaysia() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date())
}

const CHECK_TONE: Record<WonCheck["level"], StatusTone> = { blocker: "danger", warning: "warning", info: "neutral" }
const NO_PROOF_REASON_MAX = 500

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

export function MarkWonDialog({
  quotationId,
  quoteNumber,
  manageAny,
  canCreateRevision,
  canCreateProject,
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
  const router = useRouter()
  const canCloneFunnel = usePermissions().has(PERMISSIONS.OPPORTUNITY_CREATE)
  const today = todayInMalaysia()
  const [open, setOpen] = React.useState(false)
  const [acceptedOn, setAcceptedOn] = React.useState(today)
  const [note, setNote] = React.useState("")
  const [file, setFile] = React.useState<File | null>(null)
  const [fileError, setFileError] = React.useState("")
  const [noProof, setNoProof] = React.useState(false)
  const [noProofReason, setNoProofReason] = React.useState("")
  const [nature, setNature] = React.useState("")
  const [codeChoice, setCodeChoice] = React.useState<ProjectCodeChoice | null>(null)
  const [realisationKind, setRealisationKind] = React.useState<RealisationKind | undefined>(undefined)
  const [preflight, setPreflight] = React.useState<WonPreflight | null>(null)
  const [preflightError, setPreflightError] = React.useState("")
  /** The inputs the shown preflight answers; while they differ from the current ones a check is running. */
  const [checkedKey, setCheckedKey] = React.useState("")
  const [refreshKey, setRefreshKey] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  const requestRef = React.useRef(0)

  const usingNoProof = manageAny && noProof
  const reasonForCheck = usingNoProof ? noProofReason.trim() || null : null
  const hasProof = !usingNoProof && !!file
  const checkKey = JSON.stringify([acceptedOn, hasProof, reasonForCheck, realisationKind ?? "", refreshKey])
  const checking = checkedKey !== checkKey

  // Re-check on open and whenever the date, file or no-proof reason changes (debounced).
  React.useEffect(() => {
    if (!open) return
    const request = ++requestRef.current
    const timer = setTimeout(() => {
      getWonPreflightAction({
        quotationId,
        acceptedOn,
        hasProof,
        noProofReason: reasonForCheck,
        ...(realisationKind ? { realisationKind } : {}),
      })
        .then((res) => {
          if (request !== requestRef.current) return
          if (res.ok) {
            setPreflight(res.data)
            setPreflightError("")
          } else {
            setPreflightError(res.error)
          }
        })
        .catch((err) => {
          if (request === requestRef.current) setPreflightError(err instanceof Error ? err.message : "Could not check this quotation.")
        })
        .finally(() => {
          if (request === requestRef.current) setCheckedKey(checkKey)
        })
    }, 300)
    return () => clearTimeout(timer)
  }, [open, quotationId, acceptedOn, hasProof, reasonForCheck, realisationKind, checkKey])

  // Coming back from a fix in another tab (milestones, Funnel fields, account) re-checks.
  React.useEffect(() => {
    if (!open) return
    const onFocus = () => setRefreshKey((key) => key + 1)
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [open])

  function reset() {
    setAcceptedOn(todayInMalaysia())
    setNote("")
    setFile(null)
    setFileError("")
    setNoProof(false)
    setNoProofReason("")
    setNature("")
    setCodeChoice(null)
    setRealisationKind(undefined)
    setPreflight(null)
    setPreflightError("")
    setCheckedKey("")
  }

  function onOpenChange(next: boolean) {
    setOpen(next)
    if (!next) reset()
  }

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
      setOpen(false)
      toast.success("Revision created")
      router.push(`/quotations/${res.data.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the revision.")
    } finally {
      setBusy(false)
    }
  }

  const funnelOnly = preflight?.quotation.status === "won"
  const askNature = !!preflight?.ask.nature
  const askCode = !!preflight?.ask.projectCode
  const codeMissing = askCode && (!codeChoice || (codeChoice.mode !== "new" && !codeChoice.code.trim()))
  const reasonTooLong = usingNoProof && noProofReason.trim().length > NO_PROOF_REASON_MAX
  const blocked = !preflight || hasWonBlocker(preflight.checks)
  // A failed re-check leaves the earlier checks on screen; they must not enable submit.
  const canSubmit = !busy && !checking && !preflightError && !blocked && !(askNature && !nature) && !codeMissing && !reasonTooLong && !fileError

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
        setRefreshKey((key) => key + 1)
        return
      }
      const { funnelId, outcome, approverName, needsReplan } = res.data
      onOpenChange(false)
      const viewFunnel = { label: "View Funnel", onClick: () => router.push(`/funnel/${funnelId}`) }
      const createProject = canCreateProject && outcome !== "approval_requested"
        ? { label: "Create Project", onClick: () => router.push(`/projects/new?funnelId=${funnelId}&quotationId=${quotationId}`) }
        : null
      toast.success(wonSuccessTitle(res.data.quoteNumber, outcome, approverName), {
        duration: 10000,
        ...(createProject ? { action: createProject, cancel: viewFunnel } : { action: viewFunnel }),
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
      case "billing_mismatch":
        return <Link className="link text-sm" href={`${funnelHref}?tab=milestones`} target="_blank">Adjust milestones ↗</Link>
      case "stage_fields": {
        const oppHref = preflight.funnel.opportunityId ? `/opportunities/${preflight.funnel.opportunityId}` : null
        const keys = preflight.missingStageFieldKeys ?? []
        const hasOpp = keys.some((k) => OPPORTUNITY_STAGE_FIELD_KEYS.has(k))
        const hasFunnel = keys.length === 0 || keys.some((k) => !OPPORTUNITY_STAGE_FIELD_KEYS.has(k))
        return (
          <>
            {hasOpp && oppHref ? <Link className="link text-sm" href={oppHref} target="_blank">Open Opportunity ↗</Link> : null}
            {hasFunnel || !oppHref ? <Link className="link text-sm" href={funnelHref} target="_blank">Open Funnel ↗</Link> : null}
          </>
        )
      }
      case "account_code":
        return manageAny ? <Link className="link text-sm" href={`/accounts/${preflight.funnel.accountId}`} target="_blank">Open the account ↗</Link> : null
      default:
        return null
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={<Button variant="default">Mark as Won</Button>} />
      <DialogContent size="wide" className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Mark {quoteNumber} as Won</DialogTitle>
          <DialogDescription>
            {preflight
              ? <>Records the customer’s acceptance and closes <strong>{preflight.funnel.name}</strong> (now at {preflight.funnel.stageName}).</>
              : "Records the customer’s acceptance and closes the Funnel."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          {preflightError ? <StatusCallout tone="danger">{preflightError}</StatusCallout> : null}
          {!preflight && !preflightError ? <p role="status" className="text-sm text-muted-foreground">Checking this quotation…</p> : null}
          {preflight?.checks.length ? (
            <ul className="grid gap-2" aria-label="Checks before marking as Won">
              {preflight.checks.map((check, index) => {
                const fix = fixFor(check)
                return (
                  <li key={`${check.code}-${index}`}>
                    <StatusCallout tone={CHECK_TONE[check.level]} className="grid gap-2">
                      <p>{check.message}</p>
                      {fix ? <div className="flex flex-wrap items-center gap-3">{fix}</div> : null}
                    </StatusCallout>
                  </li>
                )
              })}
            </ul>
          ) : null}

          {preflight && !funnelOnly ? (
            <>
              {(preflight.otherRealised.length > 0 || preflight.funnel.status === "won" || (preflight.bomTotal != null && Number(preflight.quotation.net) < Number(preflight.bomTotal))) ? (
                <div className="grid gap-2">
                  <Label htmlFor="won-realisation-kind">Realisation type</Label>
                  <Select
                    value={(realisationKind ?? preflight.realisationKind) === "addendum" ? "partial" : (realisationKind ?? preflight.realisationKind)}
                    onValueChange={(value) => setRealisationKind(value as RealisationKind)}
                    items={[
                      ...(preflight.otherRealised.length === 0
                        ? [{ value: "full", label: "Full deal — close full Funnel" }]
                        : []),
                      { value: "partial", label: "Partial / Additional — keep BOM total" },
                    ]}
                  >
                    <SelectTrigger id="won-realisation-kind" width="full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      {preflight.otherRealised.length === 0 ? (
                        <SelectItem value="full">Full deal — close full Funnel</SelectItem>
                      ) : null}
                      <SelectItem value="partial">Partial / Additional — keep BOM total</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="grid gap-2">
                <Label htmlFor="won-accepted-on" required>Date accepted</Label>
                <Input id="won-accepted-on" type="date" value={acceptedOn} max={today} min={preflight.quotation.quoteDate ?? undefined} onChange={(event) => setAcceptedOn(event.target.value)} />
              </div>
              {!usingNoProof ? (
                <div className="grid gap-2">
                  <Label htmlFor="won-proof" required>Proof of Purchase (PO / LOA)</Label>
                  <Input id="won-proof" type="file" aria-invalid={!!fileError} onChange={(event) => onFile(event.target.files?.[0] ?? null)} />
                  {fileError ? <p role="alert" className="text-sm text-destructive">{fileError}</p> : <p className="text-xs text-muted-foreground">The customer’s PO, signed quotation or acceptance email. Max {MAX_ATTACHMENT_LABEL}.</p>}
                </div>
              ) : null}
              {manageAny ? (
                <div className="grid gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox checked={noProof} onCheckedChange={(value) => setNoProof(value === true)} />
                    No Proof of Purchase available
                  </label>
                  {noProof ? (
                    <div className="grid gap-2">
                      <Label htmlFor="won-no-proof-reason" required>Reason</Label>
                      <Textarea id="won-no-proof-reason" value={noProofReason} maxLength={NO_PROOF_REASON_MAX} placeholder="e.g. Verbal acceptance by phone; PO to follow" onChange={(event) => setNoProofReason(event.target.value)} />
                      <p className="text-xs text-muted-foreground">Recorded in the audit log.</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {preflight ? (
            <div className="grid gap-2">
              <Label htmlFor="won-note">Note</Label>
              <Textarea id="won-note" value={note} maxLength={2000} placeholder="e.g. PO 4500123 received by email" onChange={(event) => setNote(event.target.value)} />
            </div>
          ) : null}

          {askNature ? (
            <div className="grid gap-2">
              <Label htmlFor="won-nature" required>Project Nature</Label>
              <Select value={nature} onValueChange={(value) => setNature((value as string) ?? "")} items={projectNatures.map((type) => ({ value: type.code, label: type.name }))}>
                <SelectTrigger id="won-nature" width="full">
                  <SelectValue placeholder="Choose the Project Nature…" />
                </SelectTrigger>
                <SelectContent>
                  {projectNatures.map((type) => <SelectItem key={type.code} value={type.code}>{type.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {askCode && preflight ? (
            <section className="grid gap-3 rounded-lg border p-4" aria-labelledby="won-code-title">
              <h3 id="won-code-title" className="text-sm font-semibold">Project Code <span className="text-destructive">*</span></h3>
              <ProjectCodePicker funnelId={preflight.funnel.id} value={codeChoice} onChange={setCodeChoice} currentCode={preflight.funnel.projectCode} />
            </section>
          ) : null}

          {preflight ? (
            <div className="grid gap-1.5 rounded-lg border bg-muted/40 p-3">
              <p className="text-sm font-medium">This will:</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {wonEffects(preflight).map((line) => <li key={line}>{line}</li>)}
              </ul>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {busy ? "Saving…" : preflight?.outcome === "approval" ? "Mark as Won and request approval" : "Mark as Won"}
          </Button>
        </DialogFooter>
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
  const [preflight, setPreflight] = React.useState<UndoWonPreflight | null>(null)
  const [preflightError, setPreflightError] = React.useState("")

  React.useEffect(() => {
    if (!open) return
    let active = true
    void getUndoWonPreflightAction(quotationId)
      .then((res) => {
        if (!active) return
        if (res.ok) {
          setPreflightError("")
          setPreflight(res.data)
        } else {
          setPreflight(null)
          setPreflightError(res.error)
        }
      })
      .catch((err) => {
        if (active) {
          setPreflight(null)
          setPreflightError(err instanceof Error ? err.message : "Could not check Undo Won eligibility.")
        }
      })
    return () => { active = false }
  }, [open, quotationId])

  function handleOpenChange(next: boolean) {
    if (busy) return
    if (!isControlled) setInternalOpen(next)
    onOpenChangeProp?.(next)
    if (!next) {
      setReason("")
      setPreflight(null)
      setPreflightError("")
    }
  }

  async function submit() {
    setBusy(true)
    try {
      const res = await undoQuotationWonAction(quotationId, reason)
      if (!res.ok) return showActionError(res)
      if (!isControlled) setInternalOpen(false)
      onOpenChangeProp?.(false)
      toast.success(`Won undone on ${quoteNumber}`, {
        description: `Status is now ${res.data.status.replace("_", " ")}.${res.data.funnelReopened ? " The Funnel is back at 4a." : ""}`,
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
      const res = await swapWonQuotationAction(oldQuotationId, effectiveTargetId, reason)
      if (!res.ok) return showActionError(res)
      onOpenChange(false)
      setReason("")
      toast.success(`Replaced ${res.data.oldQuoteNumber} with ${res.data.newQuoteNumber}`, {
        description: `Closed Won status, close date, invoiced milestones, and linked Projects were preserved.${res.data.relinkedMilestones ? ` ${res.data.relinkedMilestones} pending milestone(s) re-linked.` : ""}`,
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
            Atomically switch to another approved quotation on this Funnel while keeping Closed Won, close date, existing invoiced milestones, and Delivery Projects intact.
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
