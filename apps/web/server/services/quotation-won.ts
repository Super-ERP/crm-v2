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
import { businessToday } from "@/lib/dates"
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
  type RealisationKind,
  type WonCheck,
  type WonCheckInput,
  type WonRequestPayload,
} from "@/lib/quotation-won"
import { writeAudit } from "@/server/audit"
import { logActivity } from "./activity"
import { lookupMemberName } from "./notifications"
import { assertFunnelCodeAccess, assignFunnelProjectCode } from "./project-code-assignment"
import { reassignPrimaryAfterRemoval } from "./quotation-primary"
import {
  appendQuotationToDealScope,
  recomputeFunnelAmountFromDealScope,
  removeQuotationFromDealScope,
  syncFunnelProductsFromQuote,
} from "./quote-sync"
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
  quotation: { id: string; quoteNumber: string; status: QuotationStatus; quoteDate: string | null; validUntil: string | null; net: string; currency: string; isPrimary: boolean }
  funnel: { id: string; opportunityId: string; name: string; stageName: string; status: string; projectCode: string | null; projectNatureCode: string | null; accountId: string; dealScopeMode: "synced" | "independent" }
  checks: WonCheck[]
  outcome: "move" | "approval" | "already_won"
  ask: { nature: boolean; projectCode: boolean }
  missingStageFieldKeys: string[]
  otherWon: { id: string; quoteNumber: string } | null
  otherRealised: Array<{ id: string; quoteNumber: string; realisationKind: RealisationKind | null }>
  realisationKind: RealisationKind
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

/** Make `quoteId` the Funnel's single primary quotation and re-value the Funnel. */
async function makePrimary(tx: Tx, ctx: ServerContext, funnelId: string, quoteId: string) {
  const [[quoteCur], [funnelCur]] = await Promise.all([
    tx.select({ currency: quotations.currency }).from(quotations).where(eq(quotations.id, quoteId)).limit(1),
    tx.select({ currency: funnels.currency }).from(funnels).where(eq(funnels.id, funnelId)).limit(1),
  ])
  if (quoteCur?.currency && funnelCur?.currency && quoteCur.currency !== funnelCur.currency) {
    throw new Error(`Quotation currency (${quoteCur.currency}) must match the Funnel currency (${funnelCur.currency}).`)
  }
  await tx.update(quotations).set({ isPrimary: false }).where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), ne(quotations.id, quoteId)))
  await tx.update(quotations).set({ isPrimary: true }).where(eq(quotations.id, quoteId))
  await tx.update(funnels).set({ primaryQuotationId: quoteId, updatedAt: new Date() }).where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId)))
  await syncFunnelProductsFromQuote(tx, ctx.tenantId, funnelId, quoteId)
  await syncOpportunityAmount(tx, ctx, funnelId)
}

/** Open milestones (no invoice, no finance history) on the Funnel and how they relate to `quote` or Deal Scope. */
async function milestonePlan(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; subtotal: string | null; discountTotal: string | null },
  realisationKind: RealisationKind = "full",
  dealScopeMode: string = "synced"
) {
  const rows = await tx.select().from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt)))
  const history = rows.length
    ? await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id = ${funnelId} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))`)
    : []
  const historical = new Set(history.map(row => row.id))
  const toMove = rows.filter(row => !historical.has(row.id) && row.quotationId !== quote.id)
  const rowsSum = rows.reduce((sum, row) => sum + cents(row.amount), 0)

  let targetCents = cents(quoteNet(quote))
  if (realisationKind === "addendum") {
    let baselineCents = 0
    const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
      sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}`
    )
    if (scopeAgg && scopeAgg.n > 0) {
      baselineCents = cents(scopeAgg.total)
    } else {
      const [funnelRow] = await tx.select({ primaryQuotationId: funnels.primaryQuotationId }).from(funnels).where(eq(funnels.id, funnelId)).limit(1)
      if (funnelRow?.primaryQuotationId && funnelRow.primaryQuotationId !== quote.id) {
        const [pq] = await tx.select({ subtotal: quotations.subtotal, discountTotal: quotations.discountTotal }).from(quotations).where(eq(quotations.id, funnelRow.primaryQuotationId)).limit(1)
        if (pq) baselineCents = cents(quoteNet(pq))
      }
    }
    return { count: rows.length, toMove, relinkSafe: rowsSum === baselineCents, targetCents: baselineCents + targetCents }
  }
  if (dealScopeMode === "independent" || realisationKind === "partial") {
    const [scopeAgg] = await tx.execute<{ n: number; total: string }>(
      sql`select count(*)::int as n, coalesce(sum(total_price), 0)::text as total from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${funnelId}`
    )
    if (scopeAgg && scopeAgg.n > 0) {
      targetCents = cents(scopeAgg.total)
    } else {
      const [funnelRow] = await tx.select({ primaryQuotationId: funnels.primaryQuotationId }).from(funnels).where(eq(funnels.id, funnelId)).limit(1)
      if (funnelRow?.primaryQuotationId && funnelRow.primaryQuotationId !== quote.id) {
        const [pq] = await tx.select({ subtotal: quotations.subtotal, discountTotal: quotations.discountTotal }).from(quotations).where(eq(quotations.id, funnelRow.primaryQuotationId)).limit(1)
        if (pq) targetCents = cents(quoteNet(pq))
      }
    }
  }
  const totalMatches = rowsSum === targetCents
  const relinkSafe = totalMatches
  return { count: rows.length, toMove, relinkSafe, targetCents }
}

/**
 * Move open (uninvoiced, no finance history) milestones onto the Won
 * quotation when that is safe (clearing stale line-item FKs from the prior quote)
 * and the whole schedule still equals the quotation net. Otherwise leave
 * them and report that the schedule needs re-planning.
 */
async function relinkMilestones(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  quote: { id: string; subtotal: string | null; discountTotal: string | null },
  realisationKind: RealisationKind = "full",
  dealScopeMode: string = "synced"
) {
  const plan = await milestonePlan(tx, ctx, funnelId, quote, realisationKind, dealScopeMode)
  if (!plan.toMove.length) return { relinked: 0, needsReplan: false }
  if (!plan.relinkSafe) return { relinked: 0, needsReplan: true }
  await tx.update(paymentMilestones).set({ quotationId: quote.id, quotationLineItemId: null, updatedAt: new Date() }).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), inArray(paymentMilestones.id, plan.toMove.map(row => row.id))))
  return { relinked: plan.toMove.length, needsReplan: false }
}

/**
 * Seed the default single 100% milestone (invoice month = the month accepted)
 * when the Funnel has no milestones at all. Inserted directly rather than via
 * saveBillingSchedule because a Won request may name a quotation that is not
 * (or cannot yet be) the primary one.
 */
export async function seedDefaultMilestone(tx: Tx, ctx: ServerContext, funnelId: string, quote: { id: string; subtotal: string | null; discountTotal: string | null }, acceptedOn: string, dealScopeMode: string = "synced"): Promise<boolean> {
  const [existing] = await tx.select({ id: paymentMilestones.id }).from(paymentMilestones).where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt))).limit(1)
  if (existing) return false
  // One milestone for the whole deal; a single-product deal links it to that product.
  const products = await loadFunnelProductTotals(tx, ctx.tenantId, funnelId)
  // An unlocked Deal Scope is what the plan must add up to, not the quotation.
  const net = dealScopeMode === "independent" && products.length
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
      title: "Remaining Deal Scope (planned)",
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
  const net = quoteNet(quote)
  if (cents(net) <= 0) return false
  const [alreadyLinked] = await tx
    .select({ id: paymentMilestones.id })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnelId), eq(paymentMilestones.quotationId, quote.id), isNull(paymentMilestones.deletedAt)))
    .limit(1)
  if (alreadyLinked) return false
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
    title: `${quote.quoteNumber} (Addendum)`,
    amount: net,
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
  /** Won request only: the quotation becomes Primary (and takes the milestones) at request time. */
  becomesPrimary: boolean
  missingStageFieldKeys: string[]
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
  const dealScopeMode = (funnel.dealScopeMode ?? "synced") as "synced" | "independent"

  const isPrimary = funnel.primaryQuotationId === quote.id
  const storedKind = quote.status === "won" ? (quote.realisationKind as RealisationKind | null) : null
  const realisationKind: RealisationKind =
    input.realisationKind ??
    storedKind ??
    (otherRealised.length > 0 || (dealScopeMode === "independent" && !isPrimary)
      ? "partial"
      : "full")

  const needsApproval = closing ? await wouldNeedStageApproval(tx, ctx, funnel, wonStage!.id) : false
  const outcome: WonPreflight["outcome"] = alreadyWon ? "already_won" : needsApproval ? "approval" : "move"

  const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
  const natureConfigured = !!funnel.projectNatureCode?.trim() && !!settings?.natures?.some(type => type.code === funnel.projectNatureCode)
  const [account] = await tx.select({ code: accounts.code }).from(accounts).where(and(eq(accounts.id, funnel.accountId), isNull(accounts.deletedAt))).limit(1)
  const plan = await milestonePlan(tx, ctx, funnel.id, quote, realisationKind, dealScopeMode)
  const netCents = cents(quoteNet(quote))
  const zeroValue = netCents === 0 && plan.targetCents === 0
  const rawMissingEntries = closing
    ? await missingStageEntryFieldEntries(tx, ctx, funnel, wonStage!.id, {
        willSeedMilestone: (plan.count === 0 && netCents > 0) || zeroValue,
      })
    : []
  // When MarkWonDialog prompts inline for Project Nature (!natureConfigured), do
  // not double-block submission on the "nature" stage-gate key.
  const filteredStageEntries =
    closing && !natureConfigured
      ? rawMissingEntries.filter((entry) => entry.key !== "nature")
      : rawMissingEntries
  const missingStageFields = filteredStageEntries.map((entry) => entry.label)
  const missingStageFieldKeys = filteredStageEntries.map((entry) => entry.key)

  // Only `full` realisations take over Primary; `partial` / `addendum` leave the baseline Primary quotation untouched.
  const becomesPrimary =
    realisationKind === "full" &&
    outcome === "approval" &&
    !isPrimary &&
    isPrimaryEligibleStatus(quote.status)
  const takesOver =
    realisationKind !== "full" ||
    outcome !== "approval" ||
    isPrimary ||
    becomesPrimary
  const totalMatches = takesOver ? plan.relinkSafe : plan.relinkSafe && plan.toMove.length === 0
  const quoteNumberOf = async (id: string | null) => {
    if (!id) return null
    const [row] = await tx.select({ quoteNumber: quotations.quoteNumber }).from(quotations).where(eq(quotations.id, id)).limit(1)
    return row?.quoteNumber ?? null
  }
  const plannedAgainst = !takesOver && plan.toMove.length > 0 ? await quoteNumberOf(plan.toMove[0].quotationId) : null
  let productsFollowQuoteNumber: string | null = null
  if (!takesOver && dealScopeMode !== "independent") {
    const [products] = await tx.select({ n: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${opportunityProducts.totalPrice}), 0)::text` })
      .from(opportunityProducts).where(and(eq(opportunityProducts.tenantId, ctx.tenantId), eq(opportunityProducts.funnelId, funnel.id)))
    if (products && products.n > 0 && cents(products.total) !== netCents) {
      productsFollowQuoteNumber = (await quoteNumberOf(funnel.primaryQuotationId)) ?? "the Primary quotation"
    }
  }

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
      : { count: plan.count, relinkable: realisationKind === "full" && takesOver ? plan.toMove.length : 0, totalMatches, plannedAgainst },
    pendingRequestStageName: closing ? pending?.name ?? null : null,
    pendingWonQuoteNumber: pendingWon?.quoteNumber ?? null,
    becomesPrimaryQuoteNumber: becomesPrimary ? quote.quoteNumber : null,
    productsFollowQuoteNumber,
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
    becomesPrimary,
    missingStageFieldKeys,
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
      isPrimary: quote.isPrimary,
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
      dealScopeMode: (funnel.dealScopeMode ?? "synced") as "synced" | "independent",
    },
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

  // Inline Project Nature and Project Code from the dialog, before the checks.
  const [natureSettings] = input.projectNatureCode?.trim() && funnel.status === "open"
    ? await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    : []
  const isConfiguredNature = (code: string | null) => !!code && !!natureSettings?.natures?.some(type => type.code === code)
  // The dialog also asks when the Funnel holds a code that is no longer configured, so replace that one too.
  if (input.projectNatureCode?.trim() && funnel.status === "open" && !isConfiguredNature(funnel.projectNatureCode)) {
    const code = input.projectNatureCode.trim()
    if (!isConfiguredNature(code)) throw new Error("Select a configured Project Nature.")
    const previousNature = funnel.projectNatureCode
    const kept = (funnel.projectNatures ?? []).filter(isConfiguredNature)
    const natures = kept.includes(code) ? kept : [code, ...kept]
    await tx.update(funnels).set({ projectNatureCode: code, projectNatures: natures, updatedAt: new Date() }).where(eq(funnels.id, funnel.id))
    await writeAudit(tx, ctx, { action: "funnel.project_nature_changed", entityType: "opportunity", entityId: funnel.id, before: { projectNatureCode: previousNature }, after: { projectNatureCode: code }, metadata: { source: "quotation_won", quotationId: quote.id } })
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
  const won = await loadWonContext(tx, ctx, quote, funnel, { acceptedOn, hasProof: !!proof, noProofReason, realisationKind: input.realisationKind })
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
    realisationKind: won.realisationKind,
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

  // Won request below 4a: for a `full` realisation, take over Primary (and existing milestones)
  // at request time (R8), while deferring any new default milestone creation until manager approval
  // (Decision 2 Option A+: rejected requests leave zero orphan milestones).
  if (won.realisationKind === "full") {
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
      await relinkMilestones(tx, ctx, funnel.id, quote, won.realisationKind, funnel.dealScopeMode ?? "synced")
    }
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

/** Refuse a Primary change while any Won request on the Funnel waits: the approver would decide on different milestones. */
export async function assertNoPendingWonRequestOnFunnel(tx: Tx, tenantId: string, funnelId: string): Promise<void> {
  const [row] = await tx.select({ quoteNumber: quotations.quoteNumber }).from(stageApprovalRequests)
    .innerJoin(quotations, eq(quotations.id, stageApprovalRequests.wonQuotationId))
    .where(and(eq(stageApprovalRequests.tenantId, tenantId), eq(stageApprovalRequests.funnelId, funnelId), eq(stageApprovalRequests.status, "pending")))
    .limit(1)
  if (row) throw new Error(`${row.quoteNumber} is waiting for approval to be marked as Won. Cancel that request or wait for the decision before changing the Primary quotation.`)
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
  const [funnel] = await tx.select().from(funnels).where(and(eq(funnels.id, q.funnelId), eq(funnels.tenantId, ctx.tenantId))).limit(1)
  if (!funnel) throw new Error("Funnel not found")

  const otherRealised = await listOtherRealised(tx, ctx, q.funnelId, q.id)
  const realisationKind: RealisationKind =
    payload.realisationKind ??
    (q.status === "won" ? (q.realisationKind as RealisationKind | null) : null) ??
    (otherRealised.length > 0 || (funnel.dealScopeMode === "independent" && funnel.primaryQuotationId !== q.id)
      ? "partial"
      : "full")

  if (realisationKind === "full" && otherRealised.length > 0 && q.status !== "won") {
    throw new Error(`${otherRealised[0].quoteNumber} is already Realised on this Funnel. Choose “Subsidiary / partial realisation” or “Additional scope (Addendum)”, or Undo Won on ${otherRealised[0].quoteNumber} first.`)
  }

  // Already Won (ruling R9): the status and date stay; only the rest is re-applied.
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
    await makePrimary(tx, ctx, q.funnelId, q.id)
    milestones = await relinkMilestones(tx, ctx, q.funnelId, q, "full", funnel.dealScopeMode ?? "synced")
    if (seedsAllowed && meta.stageOutcome !== "already_won") {
      seededMilestone = await seedDefaultMilestone(tx, ctx, q.funnelId, q, payload.acceptedOn, funnel.dealScopeMode ?? "synced")
    }
  } else if (realisationKind === "partial") {
    // Preserve baseline Primary quotation & existing Deal Scope rows; ensure Deal Scope exists first if empty.
    const [scopeCount] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${q.funnelId}`
    )
    if (!scopeCount?.n) {
      await syncFunnelProductsFromQuote(tx, ctx.tenantId, q.funnelId, funnel.primaryQuotationId ?? q.id, { force: true })
    }
    if (funnel.dealScopeMode !== "independent") {
      await tx.update(funnels).set({ dealScopeMode: "independent", updatedAt: new Date() }).where(eq(funnels.id, q.funnelId))
    }
    const linked = await linkPartialMilestonesToQuotation(tx, ctx, q.funnelId, q)
    if (seedsAllowed && meta.stageOutcome !== "already_won") {
      seededMilestone = await seedPartialMilestones(tx, ctx, q.funnelId, q, payload.acceptedOn)
    }
    await recomputeFunnelAmountFromDealScope(tx, ctx.tenantId, q.funnelId, ctx)
    milestones = { relinked: linked, needsReplan: false }
  } else {
    // addendum: preserve baseline Deal Scope if not materialized yet, then append this addendum's lines + milestone.
    const [scopeCount] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from opportunity_products where tenant_id = ${ctx.tenantId} and funnel_id = ${q.funnelId}`
    )
    if (!scopeCount?.n && funnel.primaryQuotationId && funnel.primaryQuotationId !== q.id) {
      await syncFunnelProductsFromQuote(tx, ctx.tenantId, q.funnelId, funnel.primaryQuotationId, { force: true })
    }
    await appendQuotationToDealScope(tx, ctx.tenantId, q.funnelId, q.id, ctx)
    if (seedsAllowed) {
      seededMilestone = await seedAddendumMilestone(tx, ctx, q.funnelId, q, payload.acceptedOn)
    }
  }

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
    before: { status: q.status, isPrimary: q.isPrimary, acceptedAt: q.acceptedAt },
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

/** Backfill helper: a Won quotation exists but is not primary. */
export async function switchToWonPrimary(tx: Tx, ctx: ServerContext, funnelId: string, batchId: string, note: string) {
  await tx.execute(sql`select id from funnels where tenant_id=${ctx.tenantId} and id=${funnelId} for update`)
  const [won] = await tx.select().from(quotations).where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnelId), eq(quotations.status, "won"), isNull(quotations.deletedAt))).limit(1).for("update")
  if (!won) throw new Error("No Won quotation on this Funnel")
  const [funnel] = await tx.select({ primaryQuotationId: funnels.primaryQuotationId, currency: funnels.currency, dealScopeMode: funnels.dealScopeMode }).from(funnels).where(eq(funnels.id, funnelId)).limit(1)
  if (won.currency && funnel?.currency && won.currency !== funnel.currency) {
    throw new Error(`Quotation currency (${won.currency}) must match the Funnel currency (${funnel.currency}).`)
  }
  await makePrimary(tx, ctx, funnelId, won.id)
  const milestones = await relinkMilestones(tx, ctx, funnelId, won, (won.realisationKind as RealisationKind | null) ?? "full", funnel?.dealScopeMode ?? "synced")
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
  await assertNoPendingWonRequest(tx, ctx.tenantId, q.id)
  const locked = await tx.execute(sql`select 1 from payment_milestones m where m.quotation_id = ${q.id} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled')) limit 1`)
  if (locked.length) throw new Error("A payment milestone on this quotation has been invoiced, so Won can’t be undone. Ask an Admin to revert the invoiced mark first.")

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
  if (linkedProject.length) throw new Error("A Project is linked to this quotation or its Funnel. Request Void on that Project first, then undo Won.")

  const audits = await tx.select({ action: auditLog.action, before: auditLog.before, metadata: auditLog.metadata }).from(auditLog)
    .where(and(eq(auditLog.tenantId, ctx.tenantId), eq(auditLog.entityType, "quotation"), eq(auditLog.entityId, q.id), inArray(auditLog.action, [QUOTATION_WON, LEGACY_ACCEPTANCE_RECORDED])))
    .orderBy(desc(auditLog.createdAt))
  type WonMeta = { previousStatus?: QuotationStatus; funnelOnly?: boolean; stageOutcome?: string }
  const metaOf = (a: { metadata: unknown }) => (a.metadata ?? {}) as WonMeta
  const statusAudit = audits.find((a) => a.action === QUOTATION_WON && !metaOf(a).funnelOnly)
    ?? audits.find((a) => a.action === LEGACY_ACCEPTANCE_RECORDED)
  const previous = statusAudit?.action === QUOTATION_WON
    ? metaOf(statusAudit).previousStatus
    : (statusAudit?.before as { status?: QuotationStatus } | null)?.status
  const restored: QuotationStatus = previous && previous !== "won" ? previous : "sent"
  const latestWon = audits.find((a) => a.action === QUOTATION_WON)
  const shouldReopenByAudit = latestWon !== undefined && metaOf(latestWon).stageOutcome === "moved"

  const [funnel] = await tx.select({ status: funnels.status, pipelineId: funnels.pipelineId, dealScopeMode: funnels.dealScopeMode }).from(funnels)
    .where(and(eq(funnels.id, q.funnelId), eq(funnels.tenantId, ctx.tenantId))).limit(1)
  let shouldReopenByFunnelAudit = shouldReopenByAudit
  if (remainingWonCount === 0 && !shouldReopenByFunnelAudit && funnel?.status === "won") {
    const funnelQuotes = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, q.funnelId)))
    const funnelQuoteIds = funnelQuotes.map((row) => row.id)
    if (funnelQuoteIds.length > 0) {
      const funnelAudits = await tx
        .select({ action: auditLog.action, metadata: auditLog.metadata })
        .from(auditLog)
        .where(and(
          eq(auditLog.tenantId, ctx.tenantId),
          eq(auditLog.entityType, "quotation"),
          inArray(auditLog.entityId, funnelQuoteIds),
          inArray(auditLog.action, [QUOTATION_WON, QUOTATION_WON_UNDONE])
        ))
        .orderBy(desc(auditLog.createdAt))
      for (const a of funnelAudits) {
        const meta = (a.metadata ?? {}) as { stageOutcome?: string; funnelReopened?: boolean }
        if (a.action === QUOTATION_WON_UNDONE && meta.funnelReopened) {
          break
        }
        if (a.action === QUOTATION_WON && meta.stageOutcome === "moved") {
          shouldReopenByFunnelAudit = true
          break
        }
      }
    }
  }
  let target: string | null = null
  if (remainingWonCount === 0 && shouldReopenByFunnelAudit && funnel?.status === "won") {
    const funnelLocked = await tx.execute(sql`select 1 from payment_milestones m where m.funnel_id = ${q.funnelId} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled')) limit 1`)
    if (funnelLocked.length) {
      throw new Error("A payment milestone on this Funnel has been invoiced, so Closed Won can’t be undone.")
    }
    const [stage4a] = await tx.select({ id: pipelineStages.id }).from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, funnel.pipelineId), eq(pipelineStages.code, "4a"))).limit(1)
    if (!stage4a) throw new Error("This pipeline has no 4a stage to reopen the Funnel at.")
    target = stage4a.id
  }

  const prevKind = (q.realisationKind as RealisationKind | null) ?? "full"
  const clearedPrimary = q.isPrimary && !isPrimaryEligibleStatus(restored)
  await tx
    .update(quotations)
    .set({
      status: restored,
      realisationKind: null,
      acceptedAt: null,
      ...(clearedPrimary ? { isPrimary: false } : {}),
      updatedAt: new Date(),
    })
    .where(eq(quotations.id, q.id))

  if (prevKind === "addendum") {
    await tx
      .update(paymentMilestones)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, q.funnelId), eq(paymentMilestones.quotationId, q.id), isNull(paymentMilestones.deletedAt)))
    await removeQuotationFromDealScope(tx, ctx.tenantId, q.funnelId, q.id, ctx)
  } else if (prevKind === "partial") {
    await tx
      .update(paymentMilestones)
      .set({ quotationId: null, quotationLineItemId: null, updatedAt: new Date() })
      .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, q.funnelId), eq(paymentMilestones.quotationId, q.id), isNull(paymentMilestones.deletedAt)))
  }

  if (clearedPrimary) {
    await reassignPrimaryAfterRemoval(tx, ctx, q.funnelId, q.id)
  }
  let outboxIds: string[] = []
  if (target) {
    // Won → 4a is a direct rollback when the last Realised quotation is undone.
    const advanced = await advanceStageInTx(tx, ctx, { funnelId: q.funnelId, targetStageId: target, reason, source: "manual", skipPpvvc: true, allowWonReopen: true })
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
