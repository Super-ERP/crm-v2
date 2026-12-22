"use server"
import { canEditQuotationAtStatus, isQuotationLapsed, quotationEditBlockedMessage, returnToDraftBlocker } from "@/lib/quotation-role-rules"
import { updateQuotationLines, type AuthoritativeBomLine } from "@/server/services/quotation-lines"
import { assertNoPendingWonRequest } from "@/server/services/quotation-won"

import { findManagerApprover, resolveApprovalRoute } from "@/server/services/approval-routing"

import { canSelectBillToAccount, resolveQuotationBillingAccount, type QuotationBillingSnapshot } from "@/lib/quotation-billing"
import { getAccountFamily } from "@/server/services/account-family"
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { revalidatePath } from "next/cache"
import { withTenant, type Tx } from "@/lib/actions"
import { PERMISSIONS } from "@/lib/permissions"
import { formatMoney } from "@/lib/format"
import { runAction, type ActionResult } from "@/lib/action-result"
import { quotationsList, quotationsGet, quotationsFilterOptions, type QuotationFilterOptions } from "@/lib/api-readers"
import { normalizeQuotationListQuery } from "@/lib/quotation-list-query"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { assertValidQuotationNumbers } from "@/lib/validation-quotation"
import {
  visibleMemberIds,
  ownerScope,
  ownsOrManages,
  canManageAllRecords,
} from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import {
  quotations,
  quotationLineItems,
  funnels,
  paymentMilestones,
  taxSettings,
  tenantSettings,
  products,
  opportunityProducts,
  accounts,
  persons,
  organization,
  member,
  user,
} from "@/db/schema"
import type { ProductOption } from "@/lib/lookups"
import { DEFAULT_CURRENCIES } from "@/lib/tenant-defaults"
import { computeQuotation } from "@/server/services/quotation-math"
import { nextQuoteNumber } from "@/server/services/numbering"
import { logActivity } from "@/server/services/activity"
import { writeAudit } from "@/server/audit"
import { enqueueNotification, lookupMemberName } from "@/server/services/notifications"
import { scheduleOutboxDrain } from "@/server/services/mailer"
import { businessToday, toDateString } from "@/lib/dates"
import { parseQuotationDate } from "@/lib/quotation-date"
import {
  getActiveQuotationTemplateByCode,
  listActiveQuotationTemplateCodes,
  type QuotationTemplateSpec,
} from "@/lib/quotation-template-registry"
import { resolveQuotationPdfTemplate } from "@/lib/quotation-pdf-template"
import {
  assertAttentionContactBelongsToAccount,
  attentionContactChanged,
  QUOTATION_CONTENT_LIMITS,
  quotationContentAuditSnapshot,
  resolveQuotationContent,
} from "@/lib/quotation-content"
import {
  assertApprovalRejectionReason,
  assertQuotationTransition,
  type QuotationStatus,
} from "@/lib/quotation-transitions"
import { canCreateQuotationRevision } from "@/lib/quotation-revision-policy"
import { canOpenRecord } from "@/lib/record-link-access"
import { recordLinkAccess } from "@/server/services/record-link-access"

export type QuotationRow = typeof quotations.$inferSelect
export type QuotationLineRow = typeof quotationLineItems.$inferSelect

export type QuotationListItem = QuotationRow & {
  accountCanView?: boolean
  opportunityCanView?: boolean
  funnelCanView?: boolean
  projectCode?: string | null
  crossDealProjectCode?: string | null
  accountId: string | null
  accountName: string | null
  accountCode: string | null
  funnelAccountId?: string | null
  funnelAccountName?: string | null
  accountOwnerMemberId: string | null
  accountOwnerName: string | null
  funnelName: string | null
  opportunityId: string | null
  opportunityCode: string | null
  opportunityName: string | null
  lineItemCount: number
}

export type QuotationAccountFamilyOption = {
  id: string
  name: string
  code: string | null
  isRoot: boolean
}

export type LineInput = {
  /** Authoritative source row on the Funnel's BOM (`opportunity_products.id`). */
  opportunityProductId: string
  lineId?: string
  /** Optional fields accepted from legacy callers but ignored in favor of BOM values. */
  accountId?: string | null
  productId?: string | null
  projectNatureCode?: string | null
  uom?: string | null
  description?: string
  quantity?: string
  unitPrice?: string
  discountAmount?: string
}

export type QuotationBomItemOption = {
  id: string
  accountId: string | null
  accountName: string | null
  productId: string | null
  productName: string | null
  projectNatureCode: string | null
  description: string
  uom: string | null
  quantity: string
  unitPrice: string
  discountAmount: string
  totalPrice: string
  sortOrder: number
  wonQuoteNumber?: string | null
}

export type QuotationHeaderInput = {
  currency?: string | null
  taxSettingId: string | null
  quoteDate?: string | null
  validUntil: string | null
  notes: string | null
  delivery?: string | null
  paymentTerm?: string | null
  billToAccountId?: string | null
  attentionContactId?: string | null
  headerDiscount?: string | null
  /** Tenant project-nature code (tenant_settings.product_types[].code), editable. */
  projectNatureCode?: string | null
  lines: LineInput[]
}

export type QuotationDetail = {
  projectCode?: string | null
  crossDealProjectCode?: string | null
  quotation: QuotationRow
  lines: QuotationLineRow[]
  opportunityName: string | null
  /** Parent Opportunity container of the quotation's funnel. */
  container: { id: string; name: string } | null
  accountId: string | null
  accountName: string | null
  funnelAccountId?: string | null
  funnelAccountName?: string | null
}

/** One bounded page, filtered and sorted across all visible quotations. */
export async function listQuotationPage(input: ServerTableQuery): Promise<{ rows: QuotationListItem[]; total: number }> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const page = await quotationsList(tx, ctx, normalizeQuotationListQuery(input))
    const links = await recordLinkAccess(tx, ctx, {
      account: page.rows.map((row) => row.accountId),
      opportunity: page.rows.map((row) => row.opportunityId),
      funnel: page.rows.map((row) => row.funnelId),
    })
    return {
      ...page,
      rows: page.rows.map((row) => ({
        ...row,
        accountCanView: canOpenRecord(links, "account", row.accountId),
        opportunityCanView: canOpenRecord(links, "opportunity", row.opportunityId),
        funnelCanView: canOpenRecord(links, "funnel", row.funnelId),
      })),
    }
  })
}

export async function listQuotationFilterOptions(): Promise<QuotationFilterOptions> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, (tx, ctx) => quotationsFilterOptions(tx, ctx))
}

export async function getQuotation(id: string): Promise<QuotationDetail | null> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, (tx, ctx) => quotationsGet(tx, ctx, id))
}

export type QuotationDocument = {
  quotation: QuotationRow
  /** Selected tax setting for draft labels; sent quotes retain their rate snapshot. */
  taxSetting: { name: string; ratePercent: string } | null
  lines: Array<QuotationLineRow & { sku: null; accountName?: string | null; accountCode?: string | null }>
  entityName: string
  entityCode: string | null
  entitySlug: string
  projectName: string
  preparedBy: { name: string; email: string | null } | null
  /** Seller-entity identifier retained for preview compatibility. */
  pdfTemplateKey: string | null
  /** Optional account-level template override, resolved before entity identity. */
  accountQuotationTemplateCode: string | null
  /** Final active template selected for this quotation. */
  resolvedTemplateCode: string
  /** Registry entry used by the external HTML renderer, when configured. */
  quotationTemplate: QuotationTemplateSpec | null
  /** Company profile from Settings — the sender block, bank details, footer. */
  company: {
    legalName: string | null
    address: string | null
    registrationNo: string | null
    sstRegistrationNo: string | null
    phone: string | null
    email: string | null
    website: string | null
    bankDetails: string | null
    quoteFooter: string | null
    hasLogo: boolean
    /** Opaque cache-busting token for the tenant logo. */
    logoVersion?: string
  }
  account: {
    name: string
    code: string | null
    phone: string | null
    address: {
      line1?: string | null
      line2?: string | null
      city?: string | null
      state?: string | null
      postcode?: string | null
      country?: string | null
    } | null
  } | null
  contact: { name: string; email: string | null; phone: string | null } | null
}

/**
 * Everything needed to render the printable quotation document: the quote +
 * lines, the billing account (name/address/phone) and its primary contact, and
 * the tenant/entity name for the letterhead.
 */
export async function getQuotationDocument(
  id: string
): Promise<QuotationDocument | null> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    const [row] = await tx
      .select({
        q: quotations,
        oppOwner: funnels.ownerMemberId,
        accountId: funnels.accountId,
        projectName: funnels.name,
        preparedByName: user.name,
        preparedByEmail: user.email,
      })
      .from(quotations)
      .leftJoin(funnels, eq(quotations.funnelId, funnels.id))
      .leftJoin(member, eq(funnels.ownerMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .where(and(eq(quotations.id, id), isNull(quotations.deletedAt)))
      .limit(1)
    if (!row) return null
    if (!ownsOrManages(visible, row.oppOwner)) return null

    const [taxSetting] = row.q.taxSettingId
      ? await tx
          .select({ name: taxSettings.name, ratePercent: taxSettings.ratePercent })
          .from(taxSettings)
          .where(
            and(
              eq(taxSettings.id, row.q.taxSettingId),
              eq(taxSettings.tenantId, ctx.tenantId)
            )
          )
          .limit(1)
      : []

    const lineAccount = alias(accounts, "line_account")
    const lines = await tx
      .select({
        line: quotationLineItems,
        accountName: lineAccount.name,
        accountCode: lineAccount.code,
      })
      .from(quotationLineItems)
      .leftJoin(lineAccount, eq(quotationLineItems.accountId, lineAccount.id))
      .where(eq(quotationLineItems.quotationId, id))
      .orderBy(asc(quotationLineItems.sortOrder))
      .then((rows) =>
        rows.map(({ line, accountName, accountCode }) => ({
          ...line,
          accountName: accountName ?? null,
          accountCode: accountCode ?? null,
          sku: null as null,
        }))
      )

    let account: QuotationDocument["account"] = null
    let contact: QuotationDocument["contact"] = null
    let accountQuotationTemplateCode: string | null = null
    const documentAccountId = resolveQuotationBillingAccount(row.accountId, row.q.billToAccountId)
    if (documentAccountId) {
      const [accountWithType] = await tx
        .select({
          name: accounts.name,
          code: accounts.code,
          phone: accounts.phone,
          billingAddress: accounts.billingAddress,
          accountType: accounts.accountType,
          endUserAccountId: accounts.endUserAccountId,
          quotationTemplateCode: accounts.quotationTemplateCode,
        })
        .from(accounts)
        .where(and(eq(accounts.id, documentAccountId), eq(accounts.tenantId, ctx.tenantId)))
        .limit(1)

      const attentionAccountId =
        !row.q.billToAccountId && accountWithType?.accountType === "reseller" &&
        accountWithType?.endUserAccountId
          ? accountWithType.endUserAccountId
          : documentAccountId

      if (accountWithType) {
        accountQuotationTemplateCode = accountWithType.quotationTemplateCode
        account = {
          name: accountWithType.name,
          code: accountWithType.code,
          phone: accountWithType.phone,
          address:
            (accountWithType.billingAddress as NonNullable<
              QuotationDocument["account"]
            >["address"]) ?? null,
        }
      }

      const [savedContact] = row.q.attentionContactId && !row.q.billingSnapshot
        ? await tx
            .select({
              accountId: persons.accountId,
              firstName: persons.firstName,
              lastName: persons.lastName,
              email: persons.email,
              phone: persons.phone,
            })
            .from(persons)
            .where(
              and(
                eq(persons.id, row.q.attentionContactId),
                eq(persons.tenantId, ctx.tenantId),
                isNull(persons.deletedAt)
              )
            )
            .limit(1)
        : []
      if (savedContact) {
        let belongsToRecipient = true
        try {
          assertAttentionContactBelongsToAccount(
            savedContact.accountId,
            attentionAccountId,
            row.accountId
          )
        } catch {
          const family = row.accountId
            ? await getAccountFamily(tx, ctx.tenantId, row.accountId)
            : null
          try {
            assertAttentionContactBelongsToAccount(
              savedContact.accountId,
              attentionAccountId,
              row.accountId,
              family?.allAccountIds
            )
          } catch {
            belongsToRecipient = false
          }
        }
        if (belongsToRecipient) {
          contact = {
            name: [savedContact.firstName, savedContact.lastName]
              .filter(Boolean)
              .join(" "),
            email: savedContact.email,
            phone: savedContact.phone,
          }
        }
      }
    }

    if (row.q.billingSnapshot) {
      account = row.q.billingSnapshot.account
      contact = row.q.billingSnapshot.contact
    }

    const [org] = await tx
      .select({ name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, ctx.tenantId))
      .limit(1)

    const [profile] = await tx
      .select({
        legalName: tenantSettings.companyLegalName,
        address: tenantSettings.companyAddress,
        registrationNo: tenantSettings.companyRegistrationNo,
        sstRegistrationNo: tenantSettings.companySstRegistrationNo,
        phone: tenantSettings.companyPhone,
        email: tenantSettings.companyEmail,
        website: tenantSettings.companyWebsite,
        bankDetails: tenantSettings.bankDetails,
        quoteFooter: tenantSettings.quoteFooter,
        logoStorageKey: tenantSettings.logoStorageKey,
        entityCode: tenantSettings.entityCode,
        quotationTemplateCode: tenantSettings.quotationTemplateCode,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)

    const activeTemplateCodes = await listActiveQuotationTemplateCodes(tx, ctx.tenantId)
    const resolvedTemplateCode = resolveQuotationPdfTemplate({
      accountTemplateCode: accountQuotationTemplateCode,
      rawTemplateCode: profile?.quotationTemplateCode ?? null,
      legacyKey: profile?.entityCode ?? org?.slug ?? null,
      entityCode: profile?.entityCode ?? null,
      entitySlug: org?.slug ?? null,
      entityName: org?.name ?? null,
      allowedCodes: activeTemplateCodes,
    })
    const quotationTemplate = await getActiveQuotationTemplateByCode(
      tx,
      ctx.tenantId,
      resolvedTemplateCode
    )

    return {
      quotation: row.q,
      taxSetting: taxSetting ?? null,
      lines,
      entityName: org?.name ?? "Quotation",
      entityCode: profile?.entityCode ?? null,
      entitySlug: org?.slug ?? "",
      projectName: row.projectName ?? "",
      preparedBy:
        row.preparedByName || row.preparedByEmail
          ? { name: row.preparedByName ?? "", email: row.preparedByEmail }
          : null,
      pdfTemplateKey: profile?.entityCode ?? org?.slug ?? null,
      accountQuotationTemplateCode,
      resolvedTemplateCode,
      quotationTemplate,
      company: {
        legalName: profile?.legalName ?? null,
        address: profile?.address ?? null,
        registrationNo: profile?.registrationNo ?? null,
        sstRegistrationNo: profile?.sstRegistrationNo ?? null,
        phone: profile?.phone ?? null,
        email: profile?.email ?? null,
        website: profile?.website ?? null,
        bankDetails: profile?.bankDetails ?? null,
        quoteFooter: profile?.quoteFooter ?? null,
        hasLogo: !!profile?.logoStorageKey,
        logoVersion: profile?.logoStorageKey?.split("/").pop() ?? "",
      },
      account,
      contact,
    }
  })
}

/**
 * The delivery project created from this quotation, if any.
 * Used on the detail page to cross-link to /projects/<id>.
 */
export async function getProjectForQuotation(
  _quotationId: string
): Promise<{ id: string; projectCode: string; name: string } | null> {
  return null
}

/** Open funnels for the "new quotation" picker. */
export async function listOpportunityOptions(): Promise<
  { id: string; name: string; currency: string }[]
> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const visible = await visibleMemberIds(tx, ctx)
    return tx
      .select({ id: funnels.id, name: funnels.name, currency: funnels.currency })
      .from(funnels)
      .where(
        and(
          isNull(funnels.deletedAt),
          ownerScope(funnels.ownerMemberId, visible)
        )
      )
      .orderBy(asc(funnels.name))
  })
}

export type TaxOption = {
  id: string
  name: string
  ratePercent: string
  isDefault: boolean
}

export type QuotationContactOption = {
  id: string
  name: string
  email: string | null
  phone: string | null
  isPrimary: boolean
  accountId?: string
  companyName?: string
}

/**
 * Tax settings + tenant tax-inclusive flag needed to render and live-preview a
 * quotation create form. Fetched on demand by the embeddable create dialog so
 * it can stand alone wherever it is triggered.
 */
function deriveAccountFamilyFromRows(
  rows: Array<{ id: string; name: string; code: string | null; parentAccountId: string | null }>,
  funnelAccountId: string
): QuotationAccountFamilyOption[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const childrenByParent = new Map<string, typeof rows>()
  for (const r of rows) {
    if (r.parentAccountId) {
      const list = childrenByParent.get(r.parentAccountId)
      if (list) list.push(r)
      else childrenByParent.set(r.parentAccountId, [r])
    }
  }
  let cursor = byId.get(funnelAccountId)
  if (!cursor) return []
  const seenUp = new Set([cursor.id])
  while (cursor.parentAccountId) {
    const parent = byId.get(cursor.parentAccountId)
    if (!parent || seenUp.has(parent.id)) break
    seenUp.add(parent.id)
    cursor = parent
  }
  const result: QuotationAccountFamilyOption[] = [
    { id: cursor.id, name: cursor.name, code: cursor.code, isRoot: true },
  ]
  const seenDown = new Set([cursor.id])
  const queue = [...(childrenByParent.get(cursor.id) ?? [])]
  while (queue.length > 0) {
    const next = queue.shift()!
    if (seenDown.has(next.id)) continue
    seenDown.add(next.id)
    result.push({ id: next.id, name: next.name, code: next.code, isRoot: false })
    for (const child of childrenByParent.get(next.id) ?? []) {
      if (!seenDown.has(child.id)) queue.push(child)
    }
  }
  return result
}

export async function getQuotationFormMeta(funnelId?: string | null, billToAccountId?: string | null, quotationId?: string | null): Promise<{
  taxOptions: TaxOption[]
  taxInclusive: boolean
  projectNatures: { code: string; name: string }[]
  products: ProductOption[]
  bomItems: QuotationBomItemOption[]
  funnelCurrency: string | null
  /** Prefill for "Valid until" (today + tenant quote_valid_days), or null. */
  defaultValidUntil: string | null
  currencies: string[]
  billToAccounts: { id: string; name: string }[]
  accountFamily: QuotationAccountFamilyOption[]
  billingAccount: QuotationBillingSnapshot["account"] | null
  contacts: QuotationContactOption[]
  defaultAttentionContactId: string | null
  quoteDefaults: {
    notes: string | null
    delivery: string | null
    paymentTerm: string | null
  }
}> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    const taxOptions = await tx
      .select({
        id: taxSettings.id,
        name: taxSettings.name,
        ratePercent: taxSettings.ratePercent,
        isDefault: taxSettings.isDefault,
      })
      .from(taxSettings)
      .where(eq(taxSettings.isActive, true))
      .orderBy(asc(taxSettings.name))
    const taxInclusive = await loadTaxInclusive(tx, ctx.tenantId)
    const [settings] = await tx
      .select({
        projectNatures: tenantSettings.projectNatures,
        quoteValidDays: tenantSettings.quoteValidDays,
        currencies: tenantSettings.currencies,
        quoteDefaultNotes: tenantSettings.quoteDefaultNotes,
        quoteDefaultDelivery: tenantSettings.quoteDefaultDelivery,
        quoteDefaultPaymentTerm: tenantSettings.quoteDefaultPaymentTerm,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)
    let defaultValidUntil: string | null = null
    if (settings?.quoteValidDays) {
      const d = new Date()
      d.setDate(d.getDate() + settings.quoteValidDays)
      defaultValidUntil = toDateString(d)
    }
    const productOptions = await tx
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
        standardPrice: products.standardPrice,
        currency: products.currency,
        uom: products.uom,
      })
      .from(products)
      .where(and(eq(products.isActive, true), isNull(products.deletedAt)))
      .orderBy(asc(products.name))
    let contacts: QuotationContactOption[] = []
    let attentionDefaultAccountId: string | null = null
    let billToAccounts: { id: string; name: string }[] = []
    let accountFamily: QuotationAccountFamilyOption[] = []
    let billingAccount: QuotationBillingSnapshot["account"] | null = null
    let bomItems: QuotationBomItemOption[] = []
    let funnelCurrency: string | null = null
    if (funnelId) {
      const visible = await visibleMemberIds(tx, ctx)
      const [funnel] = await tx
        .select({ ownerMemberId: funnels.ownerMemberId, accountId: funnels.accountId, currency: funnels.currency })
        .from(funnels)
        .where(
          and(
            eq(funnels.id, funnelId),
            eq(funnels.tenantId, ctx.tenantId),
            isNull(funnels.deletedAt)
          )
        )
        .limit(1)
      if (!funnel || (!canAccessAnyQuotation(ctx) && !ownsOrManages(visible, funnel.ownerMemberId))) {
        throw new Error("Funnel not found")
      }
      funnelCurrency = funnel.currency
      const rawBom = await tx
        .select({
          id: opportunityProducts.id,
          accountId: opportunityProducts.accountId,
          accountName: accounts.name,
          productId: opportunityProducts.productId,
          productName: products.name,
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
        .where(and(eq(opportunityProducts.tenantId, ctx.tenantId), eq(opportunityProducts.funnelId, funnelId)))
        .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.createdAt))
      const wonByBomId = new Map<string, string>()
      if (rawBom.length > 0) {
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
      bomItems = rawBom.map((r) => {
        const net = Math.max(0, Math.round((Number(r.quantity) * Number(r.unitPrice) - Number(r.discount ?? 0)) * 100))
        return {
          id: r.id,
          accountId: r.accountId ?? null,
          accountName: r.accountName ?? null,
          productId: r.productId ?? null,
          productName: r.productName ?? null,
          projectNatureCode: r.projectNatureCode ?? null,
          description: r.description?.trim() || r.productName || "Untitled item",
          uom: r.uom ?? null,
          quantity: r.quantity,
          unitPrice: r.unitPrice,
          discountAmount: r.discount ?? "0",
          totalPrice: r.totalPrice ?? (net / 100).toFixed(2),
          sortOrder: r.sortOrder,
          wonQuoteNumber: wonByBomId.get(r.id) ?? null,
        }
      })
      let existingBillToAccountId: string | null = null
      if (quotationId) {
        const [quote] = await tx.select({ billToAccountId: quotations.billToAccountId })
          .from(quotations).where(and(eq(quotations.id, quotationId), eq(quotations.funnelId, funnelId),
            eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt))).limit(1)
        if (!quote) throw new Error("Quotation not found")
        existingBillToAccountId = quote.billToAccountId
      }
      const available = await tx.select({ id: accounts.id, name: accounts.name, parentAccountId: accounts.parentAccountId,
        accountType: accounts.accountType, ownerMemberId: accounts.ownerMemberId, code: accounts.code, phone: accounts.phone, address: accounts.billingAddress })
        .from(accounts).where(and(eq(accounts.tenantId, ctx.tenantId), isNull(accounts.deletedAt)))
        .orderBy(asc(accounts.name))
      accountFamily = deriveAccountFamilyFromRows(available, funnel.accountId)
      const familyIds = new Set(accountFamily.map((m) => m.id))
      const billToMap = new Map<string, { id: string; name: string }>()
      for (const memberAcc of accountFamily) {
        billToMap.set(memberAcc.id, {
          id: memberAcc.id,
          name: memberAcc.code ? `${memberAcc.name} (${memberAcc.code})` : memberAcc.name,
        })
      }
      for (const account of available) {
        if (billToMap.has(account.id)) continue
        if (account.id === funnel.accountId || canSelectBillToAccount(account, visible, existingBillToAccountId)) {
          billToMap.set(account.id, { id: account.id, name: account.name })
        }
      }
      if (existingBillToAccountId && !billToMap.has(existingBillToAccountId)) {
        const [archived] = await tx
          .select({
            id: accounts.id,
            name: accounts.name,
            code: accounts.code,
            phone: accounts.phone,
            address: accounts.billingAddress,
          })
          .from(accounts)
          .where(and(eq(accounts.id, existingBillToAccountId), eq(accounts.tenantId, ctx.tenantId)))
          .limit(1)
        if (archived) {
          billToMap.set(archived.id, { id: archived.id, name: `${archived.name} (Archived)` })
          available.push({
            id: archived.id,
            name: `${archived.name} (Archived)`,
            parentAccountId: null,
            accountType: null,
            ownerMemberId: null,
            code: archived.code,
            phone: archived.phone,
            address: archived.address,
          })
        }
      }
      billToAccounts = [...billToMap.values()]
      let recipientAccountId = resolveQuotationBillingAccount(funnel.accountId, billToAccountId)
      if (recipientAccountId && !billToMap.has(recipientAccountId)) {
        recipientAccountId = funnel.accountId
      }
      attentionDefaultAccountId = recipientAccountId
      const selectedAccount = available.find(account => account.id === recipientAccountId)
      if (selectedAccount) billingAccount = { name: selectedAccount.name, code: selectedAccount.code, phone: selectedAccount.phone, address: selectedAccount.address as QuotationBillingSnapshot["account"]["address"] }
      if (recipientAccountId) {
        contacts = await tx
          .select({
            id: persons.id,
            accountId: persons.accountId,
            firstName: persons.firstName,
            lastName: persons.lastName,
            email: persons.email,
            phone: persons.phone,
            isPrimary: persons.isPrimary,
          })
          .from(persons)
          .where(
            and(
              eq(persons.tenantId, ctx.tenantId),
              inArray(persons.accountId, [...new Set([recipientAccountId, funnel.accountId, ...familyIds].filter((id): id is string => !!id))]),
              isNull(persons.deletedAt)
            )
          )
          .orderBy(desc(persons.isPrimary), asc(persons.firstName), asc(persons.lastName))
          .then((rows) =>
            rows.map((row) => ({
              id: row.id,
              name: [row.firstName, row.lastName].filter(Boolean).join(" "),
              accountId: row.accountId ?? undefined,
              companyName: available.find(account => account.id === row.accountId)?.name,
              email: row.email,
              phone: row.phone,
              isPrimary: row.isPrimary,
            }))
          )
      }
    }
    return {
      taxOptions,
      taxInclusive,
      projectNatures: settings?.projectNatures ?? [],
      products: productOptions,
      bomItems,
      funnelCurrency,
      defaultValidUntil,
      currencies: settings?.currencies?.length ? settings.currencies : DEFAULT_CURRENCIES,
      billToAccounts,
      accountFamily,
      billingAccount,
      contacts,
      defaultAttentionContactId: contacts.find((contact) => contact.isPrimary && contact.accountId === attentionDefaultAccountId)?.id ?? null,
      quoteDefaults: {
        notes: settings?.quoteDefaultNotes ?? null,
        delivery: settings?.quoteDefaultDelivery ?? null,
        paymentTerm: settings?.quoteDefaultPaymentTerm ?? null,
      },
    }
  })
}

async function resolveTaxRate(
  tx: Tx,
  taxSettingId: string | null
): Promise<string | null> {
  if (!taxSettingId) return null
  const [tax] = await tx
    .select({ ratePercent: taxSettings.ratePercent })
    .from(taxSettings)
    .where(eq(taxSettings.id, taxSettingId))
    .limit(1)
  return tax?.ratePercent ?? null
}

async function loadTaxInclusive(
  tx: Tx,
  tenantId: string
): Promise<boolean> {
  const [settings] = await tx
    .select({ taxInclusive: tenantSettings.taxInclusive })
    .from(tenantSettings)
    .where(eq(tenantSettings.organizationId, tenantId))
    .limit(1)
  return settings?.taxInclusive ?? false
}

async function resolveAuthoritativeBomLines(
  tx: Tx,
  tenantId: string,
  funnelId: string,
  requestedIds: string[]
): Promise<AuthoritativeBomLine[]> {
  const bomRows = await tx
    .select({
      id: opportunityProducts.id,
      accountId: opportunityProducts.accountId,
      productId: opportunityProducts.productId,
      projectNatureCode: opportunityProducts.projectNatureCode,
      uom: opportunityProducts.uom,
      description: opportunityProducts.description,
      productName: products.name,
      quantity: opportunityProducts.quantity,
      unitPrice: opportunityProducts.unitPrice,
      discount: opportunityProducts.discount,
      sortOrder: opportunityProducts.sortOrder,
    })
    .from(opportunityProducts)
    .leftJoin(products, eq(opportunityProducts.productId, products.id))
    .where(and(eq(opportunityProducts.tenantId, tenantId), eq(opportunityProducts.funnelId, funnelId)))
    .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.createdAt))

  if (bomRows.length === 0) {
    throw new Error("Add items to the Funnel's BOM before creating a quotation.")
  }
  const uniqueIds = [...new Set(requestedIds.map((id) => id?.trim()).filter((id): id is string => Boolean(id)))]
  if (uniqueIds.length === 0) {
    throw new Error("Select at least one BOM item for this quotation.")
  }
  if (uniqueIds.length !== requestedIds.length) {
    throw new Error("Duplicate BOM items cannot be added to the same quotation.")
  }
  const byId = new Map(bomRows.map((row) => [row.id, row]))
  const selected: AuthoritativeBomLine[] = []
  for (const id of uniqueIds) {
    const row = byId.get(id)
    if (!row) {
      throw new Error("Selected BOM item does not belong to this Funnel.")
    }
    selected.push({
      opportunityProductId: row.id,
      accountId: row.accountId ?? null,
      productId: row.productId ?? null,
      projectNatureCode: row.projectNatureCode ?? null,
      uom: row.uom ?? null,
      description: row.description?.trim() || row.productName || "Untitled item",
      quantity: row.quantity,
      unitPrice: row.unitPrice,
      discountAmount: row.discount ?? "0",
    })
  }
  return selected
}

async function syncDraftLineDescriptionsToBom(
  tx: Tx,
  tenantId: string,
  input: {
    funnelId: string
    currentQuotationId: string | null
    bomRows: Array<{ opportunityProductId: string | null; description: string }>
    requestedLines?: Array<{ opportunityProductId: string; description?: string }>
  }
): Promise<{
  changed: boolean
  updatedDescriptions: Map<string, string>
  approvedQuoteIdsToSupersede: string[]
}> {
  const updatedDescriptions = new Map<string, string>()
  const approvedQuoteIdsToSupersede: string[] = []
  if (!input.requestedLines?.length) {
    return { changed: false, updatedDescriptions, approvedQuoteIdsToSupersede }
  }
  const currentDescById = new Map<string, string>()
  for (const row of input.bomRows) {
    if (row.opportunityProductId) {
      currentDescById.set(row.opportunityProductId, row.description?.trim() ?? "")
    }
  }
  for (const line of input.requestedLines) {
    if (line.description === undefined) continue
    const nextDesc = line.description.trim()
    if (!nextDesc) {
      throw new Error("Line item description cannot be empty.")
    }
    if (nextDesc.length > QUOTATION_CONTENT_LIMITS.lineDescription) {
      throw new Error(
        `Line item description must be ${QUOTATION_CONTENT_LIMITS.lineDescription.toLocaleString()} characters or fewer.`
      )
    }
    const prevDesc = currentDescById.get(line.opportunityProductId)
    if (prevDesc !== undefined && nextDesc !== prevDesc) {
      updatedDescriptions.set(line.opportunityProductId, nextDesc)
    }
  }
  if (updatedDescriptions.size === 0) {
    return { changed: false, updatedDescriptions, approvedQuoteIdsToSupersede }
  }

  const changedBomIds = [...updatedDescriptions.keys()]
  const [wonRef] = await tx.execute<{ id: string }>(sql`
    select l.id from quotation_line_items l
    join quotations q on q.id = l.quotation_id and q.tenant_id = l.tenant_id
    where l.tenant_id = ${tenantId}
      and l.opportunity_product_id in (${sql.join(changedBomIds.map((id) => sql`${id}`), sql`, `)})
      and q.deleted_at is null
      and q.status = 'won'
    limit 1
  `)
  if (wonRef) {
    throw new Error(
      "A line item being edited is referenced by an active Won quotation. Add a new BOM line for an Add-on Quote, or Undo Won first."
    )
  }

  for (const [bomId, nextDesc] of updatedDescriptions) {
    await tx
      .update(opportunityProducts)
      .set({ description: nextDesc, updatedAt: new Date() })
      .where(and(eq(opportunityProducts.tenantId, tenantId), eq(opportunityProducts.id, bomId)))
  }

  await tx
    .update(funnels)
    .set({ bomVersion: sql`${funnels.bomVersion} + 1`, updatedAt: new Date() })
    .where(and(eq(funnels.tenantId, tenantId), eq(funnels.id, input.funnelId)))

  const excludeCurrentSql = input.currentQuotationId
    ? sql`and q.id <> ${input.currentQuotationId}`
    : sql``

  // Sync descriptions to other active draft & pending_approval quotations (never approved/won).
  for (const [bomId, nextDesc] of updatedDescriptions) {
    await tx.execute(sql`
      update quotation_line_items l
      set description = ${nextDesc}, updated_at = now()
      from quotations q
      where q.id = l.quotation_id
        and q.tenant_id = l.tenant_id
        and l.tenant_id = ${tenantId}
        and q.funnel_id = ${input.funnelId}
        and q.deleted_at is null
        and q.bom_superseded_at is null
        and q.status in ('draft', 'pending_approval')
        and l.opportunity_product_id = ${bomId}
        ${excludeCurrentSql}
    `)
  }

  // Recall affected pending_approval quotations so managers re-review updated wording.
  await tx.execute(sql`
    update quotations q
    set status = 'draft',
        approver_member_id = null,
        approved_at = null,
        rejection_reason = 'Updated after BOM change — please review and resubmit.',
        updated_at = now()
    where q.tenant_id = ${tenantId}
      and q.funnel_id = ${input.funnelId}
      and q.deleted_at is null
      and q.bom_superseded_at is null
      and q.status = 'pending_approval'
      and exists (
        select 1 from quotation_line_items l
        where l.tenant_id = q.tenant_id
          and l.quotation_id = q.id
          and l.opportunity_product_id in (${sql.join(changedBomIds.map((id) => sql`${id}`), sql`, `)})
      )
  `)

  // Freeze approved quotations: never mutate their lines, only mark superseded.
  const supersededRows = await tx.execute<{ id: string }>(sql`
    update quotations q
    set bom_superseded_at = now(),
        bom_superseded_by_id = ${input.currentQuotationId},
        updated_at = now()
    where q.tenant_id = ${tenantId}
      and q.funnel_id = ${input.funnelId}
      and q.deleted_at is null
      and q.bom_superseded_at is null
      and q.status = 'approved'
      ${excludeCurrentSql}
      and exists (
        select 1 from quotation_line_items l
        where l.tenant_id = q.tenant_id
          and l.quotation_id = q.id
          and l.opportunity_product_id in (${sql.join(changedBomIds.map((id) => sql`${id}`), sql`, `)})
      )
    returning q.id
  `)
  for (const row of supersededRows) {
    approvedQuoteIdsToSupersede.push(row.id)
  }

  return { changed: true, updatedDescriptions, approvedQuoteIdsToSupersede }
}

export async function createQuotation(input: {
  funnelId: string
  currency?: string | null
  taxSettingId: string | null
  quoteDate?: string | null
  validUntil: string | null
  notes?: string | null
  delivery?: string | null
  paymentTerm?: string | null
  billToAccountId?: string | null
  attentionContactId?: string | null
  headerDiscount?: string | null
  /** Optional override; defaults to the funnel's project nature when omitted. */
  projectNatureCode?: string | null
  opportunityProductIds?: string[]
  lines?: LineInput[]
}): Promise<ActionResult<QuotationRow>> {
  return runAction(async () => {
  const row = await withTenant(PERMISSIONS.QUOTATION_CREATE, async (tx, ctx) => {
    const visible = await manageableMemberIds(tx, ctx)
    const [opp] = await tx
      .select({
        id: funnels.id,
        currency: funnels.currency,
        bomVersion: funnels.bomVersion,
        ownerMemberId: funnels.ownerMemberId,
        projectNatureCode: funnels.projectNatureCode,
        accountId: funnels.accountId,
      })
      .from(funnels)
      .where(and(eq(funnels.id, input.funnelId), isNull(funnels.deletedAt)))
      .limit(1)
      .for("update")
    if (!opp) throw new Error("Funnel not found")
    if (!canAccessAnyQuotation(ctx) && !ownsOrManages(visible, opp.ownerMemberId))
      throw new Error("FORBIDDEN")

    const requestedBomIds = input.opportunityProductIds?.length
      ? input.opportunityProductIds
      : (input.lines ?? []).map((l) => l.opportunityProductId)
    const authoritativeLines = await resolveAuthoritativeBomLines(tx, ctx.tenantId, opp.id, requestedBomIds)
    const descSync = await syncDraftLineDescriptionsToBom(tx, ctx.tenantId, {
      funnelId: opp.id,
      currentQuotationId: null,
      bomRows: authoritativeLines,
      requestedLines: input.lines,
    })
    if (descSync.changed) {
      for (const line of authoritativeLines) {
        const updatedDesc = descSync.updatedDescriptions.get(line.opportunityProductId ?? "")
        if (updatedDesc) line.description = updatedDesc
      }
    }

    const projectNatureCode =
      (input.projectNatureCode?.trim() || null) ?? opp.projectNatureCode ?? null

    const ratePercent = await resolveTaxRate(tx, input.taxSettingId)
    const taxInclusive = await loadTaxInclusive(tx, ctx.tenantId)
    assertValidQuotationNumbers({
      headerDiscount: "0",
      lines: authoritativeLines,
      ratePercent: ratePercent ?? 0,
      taxInclusive,
    })
    const totals = computeQuotation({
      lines: authoritativeLines.map((l) => ({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount,
      })),
      ratePercent: ratePercent ?? 0,
      headerDiscount: 0,
      taxInclusive,
    })

    const currency = opp.currency

    const billToAccountId = resolveQuotationBillingAccount(opp.accountId, input.billToAccountId)
    await assertBillToAccount(tx, ctx.tenantId, billToAccountId, visible, opp.accountId)
    const recipientAccountId = billToAccountId

    let attentionContactId: string | null = input.attentionContactId ?? null
    if (input.attentionContactId === undefined && recipientAccountId) {
      const [primary] = await tx
        .select({ id: persons.id })
        .from(persons)
        .where(
          and(
            eq(persons.tenantId, ctx.tenantId),
            eq(persons.accountId, recipientAccountId),
            eq(persons.isPrimary, true),
            isNull(persons.deletedAt)
          )
        )
        .limit(1)
      attentionContactId = primary?.id ?? null
    }
    if (attentionContactId) {
      const [contact] = await tx
        .select({ accountId: persons.accountId })
        .from(persons)
        .where(
          and(
            eq(persons.id, attentionContactId),
            eq(persons.tenantId, ctx.tenantId),
            isNull(persons.deletedAt)
          )
        )
        .limit(1)
      if (!contact) throw new Error("Attention contact not found")
      try {
        assertAttentionContactBelongsToAccount(contact.accountId, recipientAccountId, opp.accountId)
      } catch {
        const family = await getAccountFamily(tx, ctx.tenantId, opp.accountId)
        assertAttentionContactBelongsToAccount(contact.accountId, recipientAccountId, opp.accountId, family?.allAccountIds)
      }
    }

    const [settings] = await tx
      .select({
        quoteDefaultNotes: tenantSettings.quoteDefaultNotes,
        quoteDefaultDelivery: tenantSettings.quoteDefaultDelivery,
        quoteDefaultPaymentTerm: tenantSettings.quoteDefaultPaymentTerm,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)
    const content = resolveQuotationContent(input, {
      notes: settings?.quoteDefaultNotes ?? null,
      delivery: settings?.quoteDefaultDelivery ?? null,
      paymentTerm: settings?.quoteDefaultPaymentTerm ?? null,
    })

    const billingSnapshot = await loadBillingSnapshot(tx, ctx.tenantId, billToAccountId, attentionContactId, opp?.accountId)

    const { quoteNumber, version, seriesKey } = await nextQuoteNumber(tx, ctx, input.funnelId, {
      newSeries: true,
      attentionContactId,
      ...(billToAccountId && billToAccountId !== opp.accountId ? { billToAccountId } : {}),
    })

    const [created] = await tx
      .insert(quotations)
      .values({
        tenantId: ctx.tenantId,
        funnelId: input.funnelId,
        quoteNumber,
        seriesKey,
        version,
        status: "draft",
        bomVersion: opp.bomVersion + (descSync.changed ? 1 : 0),
        currency,
        projectNatureCode,
        taxSettingId: input.taxSettingId,
        taxInclusive,
        subtotal: totals.subtotal.toFixed(2),
        headerDiscount: "0.00",
        discountTotal: totals.discountTotal.toFixed(2),
        taxTotal: totals.taxTotal.toFixed(2),
        total: totals.total.toFixed(2),
        quoteDate: input.quoteDate === undefined ? toDateString() : parseQuotationDate(input.quoteDate),
        validUntil: input.validUntil || null,
        notes: content.notes,
        delivery: content.delivery,
        paymentTerm: content.paymentTerm,
        billToAccountId,
        billingSnapshot,
        attentionContactId,
      })
      .returning()

    await insertLines(tx, ctx.tenantId, created.id, authoritativeLines, totals, input.taxSettingId)

    if (descSync.approvedQuoteIdsToSupersede.length > 0) {
      await tx
        .update(quotations)
        .set({ bomSupersededById: created.id, updatedAt: new Date() })
        .where(
          and(
            eq(quotations.tenantId, ctx.tenantId),
            inArray(quotations.id, descSync.approvedQuoteIdsToSupersede)
          )
        )
    }

    await logActivity(tx, ctx, {
      entityType: "opportunity",
      entityId: input.funnelId,
      type: "system",
      subject: `Quotation ${created.quoteNumber} created`,
    })

    await writeAudit(tx, ctx, {
      action: "quotation.created",
      entityType: "quotation",
      entityId: created.id,
      after: { quoteDate: created.quoteDate, billToAccountId: created.billToAccountId, billingSnapshot: created.billingSnapshot, ...quotationContentAuditSnapshot(created) },
    })
    return { created, funnelId: input.funnelId, bomChanged: descSync.changed }
  })
  revalidatePath("/quotations")
  revalidatePath("/approvals")
  if (row.bomChanged) revalidatePath(`/funnel/${row.funnelId}`)
  return row.created
  })
}

export async function updateQuotation(
  id: string,
  input: QuotationHeaderInput
): Promise<ActionResult<QuotationRow & { lineIds: string[] }>> {
  return runAction(async () => {
  const row = await withTenant(PERMISSIONS.QUOTATION_UPDATE, async (tx, ctx) => {
    // Match billing preparation's Funnel → quotation lock order. Both the net
    // ceiling and stable product sources must be validated against current data.
    await tx.execute(sql`select id from funnels where tenant_id=${ctx.tenantId} and id=(select funnel_id from quotations where id=${id} and tenant_id=${ctx.tenantId} and deleted_at is null) for update`)
    const [existing] = await tx
      .select()
      .from(quotations)
      .where(and(eq(quotations.id, id), isNull(quotations.deletedAt)))
      .limit(1)
      .for("update")
    if (!existing) throw new Error("Quotation not found")
    if (existing.bomSupersededAt != null) {
      throw new Error("A newer revision already exists for the updated BOM. Edit the latest Draft quotation instead.")
    }
    const visible = await manageableMemberIds(tx, ctx)
    const [opp] = await tx
      .select({
        ownerMemberId: funnels.ownerMemberId,
        currency: funnels.currency,
        accountId: funnels.accountId,
        bomVersion: funnels.bomVersion,
      })
      .from(funnels)
      .where(eq(funnels.id, existing.funnelId))
      .limit(1)
    if (!canAccessAnyQuotation(ctx) && !ownsOrManages(visible, opp?.ownerMemberId ?? null))
      throw new Error("FORBIDDEN: not permitted on this quotation")
    await assertNoPendingWonRequest(tx, ctx.tenantId, id)
    const manageAny = ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)
    if (!canEditQuotationAtStatus(existing.status, manageAny))
      throw new Error(quotationEditBlockedMessage(manageAny))
    const resolvedCurrency = opp?.currency ?? existing.currency

    const requestedBomIds = (input.lines ?? []).map((l) => l.opportunityProductId)
    const authoritativeLines = await resolveAuthoritativeBomLines(tx, ctx.tenantId, existing.funnelId, requestedBomIds)
    const descSync = await syncDraftLineDescriptionsToBom(tx, ctx.tenantId, {
      funnelId: existing.funnelId,
      currentQuotationId: id,
      bomRows: authoritativeLines,
      requestedLines: input.lines,
    })
    if (descSync.changed) {
      for (const line of authoritativeLines) {
        const updatedDesc = descSync.updatedDescriptions.get(line.opportunityProductId ?? "")
        if (updatedDesc) line.description = updatedDesc
      }
    }

    const ratePercent = await resolveTaxRate(tx, input.taxSettingId)
    const taxInclusive = await loadTaxInclusive(tx, ctx.tenantId)
    assertValidQuotationNumbers({
      headerDiscount: "0",
      lines: authoritativeLines,
      ratePercent: ratePercent ?? 0,
      taxInclusive,
    })
    const totals = computeQuotation({
      lines: authoritativeLines.map((l) => ({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount,
      })),
      ratePercent: ratePercent ?? 0,
      headerDiscount: 0,
      taxInclusive,
    })

    const billToAccountId = input.billToAccountId === undefined
      ? existing.billToAccountId
      : resolveQuotationBillingAccount(opp?.accountId ?? null, input.billToAccountId)
    const billingChanged = billToAccountId !== existing.billToAccountId
    if (billingChanged) await assertBillToAccount(tx, ctx.tenantId, billToAccountId, visible, opp?.accountId ?? null)
    const attentionContactId = input.attentionContactId === undefined
      ? (billingChanged ? null : existing.attentionContactId) : input.attentionContactId
    if (attentionContactId && (billingChanged || billToAccountId || attentionContactChanged(existing.attentionContactId, attentionContactId))) {
      const [contact] = await tx.select({ accountId: persons.accountId }).from(persons)
        .where(and(eq(persons.id, attentionContactId), eq(persons.tenantId, ctx.tenantId), isNull(persons.deletedAt))).limit(1)
      if (!contact) throw new Error("Attention contact not found")
      const recipientId = resolveQuotationBillingAccount(opp?.accountId ?? null, billToAccountId)
      try {
        assertAttentionContactBelongsToAccount(contact.accountId, recipientId, opp?.accountId)
      } catch {
        const family = opp?.accountId ? await getAccountFamily(tx, ctx.tenantId, opp.accountId) : null
        assertAttentionContactBelongsToAccount(contact.accountId, recipientId, opp?.accountId, family?.allAccountIds)
      }
    }
    const billingSnapshot = billToAccountId
      ? await loadBillingSnapshot(tx, ctx.tenantId, billToAccountId, attentionContactId, opp?.accountId)
      : existing.billingSnapshot
    const content = resolveQuotationContent(input, {
      notes: existing.notes,
      delivery: existing.delivery,
      paymentTerm: existing.paymentTerm,
    })

    const [updated] = await tx
      .update(quotations)
      .set({
        currency: resolvedCurrency,
        bomVersion: (opp?.bomVersion ?? existing.bomVersion) + (descSync.changed ? 1 : 0),
        taxSettingId: input.taxSettingId,
        projectNatureCode: input.projectNatureCode?.trim() || null,
        subtotal: totals.subtotal.toFixed(2),
        headerDiscount: "0.00",
        discountTotal: totals.discountTotal.toFixed(2),
        taxTotal: totals.taxTotal.toFixed(2),
        total: totals.total.toFixed(2),
        quoteDate: input.quoteDate === undefined ? undefined : parseQuotationDate(input.quoteDate),
        validUntil: input.validUntil || null,
        notes: content.notes,
        delivery: content.delivery,
        paymentTerm: content.paymentTerm,
        billToAccountId,
        billingSnapshot,
        attentionContactId,
        ...(existing.status === "approved" ? { taxRateSnapshot: ratePercent, taxInclusive } : {}),
        updatedAt: new Date(),
      })
      .where(eq(quotations.id, id))
      .returning()

    const lineIds = await updateQuotationLines(tx, ctx.tenantId, id, authoritativeLines, totals, input.taxSettingId, {
      previousNetCents: Math.round((Number(existing.subtotal ?? 0) - Number(existing.discountTotal ?? 0)) * 100),
    })

    await writeAudit(tx, ctx, {
      action: "quotation.updated",
      entityType: "quotation",
      entityId: id,
      before: { quoteDate: existing.quoteDate, billToAccountId: existing.billToAccountId, billingSnapshot: existing.billingSnapshot, ...quotationContentAuditSnapshot({
        attentionContactId: existing.attentionContactId,
        notes: existing.notes,
        delivery: existing.delivery,
        paymentTerm: existing.paymentTerm,
      }) },
      after: { quoteDate: updated.quoteDate, billToAccountId, billingSnapshot, ...quotationContentAuditSnapshot({
        attentionContactId,
        notes: content.notes,
        delivery: content.delivery,
        paymentTerm: content.paymentTerm,
      }) },
    })
    return { ...updated, lineIds, funnelId: existing.funnelId, bomChanged: descSync.changed }
  })
  revalidatePath("/quotations")
  revalidatePath("/approvals")
  revalidatePath(`/quotations/${id}`)
  revalidatePath(`/quotations/${id}/preview`)
  if (row.bomChanged) revalidatePath(`/funnel/${row.funnelId}`)
  return { ...row, lineIds: row.lineIds }
  })
}

async function getLockedQuotation(tx: Tx, id: string): Promise<QuotationRow> {
  const [quotation] = await tx
    .select()
    .from(quotations)
    .where(and(eq(quotations.id, id), isNull(quotations.deletedAt)))
    .limit(1)
    .for("update")
  if (!quotation) throw new Error("Quotation not found")
  return quotation
}


/** Owner, Admin and Sales Admin work on any quotation (JIE-114). */
function canAccessAnyQuotation(ctx: Parameters<typeof canManageAllRecords>[0]): boolean {
  return canManageAllRecords(ctx) || ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)
}

async function assertQuotationAccess(
  tx: Tx,
  ctx: Parameters<typeof visibleMemberIds>[1],
  quotation: QuotationRow
): Promise<string | null> {
  const visible = await manageableMemberIds(tx, ctx)
  const [funnel] = await tx
    .select({ ownerMemberId: funnels.ownerMemberId })
    .from(funnels)
    .where(eq(funnels.id, quotation.funnelId))
    .limit(1)
  if (!canAccessAnyQuotation(ctx) && !ownsOrManages(visible, funnel?.ownerMemberId ?? null)) {
    throw new Error("FORBIDDEN: not permitted on this quotation")
  }
  return funnel?.ownerMemberId ?? null
}

async function isQuotationApprover(tx: Tx, ctx: Parameters<typeof visibleMemberIds>[1], quotation: QuotationRow) {
  const ownerId = await assertQuotationAccess(tx, ctx, quotation)
  const [submission] = await tx.execute<{ memberId: string | null; userId: string | null }>(sql`
    SELECT actor_member_id AS "memberId", actor_user_id AS "userId" FROM audit_log
    WHERE tenant_id = ${ctx.tenantId} AND entity_type = 'quotation'
      AND entity_id = ${quotation.id} AND action = 'quotation.submitted_for_approval'
      AND outcome = 'success' ORDER BY created_at DESC, id DESC LIMIT 1
  `)
  const requesterId = submission?.memberId ?? ownerId
  if ((ctx.memberId && requesterId === ctx.memberId) || submission?.userId === ctx.userId) return false
  if (ctx.isSuperadmin) return true
  if (!requesterId || !ctx.memberId || !ctx.can(PERMISSIONS.QUOTATION_APPROVE)) return false
  if (canManageAllRecords(ctx)) return true
  return await findManagerApprover(tx, requesterId, PERMISSIONS.QUOTATION_APPROVE) === ctx.memberId
}

async function assertQuotationApprover(tx: Tx, ctx: Parameters<typeof visibleMemberIds>[1], quotation: QuotationRow) {
  if (!await isQuotationApprover(tx, ctx, quotation)) {
    throw new Error("Only the requester's eligible reporting manager can approve or reject this quotation.")
  }
}

/** Used by the page as well as enforced independently by the mutation actions. */
export async function canApproveQuotation(id: string): Promise<boolean> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    if (!ctx.can(PERMISSIONS.QUOTATION_APPROVE)) return false
    const [quotation] = await tx.select().from(quotations).where(and(eq(quotations.id, id), isNull(quotations.deletedAt))).limit(1)
    if (!quotation || quotation.status !== "pending_approval") return false
    return isQuotationApprover(tx, ctx, quotation)
  })
}

export async function canDirectlyApproveQuotation(): Promise<boolean> {
  return withTenant(PERMISSIONS.QUOTATION_VIEW, async (tx, ctx) => {
    if (!ctx.can(PERMISSIONS.QUOTATION_UPDATE)) return false
    if (ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)) return true
    try { return (await resolveApprovalRoute(tx, ctx, PERMISSIONS.QUOTATION_APPROVE)).direct }
    catch { return false }
  })
}

/**
 * Clone a historical quotation into a new editable Draft. The source lookup
 * intentionally does not filter soft-deleted rows: a deleted quotation is
 * still tenant-owned history and may be revised by a user who can see it.
 */
function asQuotationStatus(status: QuotationRow["status"]): QuotationStatus {
  return status === "sent" ? "approved" : status
}

export async function createQuotationRevision(sourceQuotationId: string): Promise<ActionResult<{ id: string; quoteNumber: string; attentionNeedsSelection?: boolean }>> {
  return createQuotationCopy(sourceQuotationId, "revision")
}

export async function duplicateQuotation(sourceQuotationId: string, destination?: {
  funnelId: string; billToAccountId?: string | null; attentionContactId?: string | null
}): Promise<ActionResult<{ id: string; quoteNumber: string; attentionNeedsSelection?: boolean }>> {
  return createQuotationCopy(sourceQuotationId, "duplicate", destination)
}

async function createQuotationCopy(
  sourceQuotationId: string,
  mode: "revision" | "duplicate",
  destination?: {funnelId: string; billToAccountId?: string | null; attentionContactId?: string | null}
): Promise<ActionResult<{ id: string; quoteNumber: string; attentionNeedsSelection?: boolean }>> {
  return runAction(async () => {
    let sourceFunnelId: string | null = null
    const result = await withTenant(PERMISSIONS.QUOTATION_CREATE, async (tx, ctx) => {
      const [source] = await tx
        .select()
        .from(quotations)
        .where(
          and(
            eq(quotations.id, sourceQuotationId),
            eq(quotations.tenantId, ctx.tenantId)
          )
        )
        .limit(1)
        .for("update")
      if (!source) throw new Error("Quotation not found")
      if (mode === "duplicate" && source.deletedAt) {
        throw new Error("Deleted quotations cannot be duplicated")
      }
      if (mode === "revision" && !canCreateQuotationRevision(asQuotationStatus(source.status), source.deletedAt)) {
        throw new Error("Only eligible non-draft quotations can be revised")
      }
      sourceFunnelId = source.funnelId

      await assertQuotationAccess(tx, ctx, source)

      const sourceLines = await tx
        .select()
        .from(quotationLineItems)
        .where(eq(quotationLineItems.quotationId, source.id))
        .orderBy(asc(quotationLineItems.sortOrder))

      const destinationFunnelId = mode === "duplicate" ? destination?.funnelId ?? source.funnelId : source.funnelId
      const [funnel] = await tx
        .select({ accountId: funnels.accountId, ownerMemberId: funnels.ownerMemberId, currency: funnels.currency, bomVersion: funnels.bomVersion })
        .from(funnels)
        .where(and(eq(funnels.id, destinationFunnelId), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt)))
        .limit(1)
        .for("update")
      if (!funnel) throw new Error("Destination funnel not found")
      const crossFunnel = destinationFunnelId !== source.funnelId
      const visible = await manageableMemberIds(tx, ctx)
      if (crossFunnel && !canAccessAnyQuotation(ctx) && !ownsOrManages(visible, funnel.ownerMemberId)) {
        throw new Error("FORBIDDEN: not permitted on destination funnel")
      }
      if (crossFunnel && funnel.currency !== source.currency) throw new Error("Choose a funnel with the same currency as the quotation.")

      const destBomRows = await tx
        .select({
          id: opportunityProducts.id,
          accountId: opportunityProducts.accountId,
          productId: opportunityProducts.productId,
          projectNatureCode: opportunityProducts.projectNatureCode,
          uom: opportunityProducts.uom,
          description: opportunityProducts.description,
          productName: products.name,
          quantity: opportunityProducts.quantity,
          unitPrice: opportunityProducts.unitPrice,
          discount: opportunityProducts.discount,
          sortOrder: opportunityProducts.sortOrder,
        })
        .from(opportunityProducts)
        .leftJoin(products, eq(opportunityProducts.productId, products.id))
        .where(and(eq(opportunityProducts.tenantId, ctx.tenantId), eq(opportunityProducts.funnelId, destinationFunnelId)))
        .orderBy(asc(opportunityProducts.sortOrder), asc(opportunityProducts.createdAt))
      if (destBomRows.length === 0) {
        throw new Error(
          crossFunnel
            ? "Add items to the destination Funnel's BOM before duplicating this quotation."
            : "Add items to the Funnel's BOM before creating a revision."
        )
      }
      const prevBomIds = new Set(sourceLines.map((l) => l.opportunityProductId).filter((v): v is string => Boolean(v)))
      const matchedBomRows =
        !crossFunnel && prevBomIds.size > 0
          ? destBomRows.filter((r) => prevBomIds.has(r.id))
          : destBomRows
      const chosenBomRows = matchedBomRows.length > 0 ? matchedBomRows : destBomRows
      const authoritativeLines: AuthoritativeBomLine[] = chosenBomRows.map((row) => ({
        opportunityProductId: row.id,
        accountId: row.accountId ?? null,
        productId: row.productId ?? null,
        projectNatureCode: row.projectNatureCode ?? null,
        uom: row.uom ?? null,
        description: row.description?.trim() || row.productName || "Untitled item",
        quantity: row.quantity,
        unitPrice: row.unitPrice,
        discountAmount: row.discount ?? "0",
      }))
      const copyRatePercent = source.taxRateSnapshot ?? (await resolveTaxRate(tx, source.taxSettingId)) ?? "0"
      const copyTotals = computeQuotation({
        lines: authoritativeLines.map((l) => ({
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountAmount: l.discountAmount,
        })),
        ratePercent: copyRatePercent,
        headerDiscount: 0,
        taxInclusive: source.taxInclusive,
      })
      const billToAccountId = destination?.billToAccountId === undefined ? source.billToAccountId : destination.billToAccountId
      const recipientAccountId = resolveQuotationBillingAccount(funnel.accountId, billToAccountId)
      if (destination) await assertBillToAccount(tx, ctx.tenantId, recipientAccountId, visible, funnel.accountId)
      if (recipientAccountId) {
        const [account] = await tx
          .select({
            id: accounts.id,
          })
          .from(accounts)
          .where(
            and(
              eq(accounts.id, recipientAccountId),
              eq(accounts.tenantId, ctx.tenantId),
              isNull(accounts.deletedAt)
            )
          )
          .limit(1)
        if (!account) throw new Error("Recipient account not found")
        // A reseller's default end user does not override the quote's Bill To.
        // Without an explicit Bill To, the funnel account remains the recipient.
      }

      let attentionContactId = destination?.attentionContactId === undefined ? source.attentionContactId : destination.attentionContactId
      if (attentionContactId) {
        const [contact] = await tx
          .select({ accountId: persons.accountId })
          .from(persons)
          .where(
            and(
              eq(persons.id, attentionContactId),
              eq(persons.tenantId, ctx.tenantId),
              isNull(persons.deletedAt)
            )
          )
          .limit(1)
        // Recover old inconsistent links into an editable draft; never infer Bill To
        // from a contact or carry a mismatched recipient snapshot into the copy.
        if (!contact || !contact.accountId) {
          attentionContactId = null
        } else if (contact.accountId !== recipientAccountId && contact.accountId !== funnel.accountId) {
          const family = await getAccountFamily(tx, ctx.tenantId, funnel.accountId)
          if (!family?.allAccountIds.includes(contact.accountId)) attentionContactId = null
        }
      }

      const attentionNeedsSelection = !!source.attentionContactId && !attentionContactId
      const billingSnapshot = destination
        ? await loadBillingSnapshot(tx, ctx.tenantId, recipientAccountId, attentionContactId, funnel.accountId)
        : attentionNeedsSelection && source.billingSnapshot ? {...source.billingSnapshot, contact: null} : source.billingSnapshot
      const { quoteNumber, version, seriesKey } = await nextQuoteNumber(
        tx,
        ctx,
        destinationFunnelId,
        mode === "duplicate"
          ? {
              newSeries: true,
              attentionContactId,
              ...(recipientAccountId && recipientAccountId !== funnel.accountId
                ? { billToAccountId: recipientAccountId }
                : {}),
            }
          : { sourceQuoteNumber: source.quoteNumber, sourceSeriesKey: source.seriesKey }
      )
      const [created] = await tx
        .insert(quotations)
        .values({
          tenantId: ctx.tenantId,
          funnelId: destinationFunnelId,
          revisionOfId: mode === "revision" ? source.id : null,
          quoteNumber,
          seriesKey,
          version,
          status: "draft",
          bomVersion: funnel.bomVersion,
          currency: funnel.currency,
          projectNatureCode: source.projectNatureCode,
          taxSettingId: source.taxSettingId,
          taxRateSnapshot: source.taxRateSnapshot,
          taxInclusive: source.taxInclusive,
          subtotal: copyTotals.subtotal.toFixed(2),
          headerDiscount: "0.00",
          discountTotal: copyTotals.discountTotal.toFixed(2),
          taxTotal: copyTotals.taxTotal.toFixed(2),
          total: copyTotals.total.toFixed(2),
          quoteDate: mode === "duplicate" ? toDateString() : source.quoteDate,
          validUntil: mode === "duplicate" || isQuotationLapsed(source.validUntil, businessToday()) ? null : source.validUntil,
          notes: source.notes,
          delivery: source.delivery,
          paymentTerm: source.paymentTerm,
          billToAccountId,
          billingSnapshot,
          attentionContactId,
          approverMemberId: null,
          approvedAt: null,
          rejectionReason: null,
          sentAt: null,
          acceptedAt: null,
          deletedAt: null,
        })
        .returning({ id: quotations.id, quoteNumber: quotations.quoteNumber })
      if (!created) throw new Error("Quotation revision could not be created")

      await insertLines(tx, ctx.tenantId, created.id, authoritativeLines, copyTotals, source.taxSettingId)

      await writeAudit(tx, ctx, {
        action: mode === "duplicate" ? "quotation.duplicated" : "quotation.revision_created",
        entityType: "quotation",
        entityId: created.id,
        before: {
          sourceQuotationId: source.id,
          sourceQuoteNumber: source.quoteNumber,
          sourceStatus: source.status,
        },
        after: {
          revisionOfId: mode === "revision" ? source.id : null,
          quoteNumber: created.quoteNumber,
          version,
          status: "draft",
          sourceQuotationId: source.id,
          destinationFunnelId,
        },
      })

      if (crossFunnel) revalidatePath(`/funnel/${destinationFunnelId}`)
      return attentionNeedsSelection ? {...created, attentionNeedsSelection: true} : created
    })
    revalidatePath("/quotations")
    revalidatePath("/approvals")
    revalidatePath(`/quotations/${sourceQuotationId}`)
    if (sourceFunnelId) revalidatePath(`/funnel/${sourceFunnelId}`)
    return result
  })
}

export async function submitQuotationForApproval(
  id: string
): Promise<ActionResult<{ status: "approved" | "pending_approval" }>> {
  return runAction(async () => {
    const outboxIds: string[] = []
    const { result, tenantId } = await withTenant(PERMISSIONS.QUOTATION_UPDATE, async (tx, ctx) => {
      // Lock the account before the quotation. Owner reassignment locks the
      // account first, then updates its funnels and pending quotations.
      const [account] = await tx
        .select({ id: accounts.id })
        .from(quotations)
        .innerJoin(funnels, eq(quotations.funnelId, funnels.id))
        .innerJoin(accounts, eq(funnels.accountId, accounts.id))
        .where(and(eq(quotations.id, id), isNull(quotations.deletedAt), isNull(accounts.deletedAt)))
        .limit(1)
        .for("share", { of: accounts })
      if (!account) throw new Error("Quotation account not found")
      const quotation = await getLockedQuotation(tx, id)
      const ownerId = await assertQuotationAccess(tx, ctx, quotation)
      if (!ownerId) throw new Error("Assign an account owner before requesting quotation approval.")
      await assertNoPendingWonRequest(tx, ctx.tenantId, id)
      const [firstLine] = await tx
        .select({ id: quotationLineItems.id })
        .from(quotationLineItems)
        .where(eq(quotationLineItems.quotationId, id))
        .limit(1)
      if (!firstLine) {
        throw new Error("This quotation has no line items. Add items to the Funnel's BOM and save this quotation before submitting.")
      }
      // Sales Admin and Admin skip internal approval (JIE-114, decision 5).
      const route = ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY)
        ? { direct: true as const, approverMemberId: null }
        : await resolveApprovalRoute(tx, ctx, PERMISSIONS.QUOTATION_APPROVE)
      const approverId = route.direct ? ctx.memberId : route.approverMemberId
      const status = route.direct ? "approved" : "pending_approval"
      assertQuotationTransition(asQuotationStatus(quotation.status), "pending_approval")
      if (!ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY) && isQuotationLapsed(quotation.validUntil, businessToday())) {
        throw new Error(`The Valid Until date (${quotation.validUntil}) has passed, so this quotation could not be marked as Won after approval. Set a new Valid Until date first.`)
      }

      await tx
        .update(quotations)
        .set({
          status,
          approverMemberId: approverId,
          approvedAt: route.direct ? new Date() : null,
          rejectionReason: null,
          updatedAt: new Date(),
        })
        .where(eq(quotations.id, id))
      await writeAudit(tx, ctx, {
        action: route.direct ? "quotation.approved" : "quotation.submitted_for_approval",
        entityType: "quotation",
        entityId: id,
        before: { status: quotation.status },
        after: { status, approverMemberId: approverId },
      })
      if (!route.direct && approverId) {
        const [funnelRow] = await tx
          .select({ name: funnels.name })
          .from(funnels)
          .where(eq(funnels.id, quotation.funnelId))
          .limit(1)
        const requesterName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
        const funnelName = funnelRow?.name ?? "Funnel"
        const { outboxId } = await enqueueNotification(tx, {
          tenantId: ctx.tenantId,
          recipientMemberId: approverId,
          actorMemberId: ctx.memberId,
          kind: "approval.requested",
          title: `Quotation approval requested: ${quotation.quoteNumber}`,
          body: `${requesterName} submitted quotation ${quotation.quoteNumber} on "${funnelName}" for your approval.`,
          href: `/approvals?tab=incoming&kind=quotation&id=${id}`,
          entityType: "quotation",
          entityId: id,
          sendEmail: true,
          emailSubject: `[Approval Needed] Quotation ${quotation.quoteNumber} (${funnelName})`,
          emailCtaLabel: "Review quotation",
          emailDetails: [
            { label: "Quotation", value: quotation.quoteNumber },
            { label: "Funnel", value: funnelName },
            { label: "Net total (excl. tax)", value: formatMoney(Number(quotation.subtotal) - Number(quotation.discountTotal), quotation.currency) },
            { label: "Total (incl. tax)", value: formatMoney(quotation.total, quotation.currency) },
            { label: "Submitted By", value: requesterName },
          ],
        })
        if (outboxId) outboxIds.push(outboxId)
      }
      return { result: { status } as const, tenantId: ctx.tenantId }
    })
    scheduleOutboxDrain(tenantId, outboxIds)
    revalidatePath("/quotations")
    revalidatePath("/approvals")
    revalidatePath(`/quotations/${id}`)
    return result
  })
}

async function resolveQuotationRequesterMemberId(
  tx: Tx,
  tenantId: string,
  quotationId: string,
  funnelOwnerMemberId: string | null
): Promise<string | null> {
  const rows = await tx.execute<{ actorMemberId: string | null }>(sql`
    SELECT actor_member_id AS "actorMemberId"
    FROM audit_log
    WHERE tenant_id = ${tenantId}
      AND entity_type = 'quotation'
      AND entity_id = ${quotationId}
      AND action = 'quotation.submitted_for_approval'
      AND outcome = 'success'
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `)
  return rows[0]?.actorMemberId ?? funnelOwnerMemberId
}

export async function approveQuotation(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    const outboxIds: string[] = []
    const tenantId = await withTenant(PERMISSIONS.QUOTATION_APPROVE, async (tx, ctx) => {
      const quotation = await getLockedQuotation(tx, id)
      await assertQuotationApprover(tx, ctx, quotation)
      assertQuotationTransition(asQuotationStatus(quotation.status), "approved")

      await tx
        .update(quotations)
        .set({
          status: "approved",
          approverMemberId: ctx.memberId,
          approvedAt: new Date(),
          rejectionReason: null,
          updatedAt: new Date(),
        })
        .where(eq(quotations.id, id))
      await writeAudit(tx, ctx, {
        action: "quotation.approved",
        entityType: "quotation",
        entityId: id,
        before: { status: quotation.status },
        after: { status: "approved", approverMemberId: ctx.memberId },
      })
      const [funnelRow] = await tx
        .select({ name: funnels.name, ownerMemberId: funnels.ownerMemberId })
        .from(funnels)
        .where(eq(funnels.id, quotation.funnelId))
        .limit(1)
      const recipientId = await resolveQuotationRequesterMemberId(
        tx,
        ctx.tenantId,
        id,
        funnelRow?.ownerMemberId ?? null
      )
      if (recipientId) {
        const approverName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
        const funnelName = funnelRow?.name ?? "Funnel"
        const { outboxId } = await enqueueNotification(tx, {
          tenantId: ctx.tenantId,
          recipientMemberId: recipientId,
          actorMemberId: ctx.memberId,
          kind: "approval.decided",
          title: `Quotation approved: ${quotation.quoteNumber}`,
          body: `${approverName} approved quotation ${quotation.quoteNumber} on "${funnelName}".`,
          href: `/quotations/${id}`,
          entityType: "quotation",
          entityId: id,
          sendEmail: true,
          emailSubject: `[Approved] Quotation ${quotation.quoteNumber} (${funnelName})`,
          emailCtaLabel: "View quotation",
          emailDetails: [
            { label: "Quotation", value: quotation.quoteNumber },
            { label: "Funnel", value: funnelName },
            { label: "Decision", value: "Approved" },
          ],
        })
        if (outboxId) outboxIds.push(outboxId)
      }
      return ctx.tenantId
    })
    scheduleOutboxDrain(tenantId, outboxIds)
    revalidatePath("/quotations")
    revalidatePath("/approvals")
    revalidatePath(`/quotations/${id}`)
  })
}

/** Reject a pending approval, returning quotation to editable Draft. */
export async function rejectQuotation(
  id: string,
  reason: string
): Promise<ActionResult<void>> {
  return runAction(async () => {
    const outboxIds: string[] = []
    const tenantId = await withTenant(PERMISSIONS.QUOTATION_APPROVE, async (tx, ctx) => {
      const quotation = await getLockedQuotation(tx, id)
      await assertQuotationApprover(tx, ctx, quotation)
      if (quotation.status !== "pending_approval") {
        throw new Error("Only pending approval quotations can be rejected")
      }
      assertQuotationTransition(quotation.status, "draft")
      const rejectionReason = assertApprovalRejectionReason(reason)

      await tx
        .update(quotations)
        .set({
          status: "draft",
          approverMemberId: null,
          approvedAt: null,
          rejectionReason,
          updatedAt: new Date(),
        })
        .where(eq(quotations.id, id))
      await writeAudit(tx, ctx, {
        action: "quotation.approval_rejected",
        entityType: "quotation",
        entityId: id,
        before: { status: quotation.status },
        after: { status: "draft", rejectionReason },
      })
      const [funnelRow] = await tx
        .select({ name: funnels.name, ownerMemberId: funnels.ownerMemberId })
        .from(funnels)
        .where(eq(funnels.id, quotation.funnelId))
        .limit(1)
      const recipientId = await resolveQuotationRequesterMemberId(
        tx,
        ctx.tenantId,
        id,
        funnelRow?.ownerMemberId ?? null
      )
      if (recipientId) {
        const approverName = await lookupMemberName(tx, ctx.tenantId, ctx.memberId)
        const funnelName = funnelRow?.name ?? "Funnel"
        const { outboxId } = await enqueueNotification(tx, {
          tenantId: ctx.tenantId,
          recipientMemberId: recipientId,
          actorMemberId: ctx.memberId,
          kind: "approval.decided",
          title: `Quotation rejected: ${quotation.quoteNumber}`,
          body: `${approverName} rejected quotation ${quotation.quoteNumber} on "${funnelName}". Reason: ${rejectionReason}`,
          href: `/quotations/${id}`,
          entityType: "quotation",
          entityId: id,
          sendEmail: true,
          emailSubject: `[Rejected] Quotation ${quotation.quoteNumber} (${funnelName})`,
          emailCtaLabel: "Review quotation",
          emailDetails: [
            { label: "Quotation", value: quotation.quoteNumber },
            { label: "Funnel", value: funnelName },
            { label: "Decision", value: "Rejected" },
            { label: "Reason", value: rejectionReason },
          ],
        })
        if (outboxId) outboxIds.push(outboxId)
      }
      return ctx.tenantId
    })
    scheduleOutboxDrain(tenantId, outboxIds)
    revalidatePath("/quotations")
    revalidatePath("/approvals")
    revalidatePath(`/quotations/${id}`)
  })
}

export async function returnApprovedQuotationToDraft(id: string): Promise<ActionResult<void>> {
  return returnQuotationToDraft(id, "approved")
}

export async function recallQuotation(id: string): Promise<ActionResult<void>> {
  return returnQuotationToDraft(id, "pending_approval")
}

async function returnQuotationToDraft(
  id: string,
  expectedStatus: "approved" | "pending_approval"
): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withTenant(PERMISSIONS.QUOTATION_UPDATE, async (tx, ctx) => {
      const quotation = await getLockedQuotation(tx, id)
      await assertQuotationAccess(tx, ctx, quotation)
      await assertNoPendingWonRequest(tx, ctx.tenantId, id)
      if (quotation.bomSupersededAt != null) {
        throw new Error("A newer revision already exists for the updated BOM.")
      }
      if (quotation.status !== expectedStatus) {
        throw new Error(expectedStatus === "pending_approval"
          ? "Only quotations pending approval can be recalled"
          : "Only approved quotations can be returned to Draft")
      }
      assertQuotationTransition(quotation.status, "draft")
      if (expectedStatus === "approved") {
        const [funnel] = await tx
          .select({ status: funnels.status })
          .from(funnels)
          .where(and(eq(funnels.tenantId, ctx.tenantId), eq(funnels.id, quotation.funnelId)))
          .limit(1)
        const blocker = returnToDraftBlocker(funnel?.status, ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY))
        if (blocker) throw new Error(blocker)
      }

      await tx
        .update(quotations)
        .set({
          status: "draft",
          approverMemberId: null,
          approvedAt: null,
          rejectionReason: null,
          updatedAt: new Date(),
        })
        .where(eq(quotations.id, id))
      await writeAudit(tx, ctx, {
        action: expectedStatus === "pending_approval" ? "quotation.recalled" : "quotation.returned_to_draft",
        entityType: "quotation",
        entityId: id,
        before: { status: quotation.status },
        after: { status: "draft" },
      })
    })
    revalidatePath("/quotations")
    revalidatePath("/approvals")
    revalidatePath(`/quotations/${id}`)
  })
}

async function insertLines(
  tx: Tx,
  tenantId: string,
  quotationId: string,
  lines: AuthoritativeBomLine[],
  totals: ReturnType<typeof computeQuotation>,
  taxSettingId: string | null
): Promise<void> {
  if (lines.length === 0) return
  await tx.insert(quotationLineItems).values(
    lines.map((l, i) => ({
      tenantId,
      quotationId,
      opportunityProductId: l.opportunityProductId,
      accountId: l.accountId?.trim() || null,
      productId: l.productId?.trim() || null,
      projectNatureCode: l.projectNatureCode?.trim() || null,
      uom: l.uom?.trim() || null,
      description: l.description,
      quantity: l.quantity || "0",
      unitPrice: l.unitPrice || "0",
      discountAmount: l.discountAmount || "0",
      taxSettingId,
      lineSubtotal: totals.lines[i].lineSubtotal.toFixed(2),
      lineTax: totals.lines[i].lineTax.toFixed(2),
      lineTotal: totals.lines[i].lineTotal.toFixed(2),
      sortOrder: i,
    }))
  )
}

export async function rejectCustomerQuotation(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
  await withTenant(PERMISSIONS.QUOTATION_ACCEPT, async (tx, ctx) => {
    const [q] = await tx
      .select()
      .from(quotations)
      .where(and(eq(quotations.id, id), isNull(quotations.deletedAt)))
      .limit(1)
      .for("update")
    if (!q) throw new Error("Quotation not found")
    if (q.bomSupersededAt != null) {
      throw new Error("A newer revision already exists for the updated BOM.")
    }
    const visible = await manageableMemberIds(tx, ctx)
    const [opp] = await tx
      .select({
        ownerMemberId: funnels.ownerMemberId,
        status: funnels.status,
      })
      .from(funnels)
      .where(eq(funnels.id, q.funnelId))
      .limit(1)
    if (!canAccessAnyQuotation(ctx) && !ownsOrManages(visible, opp?.ownerMemberId ?? null))
      throw new Error("FORBIDDEN: not permitted on this quotation")
    await assertNoPendingWonRequest(tx, ctx.tenantId, id)
    const [linkedInvoice] = await tx.execute<{ id: string }>(sql`
      select m.id from payment_milestones m
      where m.tenant_id = ${ctx.tenantId} and m.quotation_id = ${id} and m.deleted_at is null
        and m.status = 'invoiced'
      limit 1
    `)
    if (linkedInvoice) {
      throw new Error("Cannot reject a quotation with invoiced milestones.")
    }
    assertQuotationTransition(asQuotationStatus(q.status), "rejected")
    await tx
      .update(quotations)
      .set({ status: "rejected", updatedAt: new Date() })
      .where(eq(quotations.id, id))
    await writeAudit(tx, ctx, {
      action: "quotation.rejected",
      entityType: "quotation",
      entityId: id,
    })
  })
  revalidatePath("/quotations")
  revalidatePath("/approvals")
  revalidatePath(`/quotations/${id}`)
  })
}

export async function deleteQuotation(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    await withTenant(PERMISSIONS.QUOTATION_UPDATE, async (tx, ctx) => {
      const [q] = await tx
        .select({
          id: quotations.id,
          funnelId: quotations.funnelId,
          status: quotations.status,
          quoteNumber: quotations.quoteNumber,
          oppOwner: funnels.ownerMemberId,
        })
        .from(quotations)
        .innerJoin(funnels, eq(quotations.funnelId, funnels.id))
        .where(and(eq(quotations.id, id), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt)))
        .limit(1)
        .for("update", { of: quotations })
      if (!q) throw new Error("Quotation not found")
      const manageable = await manageableMemberIds(tx, ctx)
      if (!canManageAllRecords(ctx) && !ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY) && !ownsOrManages(manageable, q.oppOwner ?? null)) {
        throw new Error("FORBIDDEN: not permitted on this quotation")
      }
      if (q.status !== "draft") {
        throw new Error("Use Void to request reviewed cancellation for non-draft quotations.")
      }
      await assertNoPendingWonRequest(tx, ctx.tenantId, id)
      const [lockedMs] = await tx.execute<{ id: string }>(
        sql`select m.id from payment_milestones m where m.tenant_id = ${ctx.tenantId} and m.quotation_id = ${id} and m.deleted_at is null and m.status = 'invoiced' limit 1`
      )
      if (lockedMs) throw new Error("This draft quotation has invoiced payment milestones.")
      await tx
        .update(paymentMilestones)
        .set({ quotationId: null, quotationLineItemId: null, updatedAt: new Date() })
        .where(and(eq(paymentMilestones.tenantId, ctx.tenantId), eq(paymentMilestones.quotationId, id), isNull(paymentMilestones.deletedAt)))
      await tx
        .update(quotations)
        .set({ status: "void", deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(quotations.id, id), eq(quotations.tenantId, ctx.tenantId)))
      await writeAudit(tx, ctx, {
        action: "quotation.draft_deleted",
        entityType: "quotation",
        entityId: id,
        before: { status: q.status, quoteNumber: q.quoteNumber },
        after: { status: "void" },
      })
    })
    revalidatePath("/quotations")
    revalidatePath(`/quotations/${id}`)
  })
}

async function assertBillToAccount(tx: Tx, tenantId: string, accountId: string | null,
  visible: string[] | null, existingAccountId: string | null) {
  if (!accountId) throw new Error("Bill To account is required")
  const [account] = await tx.select({ id: accounts.id, accountType: accounts.accountType, ownerMemberId: accounts.ownerMemberId })
    .from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.tenantId, tenantId), isNull(accounts.deletedAt))).limit(1)
  if (account && canSelectBillToAccount(account, visible, existingAccountId)) return
  if (account && existingAccountId) {
    const family = await getAccountFamily(tx, tenantId, existingAccountId)
    if (family?.allAccountIds.includes(account.id)) return
  }
  throw new Error("Bill To account not available")
}

async function loadBillingSnapshot(tx: Tx, tenantId: string, accountId: string | null,
  attentionContactId: string | null, _customerAccountId?: string | null): Promise<QuotationBillingSnapshot | null> {
  if (!accountId) return null
  const [account] = await tx.select({ name: accounts.name, code: accounts.code, phone: accounts.phone, address: accounts.billingAddress })
    .from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.tenantId, tenantId), isNull(accounts.deletedAt))).limit(1)
  if (!account) throw new Error("Bill To account not found")
  const [person] = attentionContactId ? await tx.select({ firstName: persons.firstName, lastName: persons.lastName, email: persons.email, phone: persons.phone })
    .from(persons).where(and(eq(persons.id, attentionContactId), eq(persons.tenantId, tenantId), isNull(persons.deletedAt))).limit(1) : []
  return { account: { ...account, address: account.address as QuotationBillingSnapshot["account"]["address"] }, contact: person ? { name: [person.firstName, person.lastName].filter(Boolean).join(" "), email: person.email, phone: person.phone } : null }
}
