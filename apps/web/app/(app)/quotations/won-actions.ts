"use server"

import { randomUUID } from "node:crypto"
import { sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { withTenant } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { runAction, type ActionResult } from "@/lib/action-result"
import { requireContext, assertCan } from "@/lib/server-context"
import { storage } from "@/lib/storage"
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_LABEL } from "@/lib/attachment-limits"
import { businessToday } from "@/lib/dates"
import { backfillAcceptanceDate, classifyBackfill, type BackfillAction, type RealisationKind } from "@/lib/quotation-won"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import {
  getUndoWonPreflight,
  getWonPreflight,
  markQuotationWon,
  swapWonQuotation,
  undoQuotationWon,
  type MarkWonResult,
  type StoredFile,
  type UndoWonPreflight,
  type WonPreflight,
} from "@/server/services/quotation-won"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import { scheduleOutboxDrain } from "@/server/services/mailer"

function revalidateQuotation(quotationId: string, funnelId: string) {
  revalidatePath("/quotations")
  revalidatePath(`/quotations/${quotationId}`)
  revalidatePath(`/funnel/${funnelId}`)
  revalidatePath("/payment-milestones")
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value : "").slice(0, max)

const REALISATION_KINDS = new Set<RealisationKind>(["full", "partial", "addendum"])

function parseRealisationKind(raw: unknown): RealisationKind | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  const v = raw.trim() as RealisationKind
  if (!REALISATION_KINDS.has(v)) throw new Error("Invalid realisation mode.")
  return v
}

/** What the Mark as Won dialog shows: every check, the outcome and the inline fields it needs. Writes nothing. */
export async function getWonPreflightAction(input: {
  quotationId: string
  acceptedOn: string
  hasProof: boolean
  noProofReason: string | null
  realisationKind?: RealisationKind
}): Promise<ActionResult<WonPreflight>> {
  return runAction(() => {
    const quotationId = text(input?.quotationId, 100)
    if (!quotationId) throw new Error("Quotation not found")
    const noProofReason = text(input.noProofReason, 2000) || null
    const realisationKind = parseRealisationKind(input.realisationKind)
    return withTenant(PERMISSIONS.QUOTATION_ACCEPT, (tx, ctx) => getWonPreflight(tx, ctx, {
      quotationId,
      acceptedOn: text(input.acceptedOn, 20),
      hasProof: input.hasProof === true,
      noProofReason,
      realisationKind,
    }))
  })
}

function projectCodeChoiceFrom(formData: FormData): ProjectCodeChoice | undefined {
  const mode = String(formData.get("projectCodeMode") ?? "")
  if (mode === "new") return { mode: "new" }
  if (mode === "existing") {
    const code = String(formData.get("projectCode") ?? "").trim()
    if (!code) throw new Error("Select the Project Code.")
    return { mode: "existing", code: code.slice(0, 80) }
  }
  if (mode) throw new Error("Invalid Project Code assignment mode.")
  return undefined
}

/**
 * Mark as Won: record the customer's acceptance and close the Funnel (or
 * request approval to). Form fields: quotationId, acceptedOn, note, file?,
 * noProofReason?, projectNatureCode?, projectCodeMode? ("new" | "existing"),
 * projectCode?. Needs `quotation.accept`; the Sales Admin powers (no proof,
 * past Valid Until, Draft/Approved/Expired) come from `quotation.manage_any`
 * inside the service.
 */
export async function markQuotationWonAction(formData: FormData): Promise<ActionResult<{ outcome: MarkWonResult["outcome"]; funnelId: string; quoteNumber: string; approverName: string | null; needsReplan: boolean }>> {
  return runAction(async () => {
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.QUOTATION_ACCEPT)
    const quotationId = String(formData.get("quotationId") ?? "")
    if (!quotationId) throw new Error("Quotation not found")
    const acceptedOn = String(formData.get("acceptedOn") ?? "")
    const note = String(formData.get("note") ?? "")
    const noProofReason = String(formData.get("noProofReason") ?? "").trim() || null
    const projectNatureCode = String(formData.get("projectNatureCode") ?? "").trim() || undefined
    const projectCodeChoice = projectCodeChoiceFrom(formData)
    const realisationKind = parseRealisationKind(formData.get("realisationKind"))
    const file = formData.get("file")
    let proof: StoredFile | null = null
    if (file instanceof File && file.size > 0) {
      // Check the size before anything reaches storage.
      if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(`File exceeds ${MAX_ATTACHMENT_LABEL}`)
      const stored = await storage.put(ctx.tenantId, file.name, Buffer.from(await file.arrayBuffer()))
      proof = { fileName: file.name, contentType: file.type || "application/octet-stream", byteSize: stored.size, storageKey: stored.key }
    }
    let result: MarkWonResult & { tenantId: string }
    try {
      result = await withTenant(PERMISSIONS.QUOTATION_ACCEPT, async (tx, tctx) => ({
        ...(await markQuotationWon(tx, tctx, {
          quotationId, acceptedOn, note, proof, noProofReason, projectNatureCode, projectCodeChoice, realisationKind, source: "manual",
        })),
        tenantId: tctx.tenantId,
      }))
    } catch (error) {
      if (proof?.storageKey) await storage.delete(proof.storageKey).catch(() => {})
      throw error
    }
    scheduleOutboxDrain(result.tenantId, result.outboxIds)
    revalidateQuotation(quotationId, result.funnelId)
    revalidatePath("/approvals")
    return { outcome: result.outcome, funnelId: result.funnelId, quoteNumber: result.quoteNumber, approverName: result.approverName ?? null, needsReplan: !!result.needsReplan }
  })
}

export async function getUndoWonPreflightAction(quotationId: string): Promise<ActionResult<UndoWonPreflight>> {
  return runAction(() => {
    const id = text(quotationId, 100)
    if (!id) throw new Error("Quotation not found")
    return withTenant(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO, (tx, ctx) => getUndoWonPreflight(tx, ctx, id))
  })
}

/** Undo Won (Owner / Admin / Sales Admin): the quotation returns to its previous status and a Funnel this Won closed reopens at 4a. */
export async function undoQuotationWonAction(quotationId: string, reason: string): Promise<ActionResult<{ status: string; funnelReopened: boolean }>> {
  return runAction(async () => {
    const result = await withTenant(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO, async (tx, ctx) => ({ ...(await undoQuotationWon(tx, ctx, { quotationId, reason })), tenantId: ctx.tenantId }))
    scheduleOutboxDrain(result.tenantId, result.outboxIds)
    revalidateQuotation(quotationId, result.funnelId)
    return { status: result.status, funnelReopened: result.funnelReopened }
  })
}

/** Atomically swap one Won quotation for another approved quotation on the same Funnel. */
export async function swapWonQuotationAction(
  oldQuotationId: string,
  newQuotationId: string,
  reason: string
): Promise<ActionResult<{ oldQuoteNumber: string; newQuoteNumber: string; relinkedMilestones: number }>> {
  return runAction(async () => {
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO)
    assertCan(ctx, PERMISSIONS.QUOTATION_ACCEPT)
    const result = await withTenant(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO, (tx, tctx) =>
      swapWonQuotation(tx, tctx, { oldQuotationId, newQuotationId, reason })
    )
    revalidateQuotation(oldQuotationId, result.funnelId)
    revalidateQuotation(newQuotationId, result.funnelId)
    return {
      oldQuoteNumber: result.oldQuoteNumber,
      newQuoteNumber: result.newQuoteNumber,
      relinkedMilestones: result.relinkedMilestones,
    }
  })
}

export type BackfillRow = {
  funnelId: string
  funnelName: string
  projectCode: string | null
  quotationId: string | null
  quoteNumber: string | null
  quoteStatus: string | null
  acceptedOn: string
  action: BackfillAction
  reason: string
}

async function loadBackfillRows(tx: Parameters<Parameters<typeof withTenant>[1]>[0], tenantId: string): Promise<BackfillRow[]> {
  const today = businessToday()
  const rows = await tx.execute<{
    funnel_id: string; funnel_name: string; project_code: string | null; close_date: string | null
    quotation_id: string | null; quote_number: string | null; quote_status: string | null; quote_date: string | null
  }>(sql`
    select f.id funnel_id, f.name funnel_name, f.project_code,
      coalesce(f.actual_close_date::text, to_char(f.closed_at at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM-DD')) close_date,
      q.id quotation_id, q.quote_number, q.status::text quote_status, q.quote_date::text quote_date
    from funnels f
    join pipeline_stages s on s.id = f.current_stage_id
    left join lateral (
      select cand.id, cand.quote_number, cand.status, cand.quote_date
      from quotations cand
      where cand.tenant_id = f.tenant_id
        and cand.funnel_id = f.id
        and cand.deleted_at is null
        and cand.bom_superseded_at is null
      order by case cand.status when 'approved' then 0 when 'expired' then 1 else 2 end,
               cand.created_at desc, cand.id desc
      limit 1
    ) q on true
    where f.tenant_id = ${tenantId} and f.deleted_at is null and s.kind = 'WON'
      and not exists (
        select 1 from quotations a
        where a.tenant_id = f.tenant_id and a.funnel_id = f.id and a.status = 'won' and a.deleted_at is null
      )
    order by f.name`)
  return rows.map(row => {
    const verdict = classifyBackfill({
      hasWonQuotation: false,
      candidateStatus: row.quote_status as QuotationStatus | null,
    })
    return {
      funnelId: row.funnel_id,
      funnelName: row.funnel_name,
      projectCode: row.project_code,
      quotationId: row.quotation_id,
      quoteNumber: row.quote_number,
      quoteStatus: row.quote_status,
      acceptedOn: backfillAcceptanceDate(row.close_date, row.quote_date, today),
      ...verdict,
    }
  })
}

/** Closed Won Funnels with no Won quotation yet, with what the backfill would do. */
export async function previewAcceptanceBackfill(): Promise<ActionResult<BackfillRow[]>> {
  return runAction(() => withTenant(PERMISSIONS.QUOTATION_ACCEPTANCE_BACKFILL, (tx, ctx) => loadBackfillRows(tx, ctx.tenantId)))
}

export type BackfillOutcome = { accepted: number; switched: number; skipped: { funnelName: string; reason: string }[]; needsReplan: string[]; batchId: string }

/**
 * Apply the backfill to the selected Funnels in one transaction. Each row is
 * re-classified inside the transaction, so a Funnel that changed since the
 * preview is skipped rather than written with stale assumptions.
 */
export async function runAcceptanceBackfill(funnelIds: string[], note: string): Promise<ActionResult<BackfillOutcome>> {
  return runAction(async () => {
    if (!note.trim()) throw new Error("Enter a note for this backfill.")
    if (!funnelIds.length) throw new Error("Select at least one Funnel.")
    const selected = new Set(funnelIds)
    const batchId = randomUUID()
    const outcome = await withTenant(PERMISSIONS.QUOTATION_ACCEPTANCE_BACKFILL, async (tx, ctx) => {
      const rows = (await loadBackfillRows(tx, ctx.tenantId)).filter(row => selected.has(row.funnelId))
      const result: BackfillOutcome = { accepted: 0, switched: 0, skipped: [], needsReplan: [], batchId }
      const outboxIds: string[] = []
      for (const id of selected) if (!rows.some(row => row.funnelId === id)) result.skipped.push({ funnelName: id, reason: "No longer needs backfill" })
      for (const row of rows) {
        if (row.action === "skip") { result.skipped.push({ funnelName: row.funnelName, reason: row.reason }); continue }
        const accepted = await markQuotationWon(tx, ctx, {
          quotationId: row.quotationId!, acceptedOn: row.acceptedOn, note, proof: null,
          noProofReason: note.trim().slice(0, 500), source: "backfill", batchId,
        })
        result.accepted++
        outboxIds.push(...accepted.outboxIds)
        if (accepted.needsReplan) result.needsReplan.push(row.funnelName)
      }
      return { result, outboxIds, tenantId: ctx.tenantId }
    })
    scheduleOutboxDrain(outcome.tenantId, outcome.outboxIds)
    revalidatePath("/quotations")
    revalidatePath("/funnel")
    revalidatePath("/payment-milestones")
    return outcome.result
  })
}
