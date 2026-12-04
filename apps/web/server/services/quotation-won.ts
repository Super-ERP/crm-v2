import "server-only"
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  accounts,
  attachments,
  opportunityProducts,
  auditLog,
  funnels,
  paymentMilestones,
  pipelineStages,
  projects,
  quotations,
  stageApprovalRequests,
  tenantSettings,
} from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { toDateString } from "@/lib/dates"
import { BILLING_MONTHS, milestonePresetRows, validateBillingSchedule, type BillingScheduleInput } from "@/lib/billing-schedule"
import { loadFunnelProductTotals } from "./billing-schedule"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import { isPrimaryEligibleStatus } from "@/lib/quotation-primary"
import { isQuotationLapsed } from "@/lib/quotation-role-rules"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import {
  evaluateWonChecks,
  isFunnelOnlyWon,
  PENDING_WON_LOCK_MESSAGE,
  type WonCheck,
  type WonCheckInput,
  type WonRequestPayload,
} from "@/lib/quotation-won"
import { writeAudit } from "@/server/audit"
import { logActivity } from "./activity"
import { lookupMemberName } from "./notifications"
import { assertFunnelCodeAccess, assignFunnelProjectCode } from "./project-code-assignment"
import { reassignPrimaryAfterRemoval } from "./quotation-primary"
import { syncFunnelProductsFromQuote } from "./quote-sync"
import {
  advanceStageInTx,
  cancelOtherPendingApprovalRequests,
  missingStageEntryFields,
  wouldNeedStageApproval,
} from "./stage"
import { quoteNet, syncOpportunityAmount } from "./value"

export const QUOTATION_WON = "quotation.won"
export const QUOTATION_WON_UNDONE = "quotation.won_undone"
/** Pre-JIE-113 audit action; still read when undoing an older acceptance. */
const LEGACY_ACCEPTANCE_RECORDED = "quotation.acceptance_recorded"

export type StoredFile = { fileName: string; contentType: string; byteSize: number; storageKey: string }

export type WonPreflight = {
  quotation: { id: string; quoteNumber: string; status: QuotationStatus; quoteDate: string | null; validUntil: string | null; net: string; currency: string }
  funnel: { id: string; name: string; stageName: string; status: string; projectCode: string | null; projectNatureCode: string | null; accountId: string }
  checks: WonCheck[]
  outcome: "move" | "approval" | "already_won"
  ask: { nature: boolean; projectCode: boolean }
  otherWon: { id: string; quoteNumber: string } | null
}

export type MarkWonInput = {
  quotationId: string
  acceptedOn: string
  note: string
  proof: StoredFile | null
  noProofReason: string | null
  projectNatureCode?: string
  projectCodeChoice?: ProjectCodeChoice
  source: "manual" | "backfill"
  batchId?: string
}

export type MarkWonResult = {
  funnelId: string
  quoteNumber: string
  outcome: "moved" | "approval_requested" | "already_won"
  approvalRequestId?: string
  /** Won request only: who has to approve it. */
  approverName?: string | null
  outboxIds: string[]
  /** Milestones point at another quotation and could not be re-linked safely. */
  needsReplan?: boolean
}

type QuoteRow = typeof quotations.$inferSelect
type FunnelRow = typeof funnels.$inferSelect

const cents = (value: string | number) => Math.round(Number(value) * 100)

/** Make `quoteId` the Funnel's single primary quotation and re-value the Funnel. */
async function makePrimary(tx: Tx, ctx: ServerContext, funnelId: string, quoteId: string) {
  await tx.update(quotations).set({ isPrimary: false }).where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), ne(quotations.id, quoteId)))
  await tx.update(quotations).set({ isPrimary: true }).where(eq(quotations.id, quoteId))
  await tx.update(funnels).set({ primaryQuotationId: quoteId, updatedAt: new Date() }).where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId)))
  await syncOpportunityAmount(tx, ctx, funnelId)
  await syncFunnelProductsFromQuote(tx, ctx.tenantId, funnelId, quoteId)
}

/** Open milestones (no invoice, no finance history) on the Funnel and how they relate to `quote`. */
async function milestonePlan(tx: Tx, ctx: ServerContext, funnelId: string, quote: { id: string; subtotal: string | null; discountTotal: string | null }) {
  const rows = await tx.select().from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
  const history = rows.length
    ? await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id = ${funnelId} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id))`)
    : []
  const historical = new Set(history.map(row => row.id))
  const toMove = rows.filter(row => !historical.has(row.id) && row.quotationId !== quote.id)
  const totalMatches = rows.reduce((sum, row) => sum + cents(row.amount), 0) === cents(quoteNet(quote))
  // Rows tied to another quotation's line items can't follow the quotation.
  const relinkSafe = totalMatches && !toMove.some(row => row.quotationLineItemId)
  return { count: rows.length, toMove, relinkSafe }
}

/**
 * Move open (uninvoiced, no finance history) milestones onto the Won
 * quotation when that is safe: no row is tied to another quotation's line
 * item and the whole schedule still equals the quotation net. Otherwise leave
 * them and report that the schedule needs re-planning.
 */
async function relinkMilestones(tx: Tx, ctx: ServerContext, funnelId: string, quote: { id: string; subtotal: string | null; discountTotal: string | null }) {
  const plan = await milestonePlan(tx, ctx, funnelId, quote)
  if (!plan.toMove.length) return { relinked: 0, needsReplan: false }
  if (!plan.relinkSafe) return { relinked: 0, needsReplan: true }
  await tx.update(paymentMilestones).set({ quotationId: quote.id, updatedAt: new Date() }).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), inArray(paymentMilestones.id, plan.toMove.map(row => row.id))))
  return { relinked: plan.toMove.length, needsReplan: false }
}

/**
 * Seed the default single 100% milestone (invoice month = the month accepted)
 * when the Funnel has no milestones at all. Inserted directly rather than via
 * saveBillingSchedule because a Won request may name a quotation that is not
 * (or cannot yet be) the primary one.
 */
export async function seedDefaultMilestone(tx: Tx, ctx: ServerContext, funnelId: string, quote: { id: string; subtotal: string | null; discountTotal: string | null }, acceptedOn: string): Promise<boolean> {
  const [existing] = await tx.select({ id: paymentMilestones.id }).from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt))).limit(1)
  if (existing) return false
  const net = quoteNet(quote)
  if (cents(net) <= 0) return false
  const [year, month] = acceptedOn.split("-").map(Number)
  // With a Product List, seed one milestone per product so each product's total is met.
  const products = (await loadFunnelProductTotals(tx, ctx.tenantId, funnelId)).filter(p => cents(p.totalPrice) > 0)
  const rows: BillingScheduleInput[] = products.length
    ? products.map(p => ({ title: p.description, amount: p.totalPrice, opportunityProductId: p.id, expectedInvoiceMonth: BILLING_MONTHS[month - 1], expectedInvoiceYear: year }))
    : milestonePresetRows(net, "100", BILLING_MONTHS[month - 1], year)
  validateBillingSchedule(rows)
  await tx.insert(paymentMilestones).values(rows.map((row, index) => ({
    tenantId: ctx.tenantId,
    funnelId,
    quotationId: quote.id,
    opportunityProductId: row.opportunityProductId ?? null,
    title: row.title,
    amount: row.amount,
    expectedInvoiceMonth: row.expectedInvoiceMonth,
    expectedInvoiceYear: row.expectedInvoiceYear,
    sortOrder: index,
  })))
  return true
}

function findUniqueViolation(error: unknown): boolean {
  for (let e = error as { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown } | undefined, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) {
    if (e.code === "23505" && (e.constraint_name === "quotations_won_uq" || e.constraint === "quotations_won_uq" || e.message?.includes("quotations_won_uq"))) return true
  }
  return false
}

async function otherWonQuotation(tx: Tx, ctx: ServerContext, funnelId: string, quoteId: string) {
  const [other] = await tx.select({ id: quotations.id, quoteNumber: quotations.quoteNumber }).from(quotations)
    .where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), ne(quotations.id, quoteId), isNull(quotations.deletedAt), eq(quotations.status, "won"))).limit(1)
  return other ?? null
}

/** The stored accepted_at as the Asia/Kuala_Lumpur calendar day it was recorded for. */
function storedAcceptedOn(acceptedAt: Date | null): string {
  if (!acceptedAt) return toDateString()
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(acceptedAt)
}

/**
 * Whether the actor may move (or request to move) the Funnel to Closed Won
 * through Mark as Won. Sales Admin holds `quotation.manage_any` but not
 * `stage.advance` (ruling R16); this stands in for it on this path only, not
 * for ordinary stage moves.
 */
function canCloseFunnelThroughWon(ctx: ServerContext): boolean {
  return ctx.can(PERMISSIONS.STAGE_ADVANCE) || ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)
}

const otherWonMessage = (quoteNumber: string) => `${quoteNumber} is already Won for this Funnel. A VO or extra PO needs a new Funnel.`

type WonContext = {
  quote: QuoteRow
  funnel: FunnelRow
  stageName: string
  wonStageId: string | null
  otherWon: { id: string; quoteNumber: string } | null
  outcome: WonPreflight["outcome"]
  /** Won request only: the quotation becomes Primary (and takes the milestones) at request time. */
  becomesPrimary: boolean
  checkInput: WonCheckInput
}

/** Everything the checks need, read-only. The caller decides whether rows are locked first. */
async function loadWonContext(
  tx: Tx,
  ctx: ServerContext,
  quote: QuoteRow,
  funnel: FunnelRow,
  input: { acceptedOn: string; hasProof: boolean; noProofReason: string | null }
): Promise<WonContext> {
  const stages = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, funnel.pipelineId)).orderBy(asc(pipelineStages.sortOrder))
  const current = stages.find(stage => stage.id === funnel.currentStageId)
  const wonStage = stages.find(stage => stage.kind === "WON") ?? null
  const otherWon = await otherWonQuotation(tx, ctx, funnel.id, quote.id)
  const funnelStatus = funnel.status as WonCheckInput["funnelStatus"]
  const alreadyWon = funnelStatus === "won"
  const closing = funnelStatus === "open" && !!wonStage

  const needsApproval = closing ? await wouldNeedStageApproval(tx, ctx, funnel, wonStage!.id) : false
  const outcome: WonPreflight["outcome"] = alreadyWon ? "already_won" : needsApproval ? "approval" : "move"

  const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
  const natureConfigured = !!funnel.projectNatureCode?.trim() && !!settings?.natures?.some(type => type.code === funnel.projectNatureCode)
  const [account] = await tx.select({ code: accounts.code }).from(accounts).where(and(eq(accounts.id, funnel.accountId), isNull(accounts.deletedAt))).limit(1)
  const missingStageFields = closing ? await missingStageEntryFields(tx, ctx, funnel, wonStage!.id) : []

  const plan = await milestonePlan(tx, ctx, funnel.id, quote)
  // A direct Won makes the quotation Primary and re-links the milestones. A
  // Won request does so at request time too (ruling R8), but only when the
  // quotation may be Primary; a Draft / Expired one leaves them where they
  // are, so rows on another quotation fail the request-time billing gate.
  const isPrimary = funnel.primaryQuotationId === quote.id
  const becomesPrimary = outcome === "approval" && !isPrimary && isPrimaryEligibleStatus(quote.status)
  const takesOver = outcome !== "approval" || isPrimary || becomesPrimary
  const totalMatches = takesOver ? plan.relinkSafe : plan.relinkSafe && plan.toMove.length === 0
  const quoteNumberOf = async (id: string | null) => {
    if (!id) return null
    const [row] = await tx.select({ quoteNumber: quotations.quoteNumber }).from(quotations).where(eq(quotations.id, id)).limit(1)
    return row?.quoteNumber ?? null
  }
  const plannedAgainst = !takesOver && plan.toMove.length > 0 ? await quoteNumberOf(plan.toMove[0].quotationId) : null
  let productsFollowQuoteNumber: string | null = null
  if (!takesOver) {
    const [products] = await tx.select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${opportunityProducts.totalPrice}), 0)::text` })
      .from(opportunityProducts).where(and(eq(opportunityProducts.tenantId, ctx.tenantId), eq(opportunityProducts.funnelId, funnel.id)))
    if (products && products.n > 0 && cents(products.total) !== cents(quoteNet(quote))) {
      productsFollowQuoteNumber = (await quoteNumberOf(funnel.primaryQuotationId)) ?? "the Primary quotation"
    }
  }

  const [pending] = wonStage
    ? await tx.select({ name: pipelineStages.name }).from(stageApprovalRequests)
      .innerJoin(pipelineStages, eq(pipelineStages.id, stageApprovalRequests.targetStageId))
      .where(and(eq(stageApprovalRequests.funnelId, funnel.id), eq(stageApprovalRequests.status, "pending"), ne(stageApprovalRequests.targetStageId, wonStage.id)))
      .limit(1)
    : []
  // A pending Won request for another quotation is re-pointed (or closed by a direct move).
  const [pendingWon] = closing
    ? await tx.select({ quoteNumber: quotations.quoteNumber }).from(stageApprovalRequests)
      .innerJoin(quotations, eq(quotations.id, stageApprovalRequests.wonQuotationId))
      .where(and(eq(stageApprovalRequests.funnelId, funnel.id), eq(stageApprovalRequests.status, "pending"), ne(stageApprovalRequests.wonQuotationId, quote.id)))
      .limit(1)
    : []

  const checkInput: WonCheckInput = {
    status: quote.status as QuotationStatus,
    deleted: !!quote.deletedAt,
    manageAny: ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY),
    quoteDate: quote.quoteDate,
    validUntil: quote.validUntil,
    today: toDateString(),
    acceptedOn: input.acceptedOn,
    hasProof: input.hasProof,
    noProofReason: input.noProofReason,
    funnelStatus,
    otherWonQuoteNumber: otherWon?.quoteNumber ?? null,
    needsApproval,
    missingNature: closing && !natureConfigured,
    missingProjectCode: closing && !funnel.projectCode?.trim(),
    missingAccountCode: closing && !account?.code?.trim(),
    missingStageFields,
    milestones: alreadyWon
      // No stage move, so the Closed Won billing gate does not run.
      ? { count: plan.count, relinkable: plan.relinkSafe ? plan.toMove.length : 0, totalMatches: true }
      : { count: plan.count, relinkable: takesOver ? plan.toMove.length : 0, totalMatches, plannedAgainst },
    pendingRequestStageName: closing ? pending?.name ?? null : null,
    pendingWonQuoteNumber: pendingWon?.quoteNumber ?? null,
    becomesPrimaryQuoteNumber: becomesPrimary ? quote.quoteNumber : null,
    productsFollowQuoteNumber,
    noWonStage: funnelStatus === "open" && !wonStage,
    missingStageAdvance: funnelStatus === "open" && !canCloseFunnelThroughWon(ctx),
  }
  return { quote, funnel, stageName: current?.name ?? "", wonStageId: wonStage?.id ?? null, otherWon, outcome, becomesPrimary, checkInput }
}

async function readQuoteAndFunnel(tx: Tx, ctx: ServerContext, quotationId: string, lock: boolean) {
  const [ref] = await tx.select({ funnelId: quotations.funnelId }).from(quotations).where(and(eq(quotations.id, quotationId), eq(quotations.tenantId, ctx.tenantId))).limit(1)
  if (!ref) throw new Error("Quotation not found")
  // Funnel → quotation lock order, shared with billing and primary changes.
  // assertFunnelCodeAccess also enforces the actor's record access; a
  // read-only caller (the preflight) skips the row lock.
  const funnel = await assertFunnelCodeAccess(tx, ctx, ref.funnelId, { lock })
  const query = tx.select().from(quotations).where(and(eq(quotations.id, quotationId), eq(quotations.tenantId, ctx.tenantId))).limit(1)
  const [quote] = lock ? await query.for("update") : await query
  if (!quote || quote.funnelId !== funnel.id) throw new Error("Quotation not found")
  return { quote, funnel }
}

/** What the Mark as Won dialog shows. Writes nothing and takes no row locks. */
export async function getWonPreflight(
  tx: Tx,
  ctx: ServerContext,
  input: { quotationId: string; acceptedOn: string; hasProof: boolean; noProofReason: string | null }
): Promise<WonPreflight> {
  const { quote, funnel } = await readQuoteAndFunnel(tx, ctx, input.quotationId, false)
  const won = await loadWonContext(tx, ctx, quote, funnel, input)
  return {
    quotation: {
      id: quote.id,
      quoteNumber: quote.quoteNumber,
      status: quote.status as QuotationStatus,
      quoteDate: quote.quoteDate,
      validUntil: quote.validUntil,
      net: quoteNet(quote),
      currency: quote.currency,
    },
    funnel: {
      id: funnel.id,
      name: funnel.name,
      stageName: won.stageName,
      status: funnel.status,
      projectCode: funnel.projectCode,
      projectNatureCode: funnel.projectNatureCode,
      accountId: funnel.accountId,
    },
    checks: evaluateWonChecks(won.checkInput),
    outcome: won.outcome,
    ask: { nature: won.checkInput.missingNature, projectCode: won.checkInput.missingProjectCode },
    otherWon: won.otherWon,
  }
}

function normalizeMarkInput(input: MarkWonInput) {
  const note = input.note.trim()
  if (note.length > 2000) throw new Error("Keep the note under 2,000 characters.")
  const noProofReason = input.noProofReason?.trim() || null
  if (noProofReason && noProofReason.length > 500) throw new Error("Keep the reason for having no Proof of Purchase under 500 characters.")
  return { note, noProofReason: input.proof ? null : noProofReason }
}

/**
 * Mark a quotation Won and close its Funnel in the caller's transaction: the
 * quotation becomes Won + Primary and the Funnel moves to Closed Won with the
 * same entry checks as a manual move. Below 4a without stage-approval rights
 * it creates a Won request instead and leaves the quotation unchanged. The
 * caller holds `quotation.accept` and drains `outboxIds` after commit; moving
 * the Funnel also needs `stage.advance` or `quotation.manage_any` (R16).
 */
export async function markQuotationWon(tx: Tx, ctx: ServerContext, input: MarkWonInput): Promise<MarkWonResult> {
  const { note, noProofReason } = normalizeMarkInput(input)
  const { quote, funnel } = await readQuoteAndFunnel(tx, ctx, input.quotationId, true)

  // Inline Project Nature and Project Code from the dialog, before the checks.
  if (input.projectNatureCode?.trim() && !funnel.projectNatureCode?.trim() && funnel.status === "open") {
    const code = input.projectNatureCode.trim()
    const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    if (!settings?.natures?.some(type => type.code === code)) throw new Error("Select a configured Project Nature.")
    const natures = funnel.projectNatures?.length ? funnel.projectNatures : [code]
    await tx.update(funnels).set({ projectNatureCode: code, projectNatures: natures, updatedAt: new Date() }).where(eq(funnels.id, funnel.id))
    await writeAudit(tx, ctx, { action: "funnel.project_nature_changed", entityType: "opportunity", entityId: funnel.id, before: { projectNatureCode: null }, after: { projectNatureCode: code }, metadata: { source: "quotation_won", quotationId: quote.id } })
    funnel.projectNatureCode = code
    funnel.projectNatures = natures
  }
  if (input.projectCodeChoice && !funnel.projectCode?.trim() && funnel.status === "open") {
    funnel.projectCode = await assignFunnelProjectCode(tx, ctx, funnel.id, input.projectCodeChoice)
  }

  // Already Won on an open Funnel (ruling R9): the Won is on record, so only
  // the Funnel moves; the stored date is kept and no new proof is stored.
  const funnelOnly = isFunnelOnlyWon(quote.status as QuotationStatus, funnel.status)
  const acceptedOn = funnelOnly ? storedAcceptedOn(quote.acceptedAt) : input.acceptedOn
  const proof = funnelOnly ? null : input.proof
  const won = await loadWonContext(tx, ctx, quote, funnel, { acceptedOn, hasProof: !!proof, noProofReason })
  // A permission failure stays a FORBIDDEN error (humanized, with who to ask), ahead of the other blockers.
  if (won.outcome !== "already_won" && !canCloseFunnelThroughWon(ctx)) throw new Error("FORBIDDEN: missing stage.advance")
  const blocker = evaluateWonChecks(won.checkInput).find(check => check.level === "blocker")
  if (blocker) throw new Error(blocker.message)
  if (won.outcome !== "already_won") {
    if (!won.wonStageId) throw new Error("This pipeline has no Closed Won stage.")
    if (won.checkInput.missingNature) throw new Error("Choose the Project Nature before marking this quotation as Won.")
    if (won.checkInput.missingProjectCode) throw new Error("Choose the Project Code before marking this quotation as Won.")
  }

  let attachmentId: string | null = null
  if (proof) {
    const [row] = await tx.insert(attachments).values({
      tenantId: ctx.tenantId,
      attachableType: "quotation",
      attachableId: quote.id,
      fileName: proof.fileName,
      contentType: proof.contentType,
      byteSize: proof.byteSize,
      storageKey: proof.storageKey,
      uploadedByMemberId: ctx.memberId,
    }).returning({ id: attachments.id })
    attachmentId = row.id
  }

  const payload: WonRequestPayload = {
    acceptedOn,
    note,
    attachmentId,
    noProofReason: funnelOnly ? null : noProofReason,
    lapsed: !funnelOnly && isQuotationLapsed(quote.validUntil, won.checkInput.today),
    validUntil: quote.validUntil,
    previousStatus: quote.status as QuotationStatus,
  }
  const base = { funnelId: funnel.id, quoteNumber: quote.quoteNumber }

  if (won.outcome === "already_won") {
    const applied = await applyQuotationWon(tx, ctx, quote.id, payload, { source: input.source, stageOutcome: "already_won", batchId: input.batchId })
    return { ...base, outcome: "already_won", outboxIds: [], needsReplan: applied.needsReplan }
  }

  // The Funnel already holds a code: re-confirm it, as the stage dialog does for 4a → Closed Won.
  const projectCodeChoice: ProjectCodeChoice | undefined = funnel.projectCode ? { mode: "existing", code: funnel.projectCode } : input.projectCodeChoice

  if (won.outcome === "move") {
    const applied = await applyQuotationWon(tx, ctx, quote.id, payload, { source: input.source, stageOutcome: "moved", batchId: input.batchId })
    const advanced = await advanceStageInTx(tx, ctx, {
      funnelId: funnel.id, targetStageId: won.wonStageId!, source: "quote_won", projectCodeChoice, skipPpvvc: false, wonQuotationId: quote.id,
    })
    if (!advanced.moved) throw new Error("The Funnel could not be moved to Closed Won. Try again.")
    return { ...base, outcome: "moved", outboxIds: advanced.outboxIds, needsReplan: applied.needsReplan }
  }

  // Won request: the quotation's status and the Funnel change together when
  // it is approved. A quotation that may be Primary becomes Primary now and
  // takes over the milestones, so Finance's forecast follows it (ruling R8).
  if (won.becomesPrimary) {
    await makePrimary(tx, ctx, funnel.id, quote.id)
    await writeAudit(tx, ctx, {
      action: "quotation.primary_set",
      entityType: "quotation",
      entityId: quote.id,
      before: { primaryQuotationId: funnel.primaryQuotationId },
      after: { primaryQuotationId: quote.id },
      metadata: { source: "quotation_won_request" },
    })
  }
  if (won.becomesPrimary || funnel.primaryQuotationId === quote.id) {
    await relinkMilestones(tx, ctx, funnel.id, quote)
  }
  // Ruling R17: a backfill never seeds a milestone (old deals may be invoiced outside the CRM).
  const seededMilestone = input.source === "backfill" ? false : await seedDefaultMilestone(tx, ctx, funnel.id, quote, acceptedOn)
  await cancelOtherPendingApprovalRequests(tx, ctx, funnel.id, won.wonStageId!)
  const requested = await advanceStageInTx(tx, ctx, {
    funnelId: funnel.id, targetStageId: won.wonStageId!, projectCodeChoice, skipPpvvc: false, wonQuotationId: quote.id, wonRequest: payload, wonSeededMilestone: seededMilestone,
  })
  if (requested.moved) throw new Error("The Funnel moved without the expected approval. Try again.")
  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: funnel.id,
    type: "system",
    subject: `Quotation ${quote.quoteNumber} marked as Won — waiting for approval`,
  })
  const [request] = requested.approvalRequestId
    ? await tx.select({ approverMemberId: stageApprovalRequests.approverMemberId }).from(stageApprovalRequests).where(eq(stageApprovalRequests.id, requested.approvalRequestId)).limit(1)
    : []
  const approverName = request?.approverMemberId ? await lookupMemberName(tx, ctx.tenantId, request.approverMemberId) : null
  return { ...base, outcome: "approval_requested", approvalRequestId: requested.approvalRequestId, approverName, outboxIds: requested.outboxIds }
}

/** The pending Won request naming this quotation, if any. While it exists the quotation is locked from edits and status changes. */
export async function pendingWonRequestFor(tx: Tx, tenantId: string, quotationId: string): Promise<{ id: string } | null> {
  const [row] = await tx.select({ id: stageApprovalRequests.id }).from(stageApprovalRequests)
    .where(and(eq(stageApprovalRequests.tenantId, tenantId), eq(stageApprovalRequests.wonQuotationId, quotationId), eq(stageApprovalRequests.status, "pending")))
    .limit(1)
  return row ?? null
}

/** Refuse an edit or status change while a Won request for the quotation waits for approval. */
export async function assertNoPendingWonRequest(tx: Tx, tenantId: string, quotationId: string): Promise<void> {
  if (await pendingWonRequestFor(tx, tenantId, quotationId)) throw new Error(PENDING_WON_LOCK_MESSAGE)
}

/** Applies the quotation side (status, Primary, relink/seed milestones, audit). Used by markQuotationWon and decideApproval. */
export async function applyQuotationWon(
  tx: Tx,
  ctx: ServerContext,
  quotationId: string,
  payload: WonRequestPayload,
  meta: { source: string; stageOutcome: MarkWonResult["outcome"]; batchId?: string }
): Promise<{ relinkedMilestones: number; needsReplan: boolean; seededMilestone: boolean }> {
  const [q] = await tx.select().from(quotations).where(and(eq(quotations.id, quotationId), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt))).limit(1).for("update")
  if (!q) throw new Error("Quotation not found")
  // Already Won (ruling R9): the status and date stay; only the rest is re-applied.
  const funnelOnly = q.status === "won"
  if (!funnelOnly) {
    try {
      // Savepoint: a unique violation must not abort the caller's transaction
      // before it is turned into the friendly message.
      await tx.transaction(async (sp) => {
        await sp.update(quotations).set({ status: "won", acceptedAt: new Date(`${payload.acceptedOn}T00:00:00+08:00`), updatedAt: new Date() }).where(eq(quotations.id, q.id))
      })
    } catch (error) {
      if (!findUniqueViolation(error)) throw error
      const other = await otherWonQuotation(tx, ctx, q.funnelId, q.id)
      throw new Error(otherWonMessage(other?.quoteNumber ?? "Another quotation"))
    }
  }
  await makePrimary(tx, ctx, q.funnelId, q.id)
  const milestones = await relinkMilestones(tx, ctx, q.funnelId, q)
  // Ruling R17: no default milestone for a backfill or a Funnel that was
  // already Closed Won; those deals may have been invoiced outside the CRM.
  const seeds = meta.source !== "backfill" && meta.stageOutcome !== "already_won"
  const seededMilestone = seeds ? await seedDefaultMilestone(tx, ctx, q.funnelId, q, payload.acceptedOn) : false

  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: q.funnelId,
    type: "system",
    subject: funnelOnly
      ? `Quotation ${q.quoteNumber} (already Won) closed the Funnel`
      : `Quotation ${q.quoteNumber} marked as Won (accepted ${payload.acceptedOn})`,
  })
  await writeAudit(tx, ctx, {
    action: QUOTATION_WON,
    entityType: "quotation",
    entityId: q.id,
    before: { status: q.status, isPrimary: q.isPrimary, acceptedAt: q.acceptedAt },
    after: { status: "won", acceptedOn: payload.acceptedOn, funnelId: q.funnelId, amount: quoteNet(q) },
    metadata: {
      note: payload.note,
      source: meta.source,
      batchId: meta.batchId ?? null,
      lapsed: payload.lapsed,
      validUntil: payload.validUntil,
      attachmentId: payload.attachmentId,
      noProofReason: payload.noProofReason,
      previousStatus: payload.previousStatus,
      stageOutcome: meta.stageOutcome,
      funnelOnly,
      relinkedMilestones: milestones.relinked,
      needsReplan: milestones.needsReplan,
      seededMilestone,
    },
  })
  return { relinkedMilestones: milestones.relinked, needsReplan: milestones.needsReplan, seededMilestone }
}

/** Backfill helper: a Won quotation exists but is not primary. */
export async function switchToWonPrimary(tx: Tx, ctx: ServerContext, funnelId: string, batchId: string, note: string) {
  await tx.execute(sql`select id from funnels where tenant_id=${ctx.tenantId} and id=${funnelId} for update`)
  const [won] = await tx.select().from(quotations).where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), eq(quotations.status, "won"), isNull(quotations.deletedAt))).limit(1).for("update")
  if (!won) throw new Error("No Won quotation on this Funnel")
  const [funnel] = await tx.select({ primaryQuotationId: funnels.primaryQuotationId }).from(funnels).where(eq(funnels.id, funnelId)).limit(1)
  await makePrimary(tx, ctx, funnelId, won.id)
  const milestones = await relinkMilestones(tx, ctx, funnelId, won)
  await writeAudit(tx, ctx, {
    action: "quotation.primary_set",
    entityType: "quotation",
    entityId: won.id,
    before: { primaryQuotationId: funnel?.primaryQuotationId ?? null },
    after: { primaryQuotationId: won.id },
    metadata: { note, source: "backfill", batchId, relinkedMilestones: milestones.relinked, needsReplan: milestones.needsReplan },
  })
  return { quoteNumber: won.quoteNumber, ...milestones }
}

/**
 * Undo Won (caller holds `quotation.acceptance_undo`: Owner / Admin / Sales
 * Admin). The quotation returns to the status it had before it was Won (from
 * the audit trail; Sent if unknown) and keeps Primary only when that status
 * allows it. If this Won moved the Funnel to Closed Won, the Funnel goes back
 * to 4a directly, with the reason as the reopen reason; a Funnel that was
 * already Closed Won stays. Refused while a milestone on the quotation is
 * invoiced or has finance history, or a Project is linked. The caller drains
 * `outboxIds` after commit.
 */
export async function undoQuotationWon(
  tx: Tx,
  ctx: ServerContext,
  input: { quotationId: string; reason: string }
): Promise<{ funnelId: string; status: QuotationStatus; funnelReopened: boolean; outboxIds: string[] }> {
  const reason = input.reason.trim()
  if (!reason) throw new Error("Enter a reason for undoing Won.")
  await tx.execute(sql`select id from funnels where tenant_id=${ctx.tenantId} and id=(select funnel_id from quotations where id=${input.quotationId} and tenant_id=${ctx.tenantId}) for update`)
  const [q] = await tx.select().from(quotations).where(and(eq(quotations.id, input.quotationId), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt))).limit(1).for("update")
  if (!q) throw new Error("Quotation not found")
  if (q.status !== "won") throw new Error("Only a Won quotation can have Won undone.")
  const locked = await tx.execute(sql`select 1 from payment_milestones m where m.quotation_id = ${q.id} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id)) limit 1`)
  if (locked.length) throw new Error("A payment milestone on this quotation has been invoiced, so Won can’t be undone.")
  const linkedProject = await tx.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.tenantId, ctx.tenantId), isNull(projects.deletedAt), or(eq(projects.quotationId, q.id), eq(projects.funnelId, q.funnelId))))
    .limit(1)
  if (linkedProject.length) throw new Error("A Project is linked to this quotation or its Funnel. Archive or unlink the Project first.")

  const audits = await tx.select({ action: auditLog.action, before: auditLog.before, metadata: auditLog.metadata }).from(auditLog)
    .where(and(eq(auditLog.tenantId, ctx.tenantId), eq(auditLog.entityType, "quotation"), eq(auditLog.entityId, q.id), inArray(auditLog.action, [QUOTATION_WON, LEGACY_ACCEPTANCE_RECORDED])))
    .orderBy(desc(auditLog.createdAt))
  type WonMeta = { previousStatus?: QuotationStatus; funnelOnly?: boolean; stageOutcome?: string }
  const metaOf = (a: { metadata: unknown }) => (a.metadata ?? {}) as WonMeta
  // The real previous status comes from the latest Won that changed the quotation (a Funnel-only re-mark records "won"),
  // then the legacy acceptance audit. The Funnel outcome comes from the LATEST Won audit of any kind.
  const statusAudit = audits.find((a) => a.action === QUOTATION_WON && !metaOf(a).funnelOnly)
    ?? audits.find((a) => a.action === LEGACY_ACCEPTANCE_RECORDED)
  const previous = statusAudit?.action === QUOTATION_WON
    ? metaOf(statusAudit).previousStatus
    : (statusAudit?.before as { status?: QuotationStatus } | null)?.status
  const restored: QuotationStatus = previous && previous !== "won" ? previous : "sent"
  const latestWon = audits.find((a) => a.action === QUOTATION_WON)
  const reopen = latestWon !== undefined && metaOf(latestWon).stageOutcome === "moved"

  const [funnel] = await tx.select({ status: funnels.status, pipelineId: funnels.pipelineId }).from(funnels)
    .where(and(eq(funnels.id, q.funnelId), eq(funnels.tenantId, ctx.tenantId))).limit(1)
  let target: string | null = null
  if (reopen && funnel?.status === "won") {
    const [stage4a] = await tx.select({ id: pipelineStages.id }).from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, funnel.pipelineId), eq(pipelineStages.code, "4a"))).limit(1)
    if (!stage4a) throw new Error("This pipeline has no 4a stage to reopen the Funnel at.")
    target = stage4a.id
  }

  const clearedPrimary = q.isPrimary && !isPrimaryEligibleStatus(restored)
  await tx
    .update(quotations)
    .set({
      status: restored,
      acceptedAt: null,
      ...(clearedPrimary ? { isPrimary: false } : {}),
      updatedAt: new Date(),
    })
    .where(eq(quotations.id, q.id))
  if (clearedPrimary) {
    await reassignPrimaryAfterRemoval(tx, ctx, q.funnelId, q.id)
  }
  let outboxIds: string[] = []
  if (target) {
    // Won → 4a is a direct rollback (the undo right covers it; no stage.advance or approval needed).
    const advanced = await advanceStageInTx(tx, ctx, { funnelId: q.funnelId, targetStageId: target, reason, source: "manual", skipPpvvc: true })
    if (!advanced.moved) throw new Error("The Funnel could not be reopened at 4a. Try again.")
    outboxIds = advanced.outboxIds
  }
  await logActivity(tx, ctx, { entityType: "opportunity", entityId: q.funnelId, type: "system", subject: `Quotation ${q.quoteNumber} Won undone${target ? "; Funnel reopened at 4a" : ""}` })
  await writeAudit(tx, ctx, {
    action: QUOTATION_WON_UNDONE,
    entityType: "quotation",
    entityId: q.id,
    before: { status: "won", acceptedAt: q.acceptedAt },
    after: { status: restored },
    metadata: { reason, funnelReopened: target !== null },
  })
  return { funnelId: q.funnelId, status: restored, funnelReopened: target !== null, outboxIds }
}
