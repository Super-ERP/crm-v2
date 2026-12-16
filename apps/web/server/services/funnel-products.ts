import "server-only"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  accounts,
  funnels,
  opportunityProducts,
  paymentMilestones,
  products,
  quotations,
} from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { canManageAllRecords, ownsOrManages } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { PERMISSIONS } from "@/lib/permissions"
import { getAccountFamily, isAccountInFamily } from "./account-family"
import { isPrimaryEligibleStatus } from "@/lib/quotation-primary"
import { recomputeFunnelAmountFromDealScope, syncFunnelProductsFromQuote } from "./quote-sync"
import { quoteNet } from "./value"
import { writeAudit } from "@/server/audit"
import { logActivity } from "./activity"

export type FunnelProductRow = {
  id: string
  funnelId: string
  accountId: string | null
  accountName: string | null
  quotationId: string | null
  quotationLineItemId: string | null
  quoteNumber: string | null
  productId: string | null
  productName: string | null
  productCode: string | null
  projectNatureCode: string | null
  description: string
  uom: string | null
  quantity: string
  unitPrice: string
  discount: string
  totalPrice: string
  sortOrder: number
}

export type FunnelProductInput = {
  id?: string
  accountId?: string | null
  productId?: string | null
  projectNatureCode?: string | null
  description: string
  uom?: string | null
  quantity: string
  unitPrice: string
  discount?: string | null
  totalPrice?: string | null
}

function toCents(raw: string | number | null | undefined): bigint {
  const n = Number(raw ?? 0)
  if (!Number.isFinite(n)) throw new Error("Enter a valid numeric amount.")
  return BigInt(Math.round(n * 100))
}

function formatCents(cents: bigint): string {
  const zero = BigInt(0)
  const hundred = BigInt(100)
  const neg = cents < zero
  const abs = neg ? -cents : cents
  const whole = abs / hundred
  const frac = String(abs % hundred).padStart(2, "0")
  return `${neg ? "-" : ""}${whole}.${frac}`
}

function computeLineNetCents(input: FunnelProductInput): bigint {
  const zero = BigInt(0)
  const qty = Number(input.quantity)
  const price = Number(input.unitPrice)
  const discount = Number(input.discount ?? 0)
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error("Every product line needs a quantity greater than 0.")
  }
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("Unit price cannot be negative.")
  }
  if (!Number.isFinite(discount) || discount < 0) {
    throw new Error("Discount cannot be negative.")
  }
  const computedCents = BigInt(Math.max(0, Math.round((qty * price - discount) * 100)))
  if (input.totalPrice !== undefined && input.totalPrice !== null && String(input.totalPrice).trim() !== "") {
    if (!/^\d+(\.\d{1,2})?$/.test(String(input.totalPrice).trim())) {
      throw new Error("Product line net total must be a valid amount in whole cents.")
    }
    const explicitCents = toCents(input.totalPrice)
    if (explicitCents < zero) throw new Error("Product line net total cannot be negative.")
    return explicitCents
  }
  return computedCents
}

export async function listFunnelProducts(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string
): Promise<FunnelProductRow[]> {
  const rows = await tx
    .select({
      id: opportunityProducts.id,
      funnelId: opportunityProducts.funnelId,
      accountId: opportunityProducts.accountId,
      accountName: accounts.name,
      quotationId: opportunityProducts.quotationId,
      quotationLineItemId: opportunityProducts.quotationLineItemId,
      quoteNumber: quotations.quoteNumber,
      productId: opportunityProducts.productId,
      productName: products.name,
      productCode: products.productCode,
      productCategory: opportunityProducts.productCategory,
      projectNatureCode: opportunityProducts.projectNatureCode,
      description: opportunityProducts.description,
      uom: opportunityProducts.uom,
      quantity: opportunityProducts.quantity,
      unitPrice: opportunityProducts.unitPrice,
      discount: opportunityProducts.discount,
      totalPrice: opportunityProducts.totalPrice,
      sortOrder: opportunityProducts.sortOrder,
    })
    .from(opportunityProducts)
    .leftJoin(products, eq(opportunityProducts.productId, products.id))
    .leftJoin(accounts, eq(opportunityProducts.accountId, accounts.id))
    .leftJoin(quotations, eq(opportunityProducts.quotationId, quotations.id))
    .where(
      and(
        eq(opportunityProducts.tenantId, ctx.tenantId),
        eq(opportunityProducts.funnelId, funnelId)
      )
    )
    .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.createdAt))

  return rows.map((r) => ({
    id: r.id,
    funnelId: r.funnelId,
    accountId: r.accountId ?? null,
    accountName: r.accountName ?? null,
    quotationId: r.quotationId ?? null,
    quotationLineItemId: r.quotationLineItemId ?? null,
    quoteNumber: r.quoteNumber ?? null,
    productId: r.productId ?? null,
    productName: r.productName ?? null,
    productCode: r.productCode ?? r.productCategory ?? null,
    projectNatureCode: r.projectNatureCode ?? null,
    description: r.description?.trim() || r.productName || "Untitled item",
    uom: r.uom ?? null,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    discount: r.discount,
    totalPrice:
      r.totalPrice ??
      formatCents(
        BigInt(
          Math.max(
            0,
            Math.round(
              (Number(r.quantity) * Number(r.unitPrice) - Number(r.discount)) * 100
            )
          )
        )
      ),
    sortOrder: r.sortOrder,
  }))
}

export async function saveFunnelProducts(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  rows: FunnelProductInput[],
  opts?: { autoUnlock?: boolean }
): Promise<FunnelProductRow[]> {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      tenantId: funnels.tenantId,
      accountId: funnels.accountId,
      ownerMemberId: funnels.ownerMemberId,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: sql<string>`coalesce(to_jsonb(${funnels}) ->> 'deal_scope_mode', 'synced')`,
      status: funnels.status,
    })
    .from(funnels)
    .where(
      and(
        eq(funnels.id, funnelId),
        eq(funnels.tenantId, ctx.tenantId),
        isNull(funnels.deletedAt)
      )
    )
    .limit(1)
    .for("update")

  if (!funnel) throw new Error("Funnel not found")

  const manageable = await manageableMemberIds(tx, ctx)
  if (
    !ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY) &&
    !canManageAllRecords(ctx) &&
    !ownsOrManages(manageable, funnel.ownerMemberId)
  ) {
    throw new Error("FORBIDDEN: not permitted on this Funnel")
  }
  if (funnel.status === "lost") {
    throw new Error("Closed Lost Funnels cannot modify Deal Scope.")
  }
  if (funnel.status === "won" && funnel.dealScopeMode !== "independent" && !opts?.autoUnlock) {
    throw new Error("Unlock Deal Scope first before editing line items on a Closed Won Funnel.")
  }

  const normalized = rows.map((row, index) => {
    const description = row.description?.trim()
    if (!description) {
      throw new Error(`Product row ${index + 1} needs a description.`)
    }
    const totalCents = computeLineNetCents(row)
    const qtyNum = Number(row.quantity)
    const priceNum = Number(row.unitPrice)
    const discountNum = Number(row.discount ?? 0)
    return {
      id: row.id?.trim() || undefined,
      accountId: row.accountId?.trim() || null,
      productId: row.productId?.trim() || null,
      projectNatureCode: row.projectNatureCode?.trim() || null,
      description,
      uom: row.uom?.trim() || null,
      quantity: qtyNum.toFixed(3),
      unitPrice: priceNum.toFixed(2),
      discount: discountNum.toFixed(2),
      totalPrice: formatCents(totalCents),
      totalCents,
      sortOrder: index,
    }
  })

  // Validate distinct IDs if retained rows provided
  const submittedIds = normalized.flatMap((r) => (r.id ? [r.id] : []))
  if (new Set(submittedIds).size !== submittedIds.length) {
    throw new Error("Duplicate product row IDs submitted.")
  }

  // Validate subaccounts belong to the funnel's account family
  const accountIds = [
    ...new Set(normalized.flatMap((r) => (r.accountId ? [r.accountId] : []))),
  ]
  if (accountIds.length > 0) {
    const family = await getAccountFamily(tx, ctx.tenantId, funnel.accountId)
    for (const accId of accountIds) {
      if (!isAccountInFamily(family, accId)) {
        throw new Error("Selected product subaccount does not belong to this customer's account family.")
      }
    }
  }

  // Validate catalog products and resolve productCategory
  const productIds = [
    ...new Set(normalized.flatMap((r) => (r.productId ? [r.productId] : []))),
  ]
  const catalogById = new Map<string, string | null>()
  if (productIds.length > 0) {
    const prods = await tx
      .select({ id: products.id, productCode: products.productCode })
      .from(products)
      .where(
        and(
          eq(products.tenantId, ctx.tenantId),
          inArray(products.id, productIds),
          isNull(products.deletedAt)
        )
      )
    if (prods.length !== productIds.length) {
      throw new Error("Selected catalog product was not found.")
    }
    for (const p of prods) catalogById.set(p.id, p.productCode)
  }

  const sumCents = normalized.reduce((acc, r) => acc + r.totalCents, BigInt(0))
  const [lockedAgg] = await tx.execute<{ total: string }>(sql`
    select coalesce(sum(m.amount), 0)::text as total
    from payment_milestones m
    where m.funnel_id = ${funnel.id}
      and m.tenant_id = ${ctx.tenantId}
      and m.deleted_at is null
      and (
        m.status = 'invoiced'
        or exists(
          select 1 from finance_docs d
          where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'
        )
      )
  `)
  const invoicedCents = toCents(lockedAgg?.total ?? "0")
  if (sumCents < invoicedCents) {
    throw new Error(
      `Deal Scope total (${formatCents(sumCents)}) cannot be less than already invoiced milestones (${formatCents(invoicedCents)}).`
    )
  }

  // JIE-24: In synced single-quotation mode, enforce exact net equality against the Primary quotation
  // unless the caller opted into an atomic unlock to Custom/Independent Deal Scope.
  let effectiveMode = funnel.dealScopeMode
  if (effectiveMode !== "independent") {
    let primaryMismatch = false
    let targetCents = BigInt(0)
    if (funnel.primaryQuotationId) {
      const [primaryQuote] = await tx
        .select({
          id: quotations.id,
          subtotal: quotations.subtotal,
          discountTotal: quotations.discountTotal,
        })
        .from(quotations)
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            eq(quotations.id, funnel.primaryQuotationId),
            isNull(quotations.deletedAt)
          )
        )
        .limit(1)
        .for("update")
      if (primaryQuote) {
        targetCents = toCents(quoteNet(primaryQuote))
        primaryMismatch = sumCents !== targetCents
      }
    }
    if (opts?.autoUnlock && (funnel.status === "won" || primaryMismatch)) {
      await tx
        .update(funnels)
        .set({ dealScopeMode: "independent", updatedAt: new Date() })
        .where(eq(funnels.id, funnel.id))
      await writeAudit(tx, ctx, {
        action: "funnel.deal_scope_mode_changed",
        entityType: "opportunity",
        entityId: funnel.id,
        before: { dealScopeMode: funnel.dealScopeMode },
        after: { dealScopeMode: "independent", autoUnlocked: true },
      })
      effectiveMode = "independent"
    } else if (primaryMismatch) {
      throw new Error(
        `Deal Scope total (${formatCents(sumCents)}) must equal the primary quotation net amount (${formatCents(targetCents)} excluding tax).`
      )
    }
  }

  const existing = await tx
    .select({
      id: opportunityProducts.id,
      quotationId: opportunityProducts.quotationId,
      quotationLineItemId: opportunityProducts.quotationLineItemId,
    })
    .from(opportunityProducts)
    .where(
      and(
        eq(opportunityProducts.tenantId, ctx.tenantId),
        eq(opportunityProducts.funnelId, funnel.id)
      )
    )
    .for("update")

  const existingMap = new Map(existing.map((e) => [e.id, e]))
  const retainedIds = new Set<string>()
  for (const r of normalized) {
    if (r.id && existingMap.has(r.id)) {
      retainedIds.add(r.id)
    }
  }

  const removedIds = existing.map((e) => e.id).filter((id) => !retainedIds.has(id))
  if (removedIds.length > 0) {
    await tx
      .delete(opportunityProducts)
      .where(
        and(
          eq(opportunityProducts.tenantId, ctx.tenantId),
          inArray(opportunityProducts.id, removedIds)
        )
      )
  }

  for (const r of normalized) {
    const productCategory = r.productId ? catalogById.get(r.productId) ?? null : null
    if (r.id && existingMap.has(r.id)) {
      const prev = existingMap.get(r.id)!
      const isIndependent = effectiveMode === "independent"
      await tx
        .update(opportunityProducts)
        .set({
          accountId: r.accountId,
          productId: r.productId,
          projectNatureCode: r.projectNatureCode,
          description: r.description,
          uom: r.uom,
          quantity: r.quantity,
          unitPrice: r.unitPrice,
          discount: r.discount,
          totalPrice: r.totalPrice,
          productCategory,
          sortOrder: r.sortOrder,
          quotationId: isIndependent
            ? prev.quotationId
            : funnel.primaryQuotationId
              ? (prev.quotationId ?? funnel.primaryQuotationId)
              : null,
          quotationLineItemId: isIndependent
            ? prev.quotationLineItemId
            : funnel.primaryQuotationId
              ? prev.quotationLineItemId
              : null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(opportunityProducts.tenantId, ctx.tenantId),
            eq(opportunityProducts.id, r.id)
          )
        )
    } else {
      await tx.insert(opportunityProducts).values({
        tenantId: ctx.tenantId,
        funnelId: funnel.id,
        accountId: r.accountId,
        quotationId: effectiveMode === "independent" ? null : (funnel.primaryQuotationId ?? null),
        quotationLineItemId: null,
        productId: r.productId,
        projectNatureCode: r.projectNatureCode,
        description: r.description,
        uom: r.uom,
        quantity: r.quantity,
        unitPrice: r.unitPrice,
        discount: r.discount,
        totalPrice: r.totalPrice,
        productCategory,
        sortOrder: r.sortOrder,
      })
    }
  }

  if (effectiveMode === "independent") {
    await recomputeFunnelAmountFromDealScope(tx, ctx.tenantId, funnel.id, ctx)
    // Decision 2 Option A+: if exactly 1 unlocked milestone exists and 0 are locked, keep it synced automatically.
    const liveMilestones = await tx
      .select({ id: paymentMilestones.id, status: paymentMilestones.status })
      .from(paymentMilestones)
      .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnel.id), isNull(paymentMilestones.deletedAt)))
      .for("update")
    if (liveMilestones.length === 1 && liveMilestones[0].status !== "invoiced" && sumCents > BigInt(0)) {
      const hasFinance = await tx.execute<{ id: string }>(
        sql`select 1 as id from finance_docs where milestone_id = ${liveMilestones[0].id} and tenant_id = ${ctx.tenantId} and status <> 'cancelled' limit 1`
      )
      if (!hasFinance.length) {
        await tx
          .update(paymentMilestones)
          .set({ amount: formatCents(sumCents), updatedAt: new Date() })
          .where(and(eq(paymentMilestones.id, liveMilestones[0].id), eq(paymentMilestones.tenantId, ctx.tenantId)))
      }
    }
  }

  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: funnel.id,
    type: "system",
    subject: `Deal Scope updated (${normalized.length} item${normalized.length === 1 ? "" : "s"})`,
  })

  await writeAudit(tx, ctx, {
    action: "funnel_products.saved",
    entityType: "opportunity",
    entityId: funnel.id,
    after: {
      count: normalized.length,
      total: formatCents(sumCents),
      dealScopeMode: effectiveMode,
    },
  })

  return listFunnelProducts(tx, ctx, funnel.id)
}

/** Switch Deal Scope between primary-synced and independent custom/multi-quotation mode. */
export async function setFunnelDealScopeMode(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  mode: "synced" | "independent"
): Promise<{ dealScopeMode: "synced" | "independent" }> {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      tenantId: funnels.tenantId,
      ownerMemberId: funnels.ownerMemberId,
      primaryQuotationId: funnels.primaryQuotationId,
      dealScopeMode: sql<string>`coalesce(to_jsonb(${funnels}) ->> 'deal_scope_mode', 'synced')`,
      status: funnels.status,
    })
    .from(funnels)
    .where(and(eq(funnels.id, funnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
    .limit(1)
    .for("update")
  if (!funnel) throw new Error("Funnel not found")
  const manageable = await manageableMemberIds(tx, ctx)
  const allowed =
    ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY) ||
    canManageAllRecords(ctx) ||
    ownsOrManages(manageable, funnel.ownerMemberId)
  if (!allowed) throw new Error("FORBIDDEN: not permitted on this Funnel")
  if (funnel.status === "lost") throw new Error("Closed Lost Funnels cannot change Deal Scope mode.")
  if (funnel.dealScopeMode === mode) return { dealScopeMode: mode }

  if (mode === "synced") {
    if (!funnel.primaryQuotationId) {
      throw new Error("Select a Primary quotation before re-syncing Deal Scope.")
    }
    const realisedRows = await tx
      .select({ id: quotations.id })
      .from(quotations)
      .where(and(eq(quotations.tenantId, ctx.tenantId), eq(quotations.funnelId, funnel.id), eq(quotations.status, "won"), isNull(quotations.deletedAt)))
    if (realisedRows.length > 1) {
      throw new Error("Multiple Realised quotations exist on this Funnel, so Deal Scope must stay independent.")
    }
    const [pq] = await tx
      .select({
        status: quotations.status,
        subtotal: quotations.subtotal,
        discountTotal: quotations.discountTotal,
      })
      .from(quotations)
      .where(and(eq(quotations.id, funnel.primaryQuotationId), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt)))
      .limit(1)
    if (!pq) throw new Error("Primary quotation not found.")
    if (!isPrimaryEligibleStatus(pq.status)) {
      throw new Error("Primary quotation must be approved, sent, or Won before re-syncing Deal Scope.")
    }
    const [lockedAgg] = await tx.execute<{ total: string }>(sql`
      select coalesce(sum(m.amount), 0)::text as total
      from payment_milestones m
      where m.funnel_id = ${funnel.id} and m.tenant_id = ${ctx.tenantId} and m.deleted_at is null
        and (m.status = 'invoiced' or exists(select 1 from finance_docs d where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'))
    `)
    if (toCents(quoteNet(pq)) < toCents(lockedAgg?.total ?? "0")) {
      throw new Error("Primary quotation net is below already invoiced milestones, so Deal Scope must stay independent.")
    }
    await tx
      .update(funnels)
      .set({ dealScopeMode: "synced", updatedAt: new Date() })
      .where(eq(funnels.id, funnel.id))
    await syncFunnelProductsFromQuote(tx, ctx.tenantId, funnel.id, funnel.primaryQuotationId, { force: true })
    await tx.execute(sql`
      update payment_milestones m
      set quotation_id = ${funnel.primaryQuotationId},
          quotation_line_item_id = null,
          updated_at = now()
      where m.tenant_id = ${ctx.tenantId}
        and m.funnel_id = ${funnel.id}
        and m.deleted_at is null
        and m.status <> 'invoiced'
        and not exists(
          select 1 from finance_docs d
          where d.milestone_id = m.id and d.tenant_id = m.tenant_id and d.status <> 'cancelled'
        )
        and m.quotation_id is distinct from ${funnel.primaryQuotationId}
    `)
    await recomputeFunnelAmountFromDealScope(tx, ctx.tenantId, funnel.id, ctx)
  } else {
    await tx
      .update(funnels)
      .set({ dealScopeMode: "independent", updatedAt: new Date() })
      .where(eq(funnels.id, funnel.id))
  }

  await writeAudit(tx, ctx, {
    action: "funnel.deal_scope_mode_changed",
    entityType: "opportunity",
    entityId: funnel.id,
    before: { dealScopeMode: funnel.dealScopeMode },
    after: { dealScopeMode: mode },
  })
  return { dealScopeMode: mode }
}
