import "server-only"
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  accounts,
  attachments,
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
import { businessToday } from "@/lib/dates"
import { BILLING_MONTHS, milestonePresetRows, validateBillingSchedule, type BillingScheduleInput } from "@/lib/billing-schedule"
import { loadFunnelProductTotals } from "./billing-schedule"
import type { ProjectCodeChoice } from "@/lib/commit-stage"
import { isQuotationLapsed } from "@/lib/quotation-role-rules"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import {
  evaluateWonChecks,
  isFunnelOnlyWon,
  PENDING_WON_LOCK_MESSAGE,
  type RealisationKind,
  type WonCheck,
  type WonCheckInput,
  type WonRequestPayload,
} from "@/lib/quotation-won"
import { writeAudit } from "@/server/audit"
import type { VoidBlocker, VoidBlockerRecord } from "@/lib/record-void"
import { logActivity } from "./activity"
import { lookupMemberName } from "./notifications"
import { assertFunnelCodeAccess, assignFunnelProjectCode } from "./project-code-assignment"
import {
  advanceStageInTx,
  cancelOtherPendingApprovalRequests,
  missingStageEntryFieldEntries,
  wouldNeedStageApproval,
} from "./stage"
import { quoteNet, syncOpportunityAmount } from "./value"
import { getAccountFamily, isAccountInFamily } from "./account-family"

export const QUOTATION_WON = "quotation.won"
export const QUOTATION_WON_UNDONE = "quotation.won_undone"
/** Pre-JIE-113 audit action; still read when undoing an older acceptance. */
const LEGACY_ACCEPTANCE_RECORDED = "quotation.acceptance_recorded"

export type StoredFile = { fileName: string; contentType: string; byteSize: number; storageKey: string }

export type WonPreflight = {
  quotation: { id: string; quoteNumber: string; status: QuotationStatus; quoteDate: string | null; validUntil: string | null; net: string; currency: string }
  funnel: { id: string; opportunityId: string; name: string; stageName: string; status: string; projectCode: string | null; projectNatureCode: string | null; accountId: string }
  bomTotal?: string
  checks: WonCheck[]
  outcome: "move" | "approval" | "already_won"
  ask: { nature: boolean; projectCode: boolean }
  missingStageFieldKeys: string[]
  otherWon: { id: string; quoteNumber: string } | null
  otherRealised: Array<{ id: string; quoteNumber: string; realisationKind: RealisationKind | null }>
  realisationKind: RealisationKind
}

export type UndoWonPreflight = {
  canUndo: boolean
  blockers: VoidBlocker[]
  funnelWillReopen: boolean
  remainingWonCount: number
}

export type MarkWonInput = {
  quotationId: string
  acceptedOn: string
  note: string
  proof: StoredFile | null
  noProofReason: string | null
  projectNatureCode?: string
  projectCodeChoice?: ProjectCodeChoice
  realisationKind?: RealisationKind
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

/** Open milestones (no invoice, no finance history) on the Funnel and how they relate to BOM total. */
async function milestonePlan(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; subtotal: string | null; discountTotal: string | null }
) {
  const rows = await tx.select().from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
  const history = rows.length
    ? await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id = ${funnelId} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`)
    : []
  const historical = new Set(history.map(row => row.id))
  const toMove = rows.filter(row => !historical.has(row.id) && row.quotationId !== quote.id)
  const rowsSum = rows.reduce((sum, row) => sum + cents(row.amount), 0)

  const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}`
  )
  const targetCents = scopeAgg && scopeAgg.n > 0 ? cents(scopeAgg.total) : cents(quoteNet(quote))
  return { count: rows.length, toMove, relinkSafe: rowsSum === targetCents, targetCents }
}

/**
 * Move open (uninvoiced, no finance history) milestones onto the Won
 * quotation when that is safe and the whole schedule equals the BOM total.
 */
async function relinkMilestones(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; subtotal: string | null; discountTotal: string | null }
) {
  const plan = await milestonePlan(tx, ctx, funnelId, quote)
  if (!plan.toMove.length) return { relinked: 0, needsReplan: false }
  if (!plan.relinkSafe) return { relinked: 0, needsReplan: true }
  await tx.update(paymentMilestones).set({ quotationId: quote.id, quotationLineItemId: null, updatedAt: new Date() }).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), inArray(paymentMilestones.id, plan.toMove.map(row => row.id))))
  return { relinked: plan.toMove.length, needsReplan: false }
}

/**
 * Seed the default single 100% milestone (invoice month = the month accepted)
 * when the Funnel has no milestones at all. Always totals BOM net (fallback quote net).
 */
export async function seedDefaultMilestone(tx: Tx, ctx: ServerContext, funnelId: string, quote: { id: string; subtotal: string | null; discountTotal: string | null }, acceptedOn: string): Promise<boolean> {
  const [existing] = await tx.select({ id: paymentMilestones.id }).from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt))).limit(1)
  if (existing) return false
  const products = await loadFunnelProductTotals(tx, ctx.tenantId, funnelId)
  const net = products.length
    ? (products.reduce((sum, product) => sum + cents(product.totalPrice), 0) / 100).toFixed(2)
    : quoteNet(quote)
  if (cents(net) <= 0) return false
  const [year, month] = acceptedOn.split("-").map(Number)
  const onlyProductId = products.length === 1 ? products[0].id : null
  const rows: BillingScheduleInput[] = milestonePresetRows(net, "100", BILLING_MONTHS[month - 1], year)
    .map(row => ({ ...row, opportunityProductId: onlyProductId }))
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

async function seedPartialMilestones(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; quoteNumber: string; billToAccountId: string | null; subtotal: string | null; discountTotal: string | null },
  acceptedOn: string
): Promise<boolean> {
  const [existing] = await tx
    .select({ id: paymentMilestones.id })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
    .limit(1)
  if (existing) return false

  const quoteCents = cents(quoteNet(quote))
  const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}`
  )
  const dealScopeCents = scopeAgg && scopeAgg.n > 0 ? cents(scopeAgg.total) : quoteCents
  if (quoteCents <= 0 && dealScopeCents <= 0) return false

  const [year, month] = acceptedOn.split("-").map(Number)
  const invMonth = BILLING_MONTHS[(month || 1) - 1]
  const toInsert: Array<{
    tenantId: string
    funnelId: string
    quotationId: string | null
    accountId: string | null
    title: string
    amount: string
    expectedInvoiceMonth: string
    expectedInvoiceYear: number
    sortOrder: number
  }> = []

  if (quoteCents > 0) {
    const accountId = await resolveFamilySubaccountId(tx, ctx.tenantId, funnelId, quote.billToAccountId)
    toInsert.push({
      tenantId: ctx.tenantId,
      funnelId,
      quotationId: quote.id,
      accountId,
      title: `${quote.quoteNumber} (Realised)`,
      amount: (quoteCents / 100).toFixed(2),
      expectedInvoiceMonth: invMonth,
      expectedInvoiceYear: year,
      sortOrder: 0,
    })
  }
  if (dealScopeCents > quoteCents) {
    toInsert.push({
      tenantId: ctx.tenantId,
      funnelId,
      quotationId: null,
      accountId: null,
      title: "Remaining BOM (planned)",
      amount: ((dealScopeCents - quoteCents) / 100).toFixed(2),
      expectedInvoiceMonth: invMonth,
      expectedInvoiceYear: year,
      sortOrder: toInsert.length,
    })
  }
  if (toInsert.length === 0) return false
  await tx.insert(paymentMilestones).values(toInsert)
  return true
}

async function listOtherRealised(tx: Tx, ctx: ServerContext, funnelId: string, quoteId: string) {
  const rows = await tx
    .select({
      id: quotations.id,
      quoteNumber: quotations.quoteNumber,
      realisationKind: quotations.realisationKind,
    })
    .from(quotations)
    .where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), ne(quotations.id, quoteId), isNull(quotations.deletedAt), eq(quotations.status, "won")))
    .orderBy(asc(quotations.acceptedAt), asc(quotations.createdAt))
  return rows.map((r) => ({
    id: r.id,
    quoteNumber: r.quoteNumber,
    realisationKind: (r.realisationKind as RealisationKind | null) ?? "full",
  }))
}

async function seedAddendumMilestone(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; quoteNumber: string; billToAccountId: string | null; subtotal: string | null; discountTotal: string | null },
  acceptedOn: string
): Promise<boolean> {
  const quoteNetCents = cents(quoteNet(quote))
  if (quoteNetCents <= 0) return false
  const [alreadyLinked] = await tx
    .select({ id: paymentMilestones.id })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), eq(paymentMilestones.quotationId, quote.id), isNull(paymentMilestones.deletedAt)))
    .limit(1)
  if (alreadyLinked) return false
  const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
    sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}`
  )
  const [allocAgg] = await tx.execute<{ total: string }>(
    sql`select coalesce(sum(amount), 0)::text as total from payment_milestones where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId} and deleted_at is null`
  )
  const bomTotalCents = scopeAgg && scopeAgg.n > 0 ? cents(scopeAgg.total) : quoteNetCents
  const allocatedCents = cents(allocAgg?.total ?? "0")
  const gapCents = Math.max(0, Math.min(quoteNetCents, bomTotalCents - allocatedCents))
  if (gapCents <= 0) return false
  const [maxSortRow] = await tx.execute<{ nextOrder: number }>(
    sql`select coalesce(max(sort_order), -1)::int + 1 as "nextOrder" from payment_milestones where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId} and deleted_at is null`
  )
  const [year, month] = acceptedOn.split("-").map(Number)
  const accountId = await resolveFamilySubaccountId(tx, ctx.tenantId, funnelId, quote.billToAccountId)
  await tx.insert(paymentMilestones).values({
    tenantId: ctx.tenantId,
    funnelId,
    quotationId: quote.id,
    accountId,
    title: `${quote.quoteNumber} (Additional)`,
    amount: (gapCents / 100).toFixed(2),
    expectedInvoiceMonth: BILLING_MONTHS[(month || 1) - 1],
    expectedInvoiceYear: year,
    sortOrder: maxSortRow?.nextOrder ?? 0,
  })
  return true
}

async function resolveFamilySubaccountId(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  candidateAccountId: string | null | undefined
): Promise<string | null> {
  if (!candidateAccountId) return null
  const [funnel] = await tx
    .select({ accountId: funnels.accountId })
    .from(funnels)
    .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, funnelId), isNull(funnels.deletedAt)))
    .limit(1)
  if (!funnel?.accountId) return null
  const family = await getAccountFamily(tx, tenantId, funnel.accountId)
  return isAccountInFamily(family, candidateAccountId) ? candidateAccountId : null
}

async function linkPartialMilestonesToQuotation(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; billToAccountId: string | null; subtotal: string | null; discountTotal: string | null }
): Promise<number> {
  const quoteNetCents = cents(quoteNet(quote))
  if (quoteNetCents <= 0) return 0
  const candidates = await tx.execute<{ id: string; amount: string; account_id: string | null; quotation_id: string | null }>(sql`
    select m.id, m.amount::text, m.account_id, m.quotation_id
    from payment_milestones m
    left join quotations q on q.id = m.quotation_id and q.deleted_at is null
    where m.tenant_id = ${ctx.tenantId}
      and m.funnel_id = ${funnelId}
      and m.deleted_at is null
      and m.status <> 'invoiced'
      and not exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled')
      and (m.quotation_id is null or q.id is null or q.status <> 'won')
    order by m.sort_order asc, m.created_at asc
  `)
  if (!candidates.length) return 0

  let toLink: string[] = []
  if (quote.billToAccountId) {
    const accountMatches = candidates.filter((c) => c.account_id === quote.billToAccountId)
    const accountSum = accountMatches.reduce((s, r) => s + cents(r.amount), 0)
    if (accountMatches.length > 0 && accountSum === quoteNetCents) {
      toLink = accountMatches.map((r) => r.id)
    } else {
      const single = accountMatches.find((r) => cents(r.amount) === quoteNetCents)
      if (single) toLink = [single.id]
    }
  }
  if (!toLink.length) {
    const exactSingle = candidates.find((c) => cents(c.amount) === quoteNetCents)
    if (exactSingle) toLink = [exactSingle.id]
  }
  if (!toLink.length) return 0

  await tx
    .update(paymentMilestones)
    .set({ quotationId: quote.id, quotationLineItemId: null, updatedAt: new Date() })
    .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), inArray(paymentMilestones.id, toLink)))
  return toLink.length
}

async function promoteEndClientBillToAccount(tx: Tx, funnelAccountId: string, billToAccountId: string | null) {
  if (!billToAccountId) return
  const [acc] = await tx
    .select({ id: accounts.id, accountType: accounts.accountType, isCustomer: accounts.isCustomer })
    .from(accounts)
    .where(and(eq(accounts.id, billToAccountId), isNull(accounts.deletedAt)))
    .limit(1)
  if (!acc) return
  const eligible =
    (acc.accountType === "client" && (acc.isCustomer === false || acc.isCustomer === null)) ||
    (acc.accountType === "reseller" && acc.isCustomer === false && billToAccountId === funnelAccountId)
  if (eligible) {
    await tx.update(accounts).set({ isCustomer: true }).where(eq(accounts.id, acc.id))
  }
}

/** The stored accepted_at as the Asia/Kuala_Lumpur calendar day it was recorded for. */
function storedAcceptedOn(acceptedAt: Date | null): string {
  if (!acceptedAt) return businessToday()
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

type WonContext = {
  quote: QuoteRow
  funnel: FunnelRow
  stageName: string
  wonStageId: string | null
  otherWon: { id: string; quoteNumber: string } | null
  otherRealised: Array<{ id: string; quoteNumber: string; realisationKind: RealisationKind | null }>
  realisationKind: RealisationKind
  outcome: WonPreflight["outcome"]
  missingStageFieldKeys: string[]
  bomTotal: string
  checkInput: WonCheckInput
}

/** Everything the checks need, read-only. The caller decides whether rows are locked first. */
async function loadWonContext(
  tx: Tx,
  ctx: ServerContext,
  quote: QuoteRow,
  funnel: FunnelRow,
  input: { acceptedOn: string; hasProof: boolean; noProofReason: string | null; realisationKind?: RealisationKind }
): Promise<WonContext> {
  const stages = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, funnel.pipelineId)).orderBy(asc(pipelineStages.sortOrder))
  const current = stages.find(stage => stage.id === funnel.currentStageId)
  const wonStage = stages.find(stage => stage.kind === "WON") ?? null
  const otherRealised = await listOtherRealised(tx, ctx, funnel.id, quote.id)
  const otherWon = otherRealised[0] ? { id: otherRealised[0].id, quoteNumber: otherRealised[0].quoteNumber } : null
  const funnelStatus = funnel.status as WonCheckInput["funnelStatus"]
  const alreadyWon = funnelStatus === "won"
  const closing = funnelStatus === "open" && !!wonStage

  const storedKind = quote.status === "won" ? (quote.realisationKind as RealisationKind | null) : null
  const realisationKind: RealisationKind =
    input.realisationKind ??
    storedKind ??
    (otherRealised.length > 0 ? "partial" : "full")

  const needsApproval = closing ? await wouldNeedStageApproval(tx, ctx, funnel, wonStage!.id) : false
  const outcome: WonPreflight["outcome"] = alreadyWon ? "already_won" : needsApproval ? "approval" : "move"

  const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
  const natureConfigured = !!funnel.projectNatureCode?.trim() && !!settings?.natures?.some(type => type.code === funnel.projectNatureCode)
  const [account] = await tx.select({ code: accounts.code }).from(accounts).where(and(eq(accounts.id, funnel.accountId), isNull(accounts.deletedAt))).limit(1)
  const plan = await milestonePlan(tx, ctx, funnel.id, quote)
  const netCents = cents(quoteNet(quote))
  const zeroValue = netCents === 0 && plan.targetCents === 0
  const rawMissingEntries = closing
    ? await missingStageEntryFieldEntries(tx, ctx, funnel, wonStage!.id, {
        willSeedMilestone: (plan.count === 0 && netCents > 0) || zeroValue,
      })
    : []
  const filteredStageEntries =
    closing && !natureConfigured
      ? rawMissingEntries.filter((entry) => entry.key !== "nature")
      : rawMissingEntries
  const missingStageFields = filteredStageEntries.map((entry) => entry.label)
  const missingStageFieldKeys = filteredStageEntries.map((entry) => entry.key)

  const quoteNumberOf = async (id: string | null) => {
    if (!id) return null
    const [row] = await tx.select({ quoteNumber: quotations.quoteNumber }).from(quotations).where(eq(quotations.id, id)).limit(1)
    return row?.quoteNumber ?? null
  }
  const bomOutdated = quote.bomSupersededAt !== null
  const newerQuoteNumber = bomOutdated ? await quoteNumberOf(quote.bomSupersededById) : null

  const [pending] = wonStage
    ? await tx.select({ name: pipelineStages.name }).from(stageApprovalRequests)
      .innerJoin(pipelineStages, eq(pipelineStages.id, stageApprovalRequests.targetStageId))
      .where(and(eq(stageApprovalRequests.funnelId, funnel.id), eq(stageApprovalRequests.status, "pending"), ne(stageApprovalRequests.targetStageId, wonStage.id)))
      .limit(1)
    : []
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
    today: businessToday(),
    acceptedOn: input.acceptedOn,
    hasProof: input.hasProof,
    noProofReason: input.noProofReason,
    funnelStatus,
    bomOutdated,
    newerQuoteNumber,
    currencyMismatch: quote.currency && funnel.currency && quote.currency !== funnel.currency
      ? { quoteCurrency: quote.currency, funnelCurrency: funnel.currency }
      : null,
    otherWonQuoteNumber: otherWon?.quoteNumber ?? null,
    otherRealisedQuotes: otherRealised,
    realisationKind,
    zeroValue,
    needsApproval,
    missingNature: closing && !natureConfigured,
    missingProjectCode: closing && !funnel.projectCode?.trim(),
    missingAccountCode: closing && !account?.code?.trim(),
    missingStageFields,
    milestones: alreadyWon
      ? { count: plan.count, relinkable: plan.relinkSafe ? plan.toMove.length : 0, totalMatches: true }
      : { count: plan.count, relinkable: realisationKind === "full" ? plan.toMove.length : 0, totalMatches: plan.relinkSafe },
    pendingRequestStageName: closing ? pending?.name ?? null : null,
    pendingWonQuoteNumber: pendingWon?.quoteNumber ?? null,
    noWonStage: funnelStatus === "open" && !wonStage,
    missingStageAdvance: funnelStatus === "open" && !canCloseFunnelThroughWon(ctx),
  }
  return {
    quote,
    funnel,
    stageName: current?.name ?? "",
    wonStageId: wonStage?.id ?? null,
    otherWon,
    otherRealised,
    realisationKind,
    outcome,
    missingStageFieldKeys,
    bomTotal: (plan.targetCents / 100).toFixed(2),
    checkInput,
  }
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
  input: { quotationId: string; acceptedOn: string; hasProof: boolean; noProofReason: string | null; realisationKind?: RealisationKind }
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
      opportunityId: funnel.opportunityId,
      name: funnel.name,
      stageName: won.stageName,
      status: funnel.status,
      projectCode: funnel.projectCode,
      projectNatureCode: funnel.projectNatureCode,
      accountId: funnel.accountId,
    },
    bomTotal: won.bomTotal,
    checks: evaluateWonChecks(won.checkInput),
    outcome: won.outcome,
    ask: { nature: won.checkInput.missingNature, projectCode: won.checkInput.missingProjectCode },
    missingStageFieldKeys: won.missingStageFieldKeys,
    otherWon: won.otherWon,
    otherRealised: won.otherRealised,
    realisationKind: won.realisationKind,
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

  // Already Won on an open Funnel (ruling R9): the Won is on record, so only
  // the Funnel moves; the stored date is kept and no new proof is stored.
  const funnelOnly = isFunnelOnlyWon(quote.status as QuotationStatus, funnel.status)
  const acceptedOn = funnelOnly ? storedAcceptedOn(quote.acceptedAt) : input.acceptedOn
  const proof = funnelOnly ? null : input.proof

  // Pre-evaluate outcome BEFORE mutating Funnel nature/projectCode or inserting
  // proof attachments, so approval requests never burn a sequence or mutate the
  // Funnel before a manager approves.
  const initialWon = await loadWonContext(tx, ctx, quote, funnel, { acceptedOn, hasProof: !!proof, noProofReason, realisationKind: input.realisationKind })
  const deferCommit = initialWon.outcome === "approval"

  // Validate (and apply only when moving immediately) inline Project Nature & Project Code.
  let deferredNatureCode: string | null = null
  let deferredProjectCodeChoice: ProjectCodeChoice | null = null
  const [natureSettings] = input.projectNatureCode?.trim() && funnel.status === "open"
    ? await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    : []
  const isConfiguredNature = (code: string | null) => !!code && !!natureSettings?.natures?.some(type => type.code === code)
  if (input.projectNatureCode?.trim() && funnel.status === "open" && !isConfiguredNature(funnel.projectNatureCode)) {
    const code = input.projectNatureCode.trim()
    if (!isConfiguredNature(code)) throw new Error("Select a configured Project Nature.")
    if (deferCommit) {
      deferredNatureCode = code
    } else {
      const previousNature = funnel.projectNatureCode
      const kept = (funnel.projectNatures ?? []).filter(isConfiguredNature)
      const natures = kept.includes(code) ? kept : [code, ...kept]
      await tx.update(funnels).set({ projectNatureCode: code, projectNatures: natures, updatedAt: new Date() }).where(eq(funnels.id, funnel.id))
      await writeAudit(tx, ctx, { action: "funnel.project_nature_changed", entityType: "opportunity", entityId: funnel.id, before: { projectNatureCode: previousNature }, after: { projectNatureCode: code }, metadata: { source: "quotation_won", quotationId: quote.id } })
      funnel.projectNatureCode = code
      funnel.projectNatures = natures
    }
  }
  if (input.projectCodeChoice && !funnel.projectCode?.trim() && funnel.status === "open") {
    if (deferCommit) {
      deferredProjectCodeChoice = input.projectCodeChoice
    } else {
      funnel.projectCode = await assignFunnelProjectCode(tx, ctx, funnel.id, input.projectCodeChoice)
    }
  }

  const won = deferCommit
    ? initialWon
    : await loadWonContext(tx, ctx, quote, funnel, { acceptedOn, hasProof: !!proof, noProofReason, realisationKind: input.realisationKind })
  // A permission failure stays a FORBIDDEN error (humanized, with who to ask), ahead of the other blockers.
  if (won.outcome !== "already_won" && !canCloseFunnelThroughWon(ctx)) throw new Error("FORBIDDEN: missing stage.advance")
  const checks = evaluateWonChecks({
    ...won.checkInput,
    missingNature: won.checkInput.missingNature && !deferredNatureCode,
    missingProjectCode: won.checkInput.missingProjectCode && !deferredProjectCodeChoice,
  })
  const blocker = checks.find(check => check.level === "blocker")
  if (blocker) throw new Error(blocker.message)
  if (won.outcome !== "already_won") {
    if (!won.wonStageId) throw new Error("This pipeline has no Closed Won stage.")
    if (won.checkInput.missingNature && !deferredNatureCode) throw new Error("Choose the Project Nature before marking this quotation as Won.")
    if (won.checkInput.missingProjectCode && !deferredProjectCodeChoice) throw new Error("Choose the Project Code before marking this quotation as Won.")
  }

  let attachmentId: string | null = null
  if (proof && !deferCommit) {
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
    realisationKind: won.realisationKind,
    ...(deferCommit && deferredNatureCode ? { projectNatureCode: deferredNatureCode } : {}),
    ...(deferCommit && deferredProjectCodeChoice ? { projectCodeChoice: deferredProjectCodeChoice } : {}),
    ...(deferCommit && proof ? { pendingProof: proof } : {}),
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
      funnelId: funnel.id, targetStageId: won.wonStageId!, source: "quote_won", projectCodeChoice, skipPpvvc: false, wonQuotationId: quote.id, wonRequest: payload,
    })
    if (!advanced.moved) throw new Error("The Funnel could not be moved to Closed Won. Try again.")
    return { ...base, outcome: "moved", outboxIds: advanced.outboxIds, needsReplan: applied.needsReplan }
  }

  const willSeedOnApproval =
    input.source !== "backfill" &&
    cents(quoteNet(quote)) > 0 &&
    (won.realisationKind === "addendum" || won.checkInput.milestones.count === 0)
  await cancelOtherPendingApprovalRequests(tx, ctx, funnel.id, won.wonStageId!)
  const requested = await advanceStageInTx(tx, ctx, {
    funnelId: funnel.id,
    targetStageId: won.wonStageId!,
    projectCodeChoice,
    skipPpvvc: false,
    wonQuotationId: quote.id,
    wonRequest: payload,
    wonSeededMilestone: willSeedOnApproval,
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
export async function pendingWonRequestFor(
  tx: Tx,
  tenantId: string,
  quotationId: string
): Promise<{ id: string; requesterMemberId: string } | null> {
  const [row] = await tx
    .select({
      id: stageApprovalRequests.id,
      requesterMemberId: stageApprovalRequests.requesterMemberId,
    })
    .from(stageApprovalRequests)
    .where(and(eq(stageApprovalRequests.tenantId, tenantId), eq(stageApprovalRequests.wonQuotationId, quotationId), eq(stageApprovalRequests.status, "pending")))
    .limit(1)
  return row ?? null
}

/** Refuse an edit or status change while a Won request for the quotation waits for approval. */
export async function assertNoPendingWonRequest(tx: Tx, tenantId: string, quotationId: string): Promise<void> {
  if (await pendingWonRequestFor(tx, tenantId, quotationId)) throw new Error(PENDING_WON_LOCK_MESSAGE)
}

/** Applies the quotation side (status, relink/seed milestones against BOM, audit). Used by markQuotationWon and decideApproval. */
export async function applyQuotationWon(
  tx: Tx,
  ctx: ServerContext,
  quotationId: string,
  payload: WonRequestPayload,
  meta: { source: string; stageOutcome: MarkWonResult["outcome"]; batchId?: string }
): Promise<{ relinkedMilestones: number; needsReplan: boolean; seededMilestone: boolean }> {
  const [q] = await tx.select().from(quotations).where(and(eq(quotations.id, quotationId), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt))).limit(1).for("update")
  if (!q) throw new Error("Quotation not found")
  const [funnel] = await tx.select().from(funnels).where(and(eq(funnels.id, q.funnelId), eq(funnels.tenantId, ctx.tenantId))).limit(1)
  if (!funnel) throw new Error("Funnel not found")

  const otherRealised = await listOtherRealised(tx, ctx, q.funnelId, q.id)
  const realisationKind: RealisationKind =
    payload.realisationKind ??
    (q.status === "won" ? (q.realisationKind as RealisationKind | null) : null) ??
    (otherRealised.length > 0 ? "partial" : "full")

  if (realisationKind === "full" && otherRealised.length > 0 && q.status !== "won") {
    throw new Error(`${otherRealised[0].quoteNumber} is already Realised on this Funnel. Choose “Subsidiary / partial realisation” or “Additional scope (Addendum)”, or Undo Won on ${otherRealised[0].quoteNumber} first.`)
  }

  const funnelOnly = q.status === "won"
  if (!funnelOnly) {
    await tx
      .update(quotations)
      .set({
        status: "won",
        realisationKind,
        acceptedAt: new Date(`${payload.acceptedOn}T00:00:00+08:00`),
        updatedAt: new Date(),
      })
      .where(eq(quotations.id, q.id))
  }

  let milestones = { relinked: 0, needsReplan: false }
  let seededMilestone = false
  const seedsAllowed = meta.source !== "backfill"

  if (realisationKind === "full") {
    milestones = await relinkMilestones(tx, ctx, q.funnelId, q)
    if (seedsAllowed && meta.stageOutcome !== "already_won") {
      seededMilestone = await seedDefaultMilestone(tx, ctx, q.funnelId, q, payload.acceptedOn)
    }
  } else if (realisationKind === "partial") {
    const linked = await linkPartialMilestonesToQuotation(tx, ctx, q.funnelId, q)
    if (seedsAllowed && meta.stageOutcome !== "already_won") {
      seededMilestone = await seedPartialMilestones(tx, ctx, q.funnelId, q, payload.acceptedOn)
    }
    milestones = { relinked: linked, needsReplan: false }
  } else {
    if (seedsAllowed) {
      seededMilestone = await seedAddendumMilestone(tx, ctx, q.funnelId, q, payload.acceptedOn)
    }
  }
  await syncOpportunityAmount(tx, ctx, q.funnelId)

  if (seededMilestone && (!funnel.expectedInvoiceMonth || !funnel.expectedInvoiceYear)) {
    const [year, month] = payload.acceptedOn.split("-").map(Number)
    if (year && month) {
      await tx
        .update(funnels)
        .set({
          expectedInvoiceMonth: BILLING_MONTHS[month - 1],
          expectedInvoiceYear: year,
          updatedAt: new Date(),
        })
        .where(eq(funnels.id, q.funnelId))
    }
  }

  if (meta.stageOutcome === "already_won") {
    await promoteEndClientBillToAccount(tx, funnel.accountId, q.billToAccountId)
  }

  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: q.funnelId,
    type: "system",
    subject: funnelOnly
      ? `Quotation ${q.quoteNumber} (already Realised) closed the Funnel`
      : `Quotation ${q.quoteNumber} marked as Realised (${realisationKind}, accepted ${payload.acceptedOn})`,
  })
  await writeAudit(tx, ctx, {
    action: QUOTATION_WON,
    entityType: "quotation",
    entityId: q.id,
    before: { status: q.status, acceptedAt: q.acceptedAt },
    after: { status: "won", realisationKind, acceptedOn: payload.acceptedOn, funnelId: q.funnelId, amount: quoteNet(q) },
    metadata: {
      note: payload.note,
      source: meta.source,
      batchId: meta.batchId ?? null,
      lapsed: payload.lapsed,
      validUntil: payload.validUntil,
      attachmentId: payload.attachmentId,
      noProofReason: payload.noProofReason,
      previousStatus: payload.previousStatus,
      realisationKind,
      stageOutcome: meta.stageOutcome,
      funnelOnly,
      relinkedMilestones: milestones.relinked,
      needsReplan: milestones.needsReplan,
      seededMilestone,
    },
  })
  return { relinkedMilestones: milestones.relinked, needsReplan: milestones.needsReplan, seededMilestone }
}

/** Actionable preflight for Undo Won: lists every blocker with clickable record links. */
export async function getUndoWonPreflight(
  tx: Tx,
  ctx: ServerContext,
  quotationId: string
): Promise<UndoWonPreflight> {
  const { quote: q, funnel } = await readQuoteAndFunnel(tx, ctx, quotationId, false)
  const blockers: VoidBlocker[] = []
  if (q.status !== "won") {
    blockers.push({ code: "not_won", message: "Only a Won quotation can have Won undone." })
    return { canUndo: false, blockers, funnelWillReopen: false, remainingWonCount: 0 }
  }
  const pendingReq = await pendingWonRequestFor(tx, ctx.tenantId, q.id)
  if (pendingReq) {
    blockers.push({
      code: "pending_won_request",
      message: PENDING_WON_LOCK_MESSAGE,
      records: [{ id: pendingReq.id, type: "stage_approval_request", label: "Pending Won request", href: `/approvals?kind=stage&id=${pendingReq.id}` }],
    })
  }
  const remainingWon = await listOtherRealised(tx, ctx, q.funnelId, q.id)
  const remainingWonCount = remainingWon.length

  const lockedQuoteMilestones = await tx.execute<{ id: string; title: string; status: string }>(sql`
    select m.id, m.title, m.status::text as status
    from payment_milestones m
    where m.quotation_id = ${q.id}
      and m.tenant_id = ${ctx.tenantId}
      and m.deleted_at is null
      and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))
    order by m.sort_order asc, m.id asc
  `)
  if (lockedQuoteMilestones.length > 0) {
    const recs: VoidBlockerRecord[] = lockedQuoteMilestones.slice(0, 10).map((m) => ({
      id: m.id,
      type: "payment_milestone",
      label: `${m.title} (${m.status === "invoiced" ? "Invoiced" : "Finance doc"})`,
      href: `/payment-milestones/${m.id}`,
    }))
    blockers.push({
      code: "invoiced_milestone",
      message: `${lockedQuoteMilestones.length} payment milestone(s) on this quotation are invoiced or linked to finance documents. Undo Invoiced or cancel finance documents first.`,
      records: recs,
      moreCount: Math.max(0, lockedQuoteMilestones.length - 10),
    })
  }

  const linkedProjects = await tx
    .select({ id: projects.id, projectCode: projects.projectCode, name: projects.name })
    .from(projects)
    .where(and(
      eq(projects.tenantId, ctx.tenantId),
      isNull(projects.deletedAt),
      remainingWonCount === 0
        ? or(eq(projects.quotationId, q.id), eq(projects.funnelId, q.funnelId))
        : eq(projects.quotationId, q.id)
    ))
  if (linkedProjects.length > 0) {
    blockers.push({
      code: "linked_project",
      message: `${linkedProjects.length} active Project(s) linked to this quotation or its Funnel. Void the Project first (or use Replace quotation to keep the Project).`,
      records: linkedProjects.slice(0, 10).map((p) => ({
        id: p.id,
        type: "project",
        label: p.projectCode || p.name,
        href: `/projects/${p.id}`,
      })),
      moreCount: Math.max(0, linkedProjects.length - 10),
    })
  }

  const funnelWillReopen = remainingWonCount === 0 && funnel.status === "won"
  if (funnelWillReopen) {
    const lockedFunnelMilestones = await tx.execute<{ id: string; title: string; status: string }>(sql`
      select m.id, m.title, m.status::text as status
      from payment_milestones m
      where m.funnel_id = ${q.funnelId}
        and m.tenant_id = ${ctx.tenantId}
        and m.deleted_at is null
        and (m.quotation_id is null or m.quotation_id <> ${q.id})
        and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))
      order by m.sort_order asc, m.id asc
    `)
    if (lockedFunnelMilestones.length > 0) {
      blockers.push({
        code: "funnel_invoiced_milestone",
        message: `${lockedFunnelMilestones.length} other payment milestone(s) on this Funnel are invoiced or linked to finance documents, so Closed Won can’t be undone.`,
        records: lockedFunnelMilestones.slice(0, 10).map((m) => ({
          id: m.id,
          type: "payment_milestone",
          label: `${m.title} (${m.status === "invoiced" ? "Invoiced" : "Finance doc"})`,
          href: `/payment-milestones/${m.id}`,
        })),
        moreCount: Math.max(0, lockedFunnelMilestones.length - 10),
      })
    }
    const [stage4a] = await tx.select({ id: pipelineStages.id }).from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, funnel.pipelineId), eq(pipelineStages.code, "4a"))).limit(1)
    if (!stage4a) {
      blockers.push({ code: "missing_4a", message: "This pipeline has no 4a stage to reopen the Funnel at." })
    }
  }

  return { canUndo: blockers.length === 0, blockers, funnelWillReopen, remainingWonCount }
}

export async function undoQuotationWon(
  tx: Tx,
  ctx: ServerContext,
  input: { quotationId: string; reason: string; skipScopeCheck?: boolean }
): Promise<{ funnelId: string; status: QuotationStatus; funnelReopened: boolean; outboxIds: string[] }> {
  const reason = input.reason.trim()
  if (!reason) throw new Error("Enter a reason for undoing Won.")
  const { quote: q, funnel } = input.skipScopeCheck
    ? await (async () => {
        await tx.execute(sql`select id from funnels where tenant_id=${ctx.tenantId} and id=(select funnel_id from quotations where id=${input.quotationId} and tenant_id=${ctx.tenantId}) for update`)
        const [quote] = await tx.select().from(quotations).where(and(eq(quotations.id, input.quotationId), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt))).limit(1).for("update")
        if (!quote) throw new Error("Quotation not found")
        const [f] = await tx.select().from(funnels).where(and(eq(funnels.id, quote.funnelId), eq(funnels.tenantId, ctx.tenantId))).limit(1)
        if (!f) throw new Error("Funnel not found")
        return { quote, funnel: f }
      })()
    : await readQuoteAndFunnel(tx, ctx, input.quotationId, true)
  if (q.deletedAt) throw new Error("Quotation not found")
  if (q.status !== "won") throw new Error("Only a Won quotation can have Won undone.")
  await assertNoPendingWonRequest(tx, ctx.tenantId, q.id)
  const locked = await tx.execute(sql`select 1 from payment_milestones m where m.quotation_id = ${q.id} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled')) limit 1`)
  if (locked.length) throw new Error("A payment milestone on this quotation has been invoiced or linked to a finance document, so Won can’t be undone. Undo Invoiced or cancel the finance document first.")

  const remainingWon = await listOtherRealised(tx, ctx, q.funnelId, q.id)
  const remainingWonCount = remainingWon.length

  const linkedProject = await tx.select({ id: projects.id }).from(projects)
    .where(and(
      eq(projects.tenantId, ctx.tenantId),
      isNull(projects.deletedAt),
      remainingWonCount === 0
        ? or(eq(projects.quotationId, q.id), eq(projects.funnelId, q.funnelId))
        : eq(projects.quotationId, q.id)
    ))
    .limit(1)
  if (linkedProject.length) throw new Error("A Project is linked to this quotation or its Funnel. Void that Project first (or use Replace quotation), then undo Won.")

  const audits = await tx.select({ action: auditLog.action, before: auditLog.before, metadata: auditLog.metadata }).from(auditLog)
    .where(and(eq(auditLog.tenantId, ctx.tenantId), eq(auditLog.entityType, "quotation"), eq(auditLog.entityId, q.id), inArray(auditLog.action, [QUOTATION_WON, LEGACY_ACCEPTANCE_RECORDED])))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
  type WonMeta = { previousStatus?: QuotationStatus; funnelOnly?: boolean; stageOutcome?: string }
  const metaOf = (a: { metadata: unknown }) => (a.metadata ?? {}) as WonMeta
  const statusAudit = audits.find((a) => a.action === QUOTATION_WON && !metaOf(a).funnelOnly)
    ?? audits.find((a) => a.action === LEGACY_ACCEPTANCE_RECORDED)
  const rawPrevious = statusAudit?.action === QUOTATION_WON
    ? metaOf(statusAudit).previousStatus
    : (statusAudit?.before as { status?: string } | null)?.status
  const restored: QuotationStatus =
    rawPrevious && rawPrevious !== "won" && rawPrevious !== "sent"
      ? (rawPrevious as QuotationStatus)
      : "approved"

  // Whenever the last Won quotation is undone on a Closed Won Funnel, always
  // reopen to 4a so backfilled/legacy Won funnels never stay stuck at Won with 0 Won quotes.
  let target: string | null = null
  if (remainingWonCount === 0 && funnel.status === "won") {
    const funnelLocked = await tx.execute(sql`select 1 from payment_milestones m where m.funnel_id = ${q.funnelId} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled')) limit 1`)
    if (funnelLocked.length) {
      throw new Error("A payment milestone on this Funnel has been invoiced or linked to a finance document, so Closed Won can’t be undone.")
    }
    const [stage4a] = await tx.select({ id: pipelineStages.id }).from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, funnel.pipelineId), eq(pipelineStages.code, "4a"))).limit(1)
    if (!stage4a) throw new Error("This pipeline has no 4a stage to reopen the Funnel at.")
    target = stage4a.id
  }

  const prevKind = (q.realisationKind as RealisationKind | null) ?? "full"
  await tx
    .update(quotations)
    .set({
      status: restored,
      realisationKind: null,
      acceptedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(quotations.id, q.id))

  if (prevKind === "addendum") {
    await tx
      .update(paymentMilestones)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, q.funnelId), eq(paymentMilestones.quotationId, q.id), isNull(paymentMilestones.deletedAt)))
  } else {
    // Unlink uninvoiced milestones for both `full` and `partial` so a subsequent
    // quotation void never wipes the Funnel's billing plan.
    await tx
      .update(paymentMilestones)
      .set({ quotationId: null, quotationLineItemId: null, updatedAt: new Date() })
      .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, q.funnelId), eq(paymentMilestones.quotationId, q.id), isNull(paymentMilestones.deletedAt)))
  }
  let outboxIds: string[] = []
  if (target) {
    // Won → 4a is a direct rollback when the last Realised quotation is undone.
    const advanced = await advanceStageInTx(tx, ctx, { funnelId: q.funnelId, targetStageId: target, reason, source: "reopen", skipPpvvc: true, allowWonReopen: true })
    if (!advanced.moved) throw new Error("The Funnel could not be reopened at 4a. Try again.")
    outboxIds = advanced.outboxIds
  }
  await syncOpportunityAmount(tx, ctx, q.funnelId)
  await logActivity(tx, ctx, { entityType: "opportunity", entityId: q.funnelId, type: "system", subject: `Quotation ${q.quoteNumber} Won undone${target ? "; Funnel reopened at 4a" : ""}` })
  await writeAudit(tx, ctx, {
    action: QUOTATION_WON_UNDONE,
    entityType: "quotation",
    entityId: q.id,
    before: { status: "won", realisationKind: prevKind, acceptedAt: q.acceptedAt },
    after: { status: restored },
    metadata: { reason, funnelId: q.funnelId, previousKind: prevKind, funnelReopened: target !== null, remainingWonCount },
  })
  return { funnelId: q.funnelId, status: restored, funnelReopened: target !== null, outboxIds }
}

/**
 * Atomically replace one Won quotation with another approved non-superseded
 * quotation on the same Funnel — keeping Closed Won, close date, invoiced
 * milestones, and linked Delivery Projects intact.
 */
export async function swapWonQuotation(
  tx: Tx,
  ctx: ServerContext,
  input: { oldQuotationId: string; newQuotationId: string; reason: string }
): Promise<{ funnelId: string; oldQuoteNumber: string; newQuoteNumber: string; relinkedMilestones: number }> {
  const reason = input.reason.trim()
  if (!reason) throw new Error("Enter a reason for replacing this Won quotation.")
  if (input.oldQuotationId === input.newQuotationId) throw new Error("Choose a different quotation to replace with.")

  const { quote: oldQ, funnel } = await readQuoteAndFunnel(tx, ctx, input.oldQuotationId, true)
  if (oldQ.deletedAt || oldQ.status !== "won") throw new Error("Only a Won quotation can be replaced.")
  await assertNoPendingWonRequest(tx, ctx.tenantId, oldQ.id)

  const [newQ] = await tx
    .select()
    .from(quotations)
    .where(and(eq(quotations.id, input.newQuotationId), eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnel.id), isNull(quotations.deletedAt)))
    .limit(1)
    .for("update")
  if (!newQ) throw new Error("Replacement quotation not found on this Funnel.")
  if (newQ.status !== "approved") throw new Error("Only an approved quotation can replace a Won quotation.")
  if (newQ.bomSupersededAt) throw new Error("The replacement quotation is superseded by a newer BOM update.")
  await assertNoPendingWonRequest(tx, ctx.tenantId, newQ.id)
  if (newQ.currency && funnel.currency && newQ.currency !== funnel.currency) {
    throw new Error(`Replacement quotation currency (${newQ.currency}) must match Funnel currency (${funnel.currency}).`)
  }

  const newNetCents = cents(quoteNet(newQ))
  const invoicedRows = await tx.execute<{ id: string; amount: string }>(sql`
    select m.id, m.amount::text as amount
    from payment_milestones m
    where m.tenant_id = ${ctx.tenantId}
      and m.quotation_id = ${oldQ.id}
      and m.deleted_at is null
      and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))
  `)
  const invoicedCents = invoicedRows.reduce((sum, r) => sum + cents(r.amount), 0)
  if (invoicedCents > newNetCents) {
    throw new Error(
      `Existing invoiced milestones (${(invoicedCents / 100).toFixed(2)} ${funnel.currency}) exceed ${newQ.quoteNumber} net total (${(newNetCents / 100).toFixed(2)} ${funnel.currency}).`
    )
  }

  const prevKind = (oldQ.realisationKind as RealisationKind | null) ?? "full"
  const acceptedAt = oldQ.acceptedAt ?? new Date()
  await tx
    .update(quotations)
    .set({ status: "approved", realisationKind: null, acceptedAt: null, updatedAt: new Date() })
    .where(eq(quotations.id, oldQ.id))
  await tx
    .update(quotations)
    .set({ status: "won", realisationKind: prevKind, acceptedAt, updatedAt: new Date() })
    .where(eq(quotations.id, newQ.id))

  // Preserve invoiced milestones untouched; relink uninvoiced milestones from oldQ to newQ.
  const lockedIds = invoicedRows.map((r) => r.id)
  const relinkWhere = lockedIds.length > 0
    ? and(
        eq(paymentMilestones.tenantId, ctx.tenantId),
        eq(paymentMilestones.funnelId, funnel.id),
        eq(paymentMilestones.quotationId, oldQ.id),
        isNull(paymentMilestones.deletedAt),
        sql`${paymentMilestones.id} not in (${sql.join(lockedIds.map((id) => sql`${id}`), sql`, `)})`
      )
    : and(
        eq(paymentMilestones.tenantId, ctx.tenantId),
        eq(paymentMilestones.funnelId, funnel.id),
        eq(paymentMilestones.quotationId, oldQ.id),
        isNull(paymentMilestones.deletedAt)
      )
  const relinked = await tx
    .update(paymentMilestones)
    .set({ quotationId: newQ.id, quotationLineItemId: null, updatedAt: new Date() })
    .where(relinkWhere)
    .returning({ id: paymentMilestones.id })

  // Repoint any active delivery projects from oldQ to newQ without losing project history.
  await tx
    .update(projects)
    .set({ quotationId: newQ.id, updatedAt: new Date() })
    .where(and(eq(projects.tenantId, ctx.tenantId), eq(projects.quotationId, oldQ.id), isNull(projects.deletedAt)))

  await syncOpportunityAmount(tx, ctx, funnel.id)
  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: funnel.id,
    type: "system",
    subject: `Won quotation swapped from ${oldQ.quoteNumber} to ${newQ.quoteNumber}`,
  })
  await writeAudit(tx, ctx, {
    action: "quotation.won_swapped",
    entityType: "quotation",
    entityId: newQ.id,
    before: { replacedQuotationId: oldQ.id, replacedQuoteNumber: oldQ.quoteNumber, status: "approved" },
    after: { status: "won", realisationKind: prevKind, relinkedMilestones: relinked.length },
    metadata: { reason, funnelId: funnel.id, preservedInvoicedCount: invoicedRows.length },
  })
  return {
    funnelId: funnel.id,
    oldQuoteNumber: oldQ.quoteNumber,
    newQuoteNumber: newQ.quoteNumber,
    relinkedMilestones: relinked.length,
  }
}
