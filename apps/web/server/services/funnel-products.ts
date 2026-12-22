import "server-only"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  accounts,
  funnels,
  opportunityProducts,
  paymentMilestones,
  products,
  quotationLineItems,
  quotations,
  taxSettings,
  tenantSettings,
} from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
import { canManageAllRecords, ownsOrManages } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { PERMISSIONS } from "@/lib/permissions"
import { businessToday, toDateString } from "@/lib/dates"
import { isQuotationLapsed } from "@/lib/quotation-role-rules"
import { getAccountFamily, isAccountInFamily } from "./account-family"
import { computeQuotation } from "./quotation-math"
import { updateQuotationLines, type AuthoritativeBomLine } from "./quotation-lines"
import { nextQuoteNumber } from "./numbering"
import { syncOpportunityAmount } from "./value"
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
  wonQuoteNumber?: string | null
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

export type TriggeredQuotationRef = {
  id: string
  quoteNumber: string
}

export type SaveFunnelProductsResult = {
  rows: FunnelProductRow[]
  bomVersion: number
  triggeredQuotations: TriggeredQuotationRef[]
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

function sameBomContent(
  prev: {
    accountId: string | null
    productId: string | null
    projectNatureCode: string | null
    description: string | null
    uom: string | null
    quantity: string
    unitPrice: string
    discount: string
    totalPrice: string | null
  },
  next: {
    accountId: string | null
    productId: string | null
    projectNatureCode: string | null
    description: string
    uom: string | null
    quantity: string
    unitPrice: string
    discount: string
    totalPrice: string
  }
): boolean {
  return (
    (prev.accountId ?? null) === next.accountId &&
    (prev.productId ?? null) === next.productId &&
    (prev.projectNatureCode ?? null) === next.projectNatureCode &&
    (prev.description?.trim() ?? "") === next.description &&
    (prev.uom?.trim() || null) === next.uom &&
    Number(prev.quantity).toFixed(3) === next.quantity &&
    Number(prev.unitPrice).toFixed(2) === next.unitPrice &&
    Number(prev.discount ?? 0).toFixed(2) === next.discount &&
    Number(prev.totalPrice ?? 0).toFixed(2) === next.totalPrice
  )
}

function toAuthoritativeLine(row: {
  id: string
  accountId: string | null
  productId: string | null
  projectNatureCode: string | null
  description: string | null
  uom: string | null
  quantity: string
  unitPrice: string
  discount: string
}): AuthoritativeBomLine {
  return {
    opportunityProductId: row.id,
    accountId: row.accountId ?? null,
    productId: row.productId ?? null,
    projectNatureCode: row.projectNatureCode ?? null,
    description: row.description?.trim() || "Untitled item",
    uom: row.uom ?? null,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    discountAmount: row.discount ?? "0",
  }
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
      catalogUom: products.uom,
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

  const wonByBomId = new Map<string, string>()
  if (rows.length > 0) {
    const wonLines = await tx
      .select({
        opportunityProductId: quotationLineItems.opportunityProductId,
        quoteNumber: quotations.quoteNumber,
      })
      .from(quotationLineItems)
      .innerJoin(
        quotations,
        and(
          eq(quotationLineItems.quotationId, quotations.id),
          eq(quotationLineItems.tenantId, quotations.tenantId)
        )
      )
      .where(
        and(
          eq(quotations.tenantId, ctx.tenantId),
          eq(quotations.funnelId, funnelId),
          eq(quotations.status, "won"),
          isNull(quotations.deletedAt),
          sql`${quotationLineItems.opportunityProductId} is not null`
        )
      )
      .orderBy(asc(quotations.createdAt))
    for (const wl of wonLines) {
      if (wl.opportunityProductId && !wonByBomId.has(wl.opportunityProductId)) {
        wonByBomId.set(wl.opportunityProductId, wl.quoteNumber)
      }
    }
  }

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
    productCode: r.productCategory ?? r.productCode ?? null,
    projectNatureCode: r.projectNatureCode ?? null,
    description: r.description?.trim() || r.productName || "Untitled item",
    uom: r.uom ?? r.catalogUom ?? null,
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
    wonQuoteNumber: wonByBomId.get(r.id) ?? null,
  }))
}

export async function saveFunnelProducts(
  tx: Tx,
  ctx: ServerContext,
  funnelId: string,
  rows: FunnelProductInput[]
): Promise<SaveFunnelProductsResult> {
  const [funnel] = await tx
    .select({
      id: funnels.id,
      tenantId: funnels.tenantId,
      accountId: funnels.accountId,
      ownerMemberId: funnels.ownerMemberId,
      currency: funnels.currency,
      projectNatureCode: funnels.projectNatureCode,
      bomVersion: funnels.bomVersion,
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
    throw new Error("Closed Lost Funnels cannot modify BOM.")
  }

  const normalized = rows.map((row, index) => {
    const description = row.description?.trim()
    if (!description) {
      throw new Error(`Product row ${index + 1} needs a description.`)
    }
    if (description.length > 10000) {
      throw new Error(`Product row ${index + 1} description must be 10,000 characters or fewer.`)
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

  const submittedIds = normalized.flatMap((r) => (r.id ? [r.id] : []))
  if (new Set(submittedIds).size !== submittedIds.length) {
    throw new Error("Duplicate product row IDs submitted.")
  }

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

  const productIds = [
    ...new Set(normalized.flatMap((r) => (r.productId ? [r.productId] : []))),
  ]
  const catalogById = new Map<string, { productCode: string | null; uom: string | null }>()
  if (productIds.length > 0) {
    const prods = await tx
      .select({
        id: products.id,
        productCode: products.productCode,
        uom: products.uom,
      })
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
    for (const p of prods) {
      catalogById.set(p.id, { productCode: p.productCode, uom: p.uom })
    }
  }

  for (const r of normalized) {
    if (!r.productId) continue
    // Snapshot catalog UOM at add-time only; never overwrite an already-snapshotted
    // BOM row UOM when saving unrelated edits (avoids silent bomVersion bumps).
    if (!r.uom?.trim()) {
      const catalog = catalogById.get(r.productId)
      if (catalog?.uom?.trim()) {
        r.uom = catalog.uom.trim()
      }
    }
  }

  const sumCents = normalized.reduce((acc, r) => acc + r.totalCents, BigInt(0))
  const [lockedAgg] = await tx.execute<{ total: string }>(sql`
    select coalesce(sum(m.amount), 0)::text as total
    from payment_milestones m
    where m.funnel_id = ${funnel.id}
      and m.tenant_id = ${ctx.tenantId}
      and m.deleted_at is null
      and m.status = 'invoiced'
  `)
  const invoicedCents = toCents(lockedAgg?.total ?? "0")
  if (sumCents < invoicedCents) {
    throw new Error(
      `BOM total (${formatCents(sumCents)}) cannot be less than already invoiced milestones (${formatCents(invoicedCents)}).`
    )
  }

  const existing = await tx
    .select({
      id: opportunityProducts.id,
      accountId: opportunityProducts.accountId,
      productId: opportunityProducts.productId,
      projectNatureCode: opportunityProducts.projectNatureCode,
      description: opportunityProducts.description,
      uom: opportunityProducts.uom,
      quantity: opportunityProducts.quantity,
      unitPrice: opportunityProducts.unitPrice,
      discount: opportunityProducts.discount,
      totalPrice: opportunityProducts.totalPrice,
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
  const prevBomIds = new Set(existing.map((e) => e.id))
  const retainedIds = new Set<string>()
  const modifiedIds = new Set<string>()

  for (const r of normalized) {
    if (r.id && existingMap.has(r.id)) {
      retainedIds.add(r.id)
      const prev = existingMap.get(r.id)!
      if (!sameBomContent(prev, r)) {
        modifiedIds.add(r.id)
      }
    }
  }

  const removedIds = existing.map((e) => e.id).filter((id) => !retainedIds.has(id))
  const deletedIds = new Set(removedIds)
  const hasSubstantiveDiff =
    modifiedIds.size > 0 ||
    deletedIds.size > 0 ||
    normalized.some((r) => !r.id || !existingMap.has(r.id))

  // Capture active quotations and their BOM line links BEFORE deleting removed
  // opportunity_products rows, because opportunity_product_id is ON DELETE SET NULL.
  const activeQuotes = hasSubstantiveDiff
    ? await tx
        .select()
        .from(quotations)
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            eq(quotations.funnelId, funnel.id),
            isNull(quotations.deletedAt),
            inArray(quotations.status, ["draft", "pending_approval", "approved", "won"]),
            isNull(quotations.bomSupersededAt)
          )
        )
        .orderBy(asc(quotations.createdAt), asc(quotations.id))
        .for("update")
    : []

  const linesByQuote = new Map<string, string[]>()
  if (activeQuotes.length > 0) {
    const quoteIds = activeQuotes.map((q) => q.id)
    const allQuoteLines = await tx
      .select({
        quotationId: quotationLineItems.quotationId,
        opportunityProductId: quotationLineItems.opportunityProductId,
      })
      .from(quotationLineItems)
      .where(and(eq(quotationLineItems.tenantId, ctx.tenantId), inArray(quotationLineItems.quotationId, quoteIds)))

    for (const l of allQuoteLines) {
      if (!l.opportunityProductId) continue
      const list = linesByQuote.get(l.quotationId) ?? []
      list.push(l.opportunityProductId)
      linesByQuote.set(l.quotationId, list)
    }
  }

  const substantiveModifiedIds = normalized.flatMap((r) => {
    if (!r.id || !existingMap.has(r.id)) return []
    const prev = existingMap.get(r.id)!
    const changed =
      (prev.accountId ?? null) !== r.accountId ||
      (prev.productId ?? null) !== r.productId ||
      (prev.description?.trim() ?? "") !== r.description ||
      (prev.uom?.trim() || null) !== r.uom ||
      Number(prev.quantity).toFixed(3) !== r.quantity ||
      Number(prev.unitPrice).toFixed(2) !== r.unitPrice ||
      Number(prev.discount ?? 0).toFixed(2) !== r.discount ||
      Number(prev.totalPrice ?? 0).toFixed(2) !== r.totalPrice
    return changed ? [r.id] : []
  })
  if (substantiveModifiedIds.length > 0) {
    const [wonModifiedRef] = await tx.execute<{ id: string }>(sql`
      select l.id from quotation_line_items l
      join quotations q on q.id = l.quotation_id and q.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId}
        and l.opportunity_product_id in (${sql.join(substantiveModifiedIds.map((id) => sql`${id}`), sql`, `)})
        and q.deleted_at is null
        and q.status = 'won'
      limit 1
    `)
    if (wonModifiedRef) {
      throw new Error(
        "A BOM item being edited is referenced by an active Won quotation. Add a new BOM line for an Add-on Quote, or use Undo Won / Replace Quotation first."
      )
    }
  }

  if (removedIds.length > 0) {
    const [wonLineRef] = await tx.execute<{ id: string }>(sql`
      select l.id from quotation_line_items l
      join quotations q on q.id = l.quotation_id and q.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId}
        and l.opportunity_product_id in (${sql.join(removedIds.map((id) => sql`${id}`), sql`, `)})
        and q.deleted_at is null
        and q.status = 'won'
      limit 1
    `)
    if (wonLineRef) {
      throw new Error("A BOM item being removed is referenced by a Won quotation. Undo Won before removing it.")
    }
    const [lockedMsRef] = await tx.execute<{ id: string }>(sql`
      select m.id from payment_milestones m
      where m.tenant_id = ${ctx.tenantId}
        and m.opportunity_product_id in (${sql.join(removedIds.map((id) => sql`${id}`), sql`, `)})
        and m.deleted_at is null
        and m.status = 'invoiced'
      limit 1
    `)
    if (lockedMsRef) {
      throw new Error("A BOM item being removed is linked to an invoiced payment milestone.")
    }
    await tx
      .delete(opportunityProducts)
      .where(
        and(
          eq(opportunityProducts.tenantId, ctx.tenantId),
          inArray(opportunityProducts.id, removedIds)
        )
      )
  }

  const addedRows: Array<{ id: string; accountId: string | null }> = []
  for (const r of normalized) {
    const productCategory = r.productId ? catalogById.get(r.productId)?.productCode ?? null : null
    if (r.id && existingMap.has(r.id)) {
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
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(opportunityProducts.tenantId, ctx.tenantId),
            eq(opportunityProducts.id, r.id)
          )
        )
    } else {
      const [inserted] = await tx
        .insert(opportunityProducts)
        .values({
          tenantId: ctx.tenantId,
          funnelId: funnel.id,
          accountId: r.accountId,
          quotationId: null,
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
        .returning({ id: opportunityProducts.id, accountId: opportunityProducts.accountId })
      if (inserted) addedRows.push(inserted)
    }
  }

  // BOM is always the single source of truth for Funnel value.
  await syncOpportunityAmount(tx, ctx, funnel.id)

  // Keep a single unlocked milestone in sync when 0 milestones are locked.
  const liveMilestones = await tx
    .select({ id: paymentMilestones.id, status: paymentMilestones.status })
    .from(paymentMilestones)
    .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.funnelId, funnel.id), isNull(paymentMilestones.deletedAt)))
    .for("update")
  if (liveMilestones.length === 1 && liveMilestones[0].status !== "invoiced" && sumCents > BigInt(0)) {
    await tx
      .update(paymentMilestones)
      .set({ amount: formatCents(sumCents), updatedAt: new Date() })
      .where(and(eq(paymentMilestones.id, liveMilestones[0].id), eq(paymentMilestones.tenantId, ctx.tenantId)))
  }

  let nextBomVersion = funnel.bomVersion
  const triggeredQuotations: TriggeredQuotationRef[] = []

  if (hasSubstantiveDiff) {
    nextBomVersion = funnel.bomVersion + 1
    await tx
      .update(funnels)
      .set({ bomVersion: nextBomVersion, updatedAt: new Date() })
      .where(eq(funnels.id, funnel.id))

    if (activeQuotes.length > 0) {
      const currentBomRows = await tx
        .select()
        .from(opportunityProducts)
        .where(and(eq(opportunityProducts.tenantId, ctx.tenantId), eq(opportunityProducts.funnelId, funnel.id)))
        .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.createdAt))
      const currentBomById = new Map(currentBomRows.map((row) => [row.id, row]))

      const taxSettingIds = [...new Set(activeQuotes.flatMap((q) => (q.taxSettingId ? [q.taxSettingId] : [])))]
      const taxRateById = new Map<string, string>()
      if (taxSettingIds.length > 0) {
        const taxRows = await tx
          .select({ id: taxSettings.id, ratePercent: taxSettings.ratePercent })
          .from(taxSettings)
          .where(and(eq(taxSettings.tenantId, ctx.tenantId), inArray(taxSettings.id, taxSettingIds)))
        for (const t of taxRows) taxRateById.set(t.id, t.ratePercent)
      }

      const absorbedAddedIds = new Set<string>()
      const today = businessToday()

      for (const q of activeQuotes) {
        // Never invalidate or modify an already-Won quotation.
        if (q.status === "won") continue

        const prevLinkedIds = [...new Set(linesByQuote.get(q.id) ?? [])]
        const isFullBom =
          prevLinkedIds.length === 0 ||
          (prevBomIds.size > 0 && [...prevBomIds].every((id) => prevLinkedIds.includes(id)))
        const matchingAdded = isFullBom
          ? addedRows
          : addedRows.filter((r) => Boolean(r.accountId && q.billToAccountId && r.accountId === q.billToAccountId))

        const affected =
          prevLinkedIds.some((id) => modifiedIds.has(id) || deletedIds.has(id)) ||
          matchingAdded.length > 0 ||
          (prevLinkedIds.length === 0 && hasSubstantiveDiff)

        if (!affected) continue

        for (const added of matchingAdded) absorbedAddedIds.add(added.id)

        const selectedIds = new Set<string>()
        if (isFullBom && prevLinkedIds.length === 0) {
          for (const row of currentBomRows) selectedIds.add(row.id)
        } else {
          for (const id of prevLinkedIds) {
            if (currentBomById.has(id)) selectedIds.add(id)
          }
          for (const added of matchingAdded) {
            if (currentBomById.has(added.id)) selectedIds.add(added.id)
          }
        }
        const nextLines = currentBomRows
          .filter((row) => selectedIds.has(row.id))
          .map(toAuthoritativeLine)

        const ratePercent = q.taxRateSnapshot ?? (q.taxSettingId ? taxRateById.get(q.taxSettingId) ?? "0" : "0")
        const totals = computeQuotation({
          lines: nextLines.map((l) => ({
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discountAmount: l.discountAmount,
          })),
          ratePercent,
          headerDiscount: "0",
          taxInclusive: q.taxInclusive,
        })

        if (q.status === "approved") {
          if (nextLines.length > 0) {
            const { quoteNumber, version, seriesKey } = await nextQuoteNumber(tx, ctx, funnel.id, {
              sourceQuoteNumber: q.quoteNumber,
              sourceSeriesKey: q.seriesKey,
            })
            const [created] = await tx
              .insert(quotations)
              .values({
                tenantId: ctx.tenantId,
                funnelId: funnel.id,
                revisionOfId: q.id,
                quoteNumber,
                seriesKey,
                version,
                status: "draft",
                bomVersion: nextBomVersion,
                currency: funnel.currency,
                projectNatureCode: q.projectNatureCode,
                taxSettingId: q.taxSettingId,
                taxRateSnapshot: q.taxRateSnapshot,
                taxInclusive: q.taxInclusive,
                subtotal: totals.subtotal.toFixed(2),
                headerDiscount: "0.00",
                discountTotal: totals.discountTotal.toFixed(2),
                taxTotal: totals.taxTotal.toFixed(2),
                total: totals.total.toFixed(2),
                quoteDate: q.quoteDate ?? toDateString(),
                validUntil: isQuotationLapsed(q.validUntil, today) ? null : q.validUntil,
                notes: q.notes,
                delivery: q.delivery,
                paymentTerm: q.paymentTerm,
                billToAccountId: q.billToAccountId,
                billingSnapshot: q.billingSnapshot,
                attentionContactId: q.attentionContactId,
                approverMemberId: null,
                approvedAt: null,
                rejectionReason: null,
                sentAt: null,
                acceptedAt: null,
                deletedAt: null,
              })
              .returning({ id: quotations.id, quoteNumber: quotations.quoteNumber })

            if (created) {
              await tx.insert(quotationLineItems).values(
                nextLines.map((line, i) => ({
                  tenantId: ctx.tenantId,
                  quotationId: created.id,
                  opportunityProductId: line.opportunityProductId,
                  accountId: line.accountId,
                  productId: line.productId,
                  projectNatureCode: line.projectNatureCode,
                  description: line.description,
                  uom: line.uom,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice,
                  discountAmount: line.discountAmount,
                  taxSettingId: q.taxSettingId,
                  lineSubtotal: totals.lines[i].lineSubtotal.toFixed(2),
                  lineTax: totals.lines[i].lineTax.toFixed(2),
                  lineTotal: totals.lines[i].lineTotal.toFixed(2),
                  sortOrder: i,
                }))
              )
              await tx
                .update(quotations)
                .set({
                  bomSupersededAt: new Date(),
                  bomSupersededById: created.id,
                  updatedAt: new Date(),
                })
                .where(eq(quotations.id, q.id))
              triggeredQuotations.push(created)
              await writeAudit(tx, ctx, {
                action: "quotation.bom_revision_triggered",
                entityType: "quotation",
                entityId: created.id,
                before: { sourceQuotationId: q.id, sourceQuoteNumber: q.quoteNumber },
                after: { quoteNumber: created.quoteNumber, status: "draft", bomVersion: nextBomVersion },
              })
              await logActivity(tx, ctx, {
                entityType: "opportunity",
                entityId: funnel.id,
                type: "system",
                subject: `BOM updated — draft quotation ${created.quoteNumber} created for approval`,
              })
            }
          } else {
            await tx
              .update(quotations)
              .set({
                bomSupersededAt: new Date(),
                bomSupersededById: null,
                updatedAt: new Date(),
              })
              .where(eq(quotations.id, q.id))
          }
        } else if (q.status === "pending_approval") {
          await updateQuotationLines(tx, ctx.tenantId, q.id, nextLines, totals, q.taxSettingId, {
            previousNetCents: Math.round((Number(q.subtotal) - Number(q.discountTotal)) * 100),
          })
          await tx
            .update(quotations)
            .set({
              status: "draft",
              bomVersion: nextBomVersion,
              headerDiscount: "0.00",
              subtotal: totals.subtotal.toFixed(2),
              discountTotal: totals.discountTotal.toFixed(2),
              taxTotal: totals.taxTotal.toFixed(2),
              total: totals.total.toFixed(2),
              approverMemberId: null,
              approvedAt: null,
              rejectionReason: "Updated after BOM change — please review and resubmit.",
              updatedAt: new Date(),
            })
            .where(eq(quotations.id, q.id))
          await writeAudit(tx, ctx, {
            action: "quotation.recalled_on_bom_update",
            entityType: "quotation",
            entityId: q.id,
            before: { status: "pending_approval" },
            after: { status: "draft", bomVersion: nextBomVersion },
          })
        } else if (q.status === "draft") {
          await updateQuotationLines(tx, ctx.tenantId, q.id, nextLines, totals, q.taxSettingId, {
            previousNetCents: Math.round((Number(q.subtotal) - Number(q.discountTotal)) * 100),
          })
          await tx
            .update(quotations)
            .set({
              bomVersion: nextBomVersion,
              headerDiscount: "0.00",
              subtotal: totals.subtotal.toFixed(2),
              discountTotal: totals.discountTotal.toFixed(2),
              taxTotal: totals.taxTotal.toFixed(2),
              total: totals.total.toFixed(2),
              updatedAt: new Date(),
            })
            .where(eq(quotations.id, q.id))
        }
      }

      // If new BOM rows were added and NOT absorbed into any triggered/updated Draft
      // (e.g., post-Won BOM addition or a new subaccount added on a split-quote Funnel),
      // auto-create one new Draft quotation for those unabsorbed rows.
      const hasApprovedOrWon = activeQuotes.some((q) => q.status === "approved" || q.status === "won")
      const unabsorbedRows = hasApprovedOrWon
        ? addedRows
            .filter((r) => !absorbedAddedIds.has(r.id) && currentBomById.has(r.id))
            .map((r) => currentBomById.get(r.id)!)
        : []

      if (unabsorbedRows.length > 0) {
        const distinctAccounts = [...new Set(unabsorbedRows.map((r) => r.accountId).filter((v): v is string => Boolean(v)))]
        const billToAccountId = distinctAccounts.length === 1 && unabsorbedRows.every((r) => r.accountId === distinctAccounts[0])
          ? distinctAccounts[0]
          : null

        const [ts] = await tx
          .select({
            taxInclusive: tenantSettings.taxInclusive,
            quoteDefaultNotes: tenantSettings.quoteDefaultNotes,
            quoteDefaultDelivery: tenantSettings.quoteDefaultDelivery,
            quoteDefaultPaymentTerm: tenantSettings.quoteDefaultPaymentTerm,
            quoteValidDays: tenantSettings.quoteValidDays,
          })
          .from(tenantSettings)
          .where(eq(tenantSettings.organizationId, ctx.tenantId))
          .limit(1)
        const [defaultTax] = await tx
          .select({ id: taxSettings.id, ratePercent: taxSettings.ratePercent })
          .from(taxSettings)
          .where(and(eq(taxSettings.tenantId, ctx.tenantId), eq(taxSettings.isDefault, true), eq(taxSettings.isActive, true)))
          .limit(1)

        const newLines = unabsorbedRows.map(toAuthoritativeLine)
        const totals = computeQuotation({
          lines: newLines.map((l) => ({
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discountAmount: l.discountAmount,
          })),
          ratePercent: defaultTax?.ratePercent ?? "0",
          headerDiscount: "0",
          taxInclusive: ts?.taxInclusive ?? false,
        })
        let validUntil: string | null = null
        if (ts?.quoteValidDays) {
          const d = new Date()
          d.setDate(d.getDate() + ts.quoteValidDays)
          validUntil = toDateString(d)
        }
        const { quoteNumber, version, seriesKey } = await nextQuoteNumber(tx, ctx, funnel.id, {
          newSeries: true,
          ...(billToAccountId && billToAccountId !== funnel.accountId ? { billToAccountId } : {}),
        })
        const [created] = await tx
          .insert(quotations)
          .values({
            tenantId: ctx.tenantId,
            funnelId: funnel.id,
            quoteNumber,
            seriesKey,
            version,
            status: "draft",
            bomVersion: nextBomVersion,
            currency: funnel.currency,
            projectNatureCode: funnel.projectNatureCode,
            taxSettingId: defaultTax?.id ?? null,
            taxRateSnapshot: defaultTax?.ratePercent ?? null,
            taxInclusive: ts?.taxInclusive ?? false,
            subtotal: totals.subtotal.toFixed(2),
            headerDiscount: "0.00",
            discountTotal: totals.discountTotal.toFixed(2),
            taxTotal: totals.taxTotal.toFixed(2),
            total: totals.total.toFixed(2),
            quoteDate: toDateString(),
            validUntil,
            notes: ts?.quoteDefaultNotes ?? null,
            delivery: ts?.quoteDefaultDelivery ?? null,
            paymentTerm: ts?.quoteDefaultPaymentTerm ?? null,
            billToAccountId,
          })
          .returning({ id: quotations.id, quoteNumber: quotations.quoteNumber })

        if (created) {
          await tx.insert(quotationLineItems).values(
            newLines.map((line, i) => ({
              tenantId: ctx.tenantId,
              quotationId: created.id,
              opportunityProductId: line.opportunityProductId,
              accountId: line.accountId,
              productId: line.productId,
              projectNatureCode: line.projectNatureCode,
              description: line.description,
              uom: line.uom,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              discountAmount: line.discountAmount,
              taxSettingId: defaultTax?.id ?? null,
              lineSubtotal: totals.lines[i].lineSubtotal.toFixed(2),
              lineTax: totals.lines[i].lineTax.toFixed(2),
              lineTotal: totals.lines[i].lineTotal.toFixed(2),
              sortOrder: i,
            }))
          )
          triggeredQuotations.push(created)
          await writeAudit(tx, ctx, {
            action: "quotation.bom_revision_triggered",
            entityType: "quotation",
            entityId: created.id,
            after: { quoteNumber: created.quoteNumber, status: "draft", bomVersion: nextBomVersion, reason: "added_bom_items" },
          })
          await logActivity(tx, ctx, {
            entityType: "opportunity",
            entityId: funnel.id,
            type: "system",
            subject: `New BOM items added — draft quotation ${created.quoteNumber} created for approval`,
          })
        }
      }
    }
  }

  await logActivity(tx, ctx, {
    entityType: "opportunity",
    entityId: funnel.id,
    type: "system",
    subject: `BOM updated (${normalized.length} item${normalized.length === 1 ? "" : "s"})`,
  })

  await writeAudit(tx, ctx, {
    action: "funnel_products.saved",
    entityType: "opportunity",
    entityId: funnel.id,
    after: {
      count: normalized.length,
      total: formatCents(sumCents),
      bomVersion: nextBomVersion,
      triggeredQuotations: triggeredQuotations.map((q) => q.quoteNumber),
    },
  })

  // Cancel any pending Won requests on this Funnel whose quotes are no longer valid after BOM changed.
  const cancelledWonReqs = await tx.execute<{ id: string }>(sql`
    update stage_approval_requests
    set status = 'cancelled',
        decided_at = now(),
        decision_note = 'Cancelled automatically because the Funnel BOM was updated. Review and re-submit Mark as Won.'
    where tenant_id = ${ctx.tenantId}
      and funnel_id = ${funnel.id}
      and status = 'pending'
      and won_quotation_id is not null
    returning id
  `)
  if (cancelledWonReqs.length > 0) {
    await logActivity(tx, ctx, {
      entityType: "opportunity",
      entityId: funnel.id,
      type: "system",
      subject: "Pending Won request cancelled after BOM update",
    })
  }

  return {
    rows: await listFunnelProducts(tx, ctx, funnel.id),
    bomVersion: nextBomVersion,
    triggeredQuotations,
  }
}
