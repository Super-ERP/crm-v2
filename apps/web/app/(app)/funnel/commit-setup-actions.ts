'use server'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { withTenant } from '@/lib/actions'
import { PERMISSIONS } from '@/lib/permissions'
import { accounts, tenantSettings, funnels, opportunities, paymentMilestones, persons, quotations } from '@/db/schema'
import { assertFunnelCodeAccess, availableProjectCodes, assignFunnelProjectCode, sharedProjectCodeImpact, renameSharedProjectCode } from '@/server/services/project-code-assignment'
import type { ProjectCodeChoice } from '@/lib/commit-stage'
import { canEnterProjectCodes } from '@/lib/project-code-permissions'
import { runAction } from '@/lib/action-result'
import { revalidatePath } from 'next/cache'
import { quoteNet } from '@/server/services/value'
import { listFunnelProducts } from '@/server/services/funnel-products'
import { buildStageGate, type CustomFunnelField, type StageGate } from '@/lib/stage-gate'
import { listProjectNatures } from '@/lib/lookups'
import type { StageWonQuotation } from './stage-advance-dialog'
import { getAccountFamily } from '@/server/services/account-family'
import { milestonePresetRows, type BillingScheduleInput } from '@/lib/billing-schedule'

export type StageAdvanceContext = {
  gate: StageGate
  opportunityId?: string
  opportunityName?: string
  wonQuotation: StageWonQuotation | null
  eligibleWonQuotations: StageWonQuotation[]
  pendingRevisionQuote: { id: string; quoteNumber: string } | null
}

export type StageMissingFieldsData = {
  funnelId: string
  opportunityId: string
  opportunityName: string
  currency: string
  estimatedAmount: string
  expectedCloseDate: string
  primaryPersonId: string
  projectNatures: string[]
  procurementStage: string
  negotiationDone: boolean
  negotiationDate: string
  expectedInvoiceMonth: string
  expectedInvoiceYear: string
  projectYear: string
  awardDate: string
  purchaseOrderNumber: string
  contract: string
  customFields: Record<string, string>
  opportunity: {
    vision: string
    pain: string
    value: string
    control: string
    ownerContactId: string
    ownerBudgetLimit: string
    estimatedBudget: string
    estimatedCloseDate: string
    powerSponsorContactId: string
    powerSponsorBudgetLimit: string
  }
  contacts: Array<{ id: string; label: string }>
  projectNaturesCatalog: Array<{ code: string; name: string }>
  customFieldDefs: CustomFunnelField[]
}

/** Loads current Funnel + parent Opportunity fields so missing stage gate items can be completed inline. */
export async function getStageMissingFieldsData(funnelId: string): Promise<StageMissingFieldsData> {
  return withTenant(PERMISSIONS.STAGE_ADVANCE, async (tx, ctx) => {
    const funnel = await assertFunnelCodeAccess(tx, ctx, funnelId, { lock: false })
    const [containerRows, settingsRows, family, projectNaturesCatalog] = await Promise.all([
      tx
        .select({
          id: opportunities.id,
          name: opportunities.name,
          vision: opportunities.vision,
          pain: opportunities.pain,
          value: opportunities.value,
          control: opportunities.control,
          ownerContactId: opportunities.ownerContactId,
          ownerBudgetLimit: opportunities.ownerBudgetLimit,
          estimatedBudget: opportunities.estimatedBudget,
          estimatedCloseDate: opportunities.estimatedCloseDate,
          powerSponsorContactId: opportunities.powerSponsorContactId,
          powerSponsorBudgetLimit: opportunities.powerSponsorBudgetLimit,
        })
        .from(opportunities)
        .where(and(eq(opportunities.id, funnel.opportunityId), isNull(opportunities.deletedAt)))
        .limit(1),
      tx
        .select({ customFunnelFields: tenantSettings.customFunnelFields })
        .from(tenantSettings)
        .where(eq(tenantSettings.organizationId, ctx.tenantId))
        .limit(1),
      getAccountFamily(tx, ctx.tenantId, funnel.accountId),
      listProjectNatures(),
    ])
    const accountIds = family?.allAccountIds ?? [funnel.accountId]
    const contactRows = await tx
      .select({
        id: persons.id,
        firstName: persons.firstName,
        lastName: persons.lastName,
        title: persons.title,
      })
      .from(persons)
      .where(and(eq(persons.tenantId, ctx.tenantId), inArray(persons.accountId, accountIds), isNull(persons.deletedAt)))
      .orderBy(asc(persons.firstName), asc(persons.lastName))

    const container = containerRows[0]
    const rawCustom = (funnel.customFields ?? {}) as Record<string, unknown>
    const customFields: Record<string, string> = {}
    for (const [key, val] of Object.entries(rawCustom)) {
      customFields[key] = val == null ? "" : String(val)
    }
    const existingNatures = funnel.projectNatures?.length
      ? funnel.projectNatures
      : funnel.projectNatureCode
        ? [funnel.projectNatureCode]
        : []

    return {
      funnelId: funnel.id,
      opportunityId: container?.id ?? funnel.opportunityId,
      opportunityName: container?.name ?? "",
      currency: funnel.currency,
      estimatedAmount: funnel.estimatedAmount ?? "",
      expectedCloseDate: funnel.expectedCloseDate ?? "",
      primaryPersonId: funnel.primaryPersonId ?? "",
      projectNatures: existingNatures,
      procurementStage: funnel.procurementStage ?? "",
      negotiationDone: !!funnel.negotiationDone,
      negotiationDate: funnel.negotiationDate ?? "",
      expectedInvoiceMonth: funnel.expectedInvoiceMonth ?? "",
      expectedInvoiceYear: funnel.expectedInvoiceYear != null ? String(funnel.expectedInvoiceYear) : "",
      projectYear: funnel.projectYear != null ? String(funnel.projectYear) : "",
      awardDate: funnel.awardDate ?? "",
      purchaseOrderNumber: funnel.purchaseOrderNumber ?? "",
      contract: funnel.contract ?? "",
      customFields,
      opportunity: {
        vision: container?.vision ?? "",
        pain: container?.pain ?? "",
        value: container?.value ?? "",
        control: container?.control ?? "",
        ownerContactId: container?.ownerContactId ?? "",
        ownerBudgetLimit: container?.ownerBudgetLimit ?? "",
        estimatedBudget: container?.estimatedBudget ?? "",
        estimatedCloseDate: container?.estimatedCloseDate ?? "",
        powerSponsorContactId: container?.powerSponsorContactId ?? "",
        powerSponsorBudgetLimit: container?.powerSponsorBudgetLimit ?? "",
      },
      contacts: contactRows.map((c) => {
        const name = [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || "Unnamed contact"
        return { id: c.id, label: c.title ? `${name} — ${c.title}` : name }
      }),
      projectNaturesCatalog,
      customFieldDefs: settingsRows[0]?.customFunnelFields ?? [],
    }
  })
}

/** Loads the live stage entry gate and Won-route quotation context for Kanban stage moves. */
export async function getStageAdvanceContext(funnelId: string): Promise<StageAdvanceContext> {
  return withTenant(PERMISSIONS.STAGE_ADVANCE, async (tx, ctx) => {
    const opp = await assertFunnelCodeAccess(tx, ctx, funnelId)
    const [containerRows, settingsRows, milestoneRows, funnelQuotes, projectNatures] = await Promise.all([
      tx
        .select()
        .from(opportunities)
        .where(and(eq(opportunities.id, opp.opportunityId), isNull(opportunities.deletedAt)))
        .limit(1),
      tx
        .select({ customFunnelFields: tenantSettings.customFunnelFields })
        .from(tenantSettings)
        .where(eq(tenantSettings.organizationId, ctx.tenantId))
        .limit(1),
      tx
        .select({
          expectedInvoiceMonth: paymentMilestones.expectedInvoiceMonth,
          expectedInvoiceYear: paymentMilestones.expectedInvoiceYear,
        })
        .from(paymentMilestones)
        .where(and(eq(paymentMilestones.funnelId, funnelId), isNull(paymentMilestones.deletedAt))),
      ctx.can(PERMISSIONS.QUOTATION_VIEW)
        ? tx
            .select({
              id: quotations.id,
              quoteNumber: quotations.quoteNumber,
              status: quotations.status,
              validUntil: quotations.validUntil,
              bomSupersededAt: quotations.bomSupersededAt,
            })
            .from(quotations)
            .where(and(eq(quotations.funnelId, funnelId), isNull(quotations.deletedAt)))
            .orderBy(asc(quotations.createdAt))
        : Promise.resolve([]),
      listProjectNatures(),
    ])
    const container = containerRows[0]
    const customFunnelFields = settingsRows[0]?.customFunnelFields ?? []
    const projectNatureNames = opp.projectNatures?.length
      ? opp.projectNatures
      : opp.projectNatureCode
        ? [opp.projectNatureCode]
        : []
    const qualifyingQuotes = funnelQuotes.filter(
      (q) => (q.status === "approved" || q.status === "won") && q.bomSupersededAt === null
    )
    const hasQualifyingQuote = qualifyingQuotes.length > 0
    const isZeroValueDeal = opp.amount != null && Number(opp.amount) === 0 && hasQualifyingQuote
    const gate = buildStageGate(
      {
        hasEstimate: (opp.estimatedAmount != null && Number(opp.estimatedAmount) > 0) || isZeroValueDeal,
        hasCloseDate: !!opp.expectedCloseDate,
        hasContact: !!opp.primaryPersonId,
        hasNature: projectNatureNames.length > 0,
        hasQuote: hasQualifyingQuote,
        hasVision: !!container?.vision?.trim(),
        hasPain: !!container?.pain?.trim(),
        hasOwnerContact: !!container?.ownerContactId,
        hasOwnerBudgetLimit: container?.ownerBudgetLimit != null && Number(container.ownerBudgetLimit) > 0,
        hasOppEstimatedBudget: container?.estimatedBudget != null && Number(container.estimatedBudget) > 0,
        hasOppEstimatedCloseDate: !!container?.estimatedCloseDate,
        hasValue: !!container?.value?.trim(),
        hasPowerSponsorContact: !!container?.powerSponsorContactId,
        hasPowerSponsorBudgetLimit:
          container?.powerSponsorBudgetLimit != null && Number(container.powerSponsorBudgetLimit) > 0,
        hasControl: !!container?.control?.trim(),
        hasProcurementStage: !!opp.procurementStage?.trim(),
        hasNegotiationDone: !!opp.negotiationDone,
        hasNegotiationDate: !!opp.negotiationDate,
        hasExpectedInvoice:
          isZeroValueDeal ||
          (!!opp.expectedInvoiceMonth && !!opp.expectedInvoiceYear) ||
          milestoneRows.some((m) => !!m.expectedInvoiceMonth && !!m.expectedInvoiceYear),
        hasProjectYear: opp.projectYear != null,
        hasAwardDate: !!opp.awardDate,
        hasPurchaseOrderNumber: !!opp.purchaseOrderNumber?.trim(),
        hasContract: !!opp.contract?.trim(),
      },
      (opp.customFields ?? {}) as Record<string, unknown>,
      customFunnelFields
    )
    const eligibleWonQuotations: StageWonQuotation[] = qualifyingQuotes
      .filter((q) => q.status === "approved" || q.status === "won")
      .map((q) => ({
        id: q.id,
        quoteNumber: q.quoteNumber,
        status: q.status as import("@/lib/quotation-transitions").QuotationStatus,
        validUntil: q.validUntil,
        canMarkWon: ctx.can(PERMISSIONS.QUOTATION_ACCEPT),
        manageAny: ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY),
        canCreateRevision: ctx.can(PERMISSIONS.QUOTATION_CREATE),
        canCreateProject: false,
        projectNatures,
      }))
    const pendingRev = !eligibleWonQuotations.length
      ? funnelQuotes.find((q) => q.status === "draft" || q.status === "pending_approval") ?? null
      : null
    return {
      gate,
      opportunityId: container?.id,
      opportunityName: container?.name,
      wonQuotation: eligibleWonQuotations[0] ?? null,
      eligibleWonQuotations,
      pendingRevisionQuote: pendingRev ? { id: pendingRev.id, quoteNumber: pendingRev.quoteNumber } : null,
    }
  })
}

export async function getCommitSetup(funnelId:string) {
 return withTenant(PERMISSIONS.STAGE_ADVANCE,async(tx,ctx)=> {
  const funnel=await assertFunnelCodeAccess(tx,ctx,funnelId)
  const [account] = await tx.select({name: accounts.name, code: accounts.code}).from(accounts).where(and(eq(accounts.id, funnel.accountId), eq(accounts.tenantId, ctx.tenantId), isNull(accounts.deletedAt)))
  const [parent]=await tx.select({projectCode:opportunities.projectCode}).from(opportunities).where(and(eq(opportunities.id,funnel.opportunityId),isNull(opportunities.deletedAt)))
  const codes=await availableProjectCodes(tx,ctx,funnel.accountId)
  const rows=await tx.select().from(paymentMilestones).where(and(eq(paymentMilestones.funnelId,funnelId),isNull(paymentMilestones.deletedAt))).orderBy(asc(paymentMilestones.sortOrder))
  const quote=ctx.can(PERMISSIONS.QUOTATION_VIEW) ? (await tx.select().from(quotations).where(and(eq(quotations.funnelId,funnelId),isNull(quotations.deletedAt),isNull(quotations.bomSupersededAt))).orderBy(asc(quotations.createdAt))).find((q) => q.status === "approved" || q.status === "won") ?? null : null
  const financialHistory=await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id=${funnelId} and m.tenant_id=${ctx.tenantId} and m.deleted_at is null and m.status='invoiced'`)
  const lockedIds = financialHistory.map(row => row.id)
  const [funnelProducts, family] = await Promise.all([
    listFunnelProducts(tx, ctx, funnelId),
    getAccountFamily(tx, ctx.tenantId, funnel.accountId),
  ])
  const targetNet =
    funnelProducts.length > 0
      ? (funnelProducts.reduce((s, p) => s + Math.round(Number(p.totalPrice) * 100), 0) / 100).toFixed(2)
      : quote
        ? String(quoteNet(quote))
        : "0.00"
  const starterRows = Number(targetNet) <= 0 ? [] : milestonePresetRows(targetNet, "100")
  return {
    accountId:funnel.accountId,
    accountName:account?.name,
    missingAccountCode:!account?.code?.trim(),
    funnelName:funnel.name,
    currency:funnel.currency,
    code:funnel.projectCode || parent?.projectCode || '',
    codes,
    quote:quote?{id:quote.id,number:quote.quoteNumber,net:quoteNet(quote)}:null,
    /** What the plan must add up to: always the BOM total (excl. tax). */
    targetNet,
    lines:[] as { id: string; description: string; allocation: string }[],
    funnelProducts: funnelProducts.map(p => ({ id: p.id, description: p.description, accountId: p.accountId, totalPrice: p.totalPrice })),
    familyAccounts: (family?.allAccounts ?? []).map(m => ({ id: m.id, name: m.name, label: m.code ? `${m.name} (${m.code})` : m.name })),
    lockedIds,
    invoicedIds:rows.filter(row=>row.status==='invoiced').map(row=>row.id),
    rows:[
      ...(ctx.can(PERMISSIONS.PAYMENT_MILESTONE_VIEW) ? rows : []).map(row=>({
        id:row.id,
        title:row.title,
        amount:row.amount,
        description:row.description,
        dueDate:row.dueDate,
        expectedInvoiceMonth:row.expectedInvoiceMonth??'',
        expectedInvoiceYear:row.expectedInvoiceYear??0,
        quotationLineItemId:row.quotationLineItemId,
        opportunityProductId:row.opportunityProductId,
        accountId:row.accountId,
        status:row.status,
        locked:lockedIds.includes(row.id),
      })),
      ...(!rows.length && ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE) ? starterRows : []),
    ] as BillingScheduleInput[],
    canManageSchedule:ctx.can(PERMISSIONS.PAYMENT_MILESTONE_MANAGE),
    hasLockedRows:lockedIds.length>0,
  }
 })
}
export async function searchAssignableProjectCodes(funnelId:string,search:string) {
 return withTenant(PERMISSIONS.OPPORTUNITY_VIEW,async(tx,ctx)=>{
  const [funnel]=await tx.select({accountId:funnels.accountId}).from(funnels).where(and(eq(funnels.id,funnelId),eq(funnels.tenantId,ctx.tenantId),isNull(funnels.deletedAt)))
  return funnel ? availableProjectCodes(tx,ctx,funnel.accountId,search) : []
 })
}
export async function changeFunnelProjectCode(funnelId:string,choice:ProjectCodeChoice) {
 return runAction(async()=>{
  const code=await withTenant(PERMISSIONS.OPPORTUNITY_VIEW,(tx,ctx)=>{
   // Sales Admin may set codes through the entry permission without broader Funnel edit rights.
   if(!ctx.can(PERMISSIONS.OPPORTUNITY_UPDATE)&&!canEnterProjectCodes(ctx))throw new Error('FORBIDDEN')
   return assignFunnelProjectCode(tx,ctx,funnelId,choice)
  })
  revalidatePath('/funnel');revalidatePath(`/funnel/${funnelId}`);revalidatePath('/project-codes')
  return {code}
 })
}

export async function getProjectNatureOptions() {
 return withTenant(PERMISSIONS.OPPORTUNITY_VIEW,async(tx,ctx)=>{
  const [settings]=await tx.select({natures:tenantSettings.projectNatures}).from(tenantSettings).where(eq(tenantSettings.organizationId,ctx.tenantId))
  return settings?.natures ?? []
 })
}

export async function previewSharedCodeRename(code: string) {
 return runAction(() => withTenant(PERMISSIONS.OPPORTUNITY_UPDATE,(tx,ctx)=>sharedProjectCodeImpact(tx,ctx,code)))
}
export async function renameSharedCode(code: string, next: string, version: string) {
 return runAction(async()=>{
  const result=await withTenant(PERMISSIONS.OPPORTUNITY_UPDATE,(tx,ctx)=>renameSharedProjectCode(tx,ctx,code,next,version))
  revalidatePath('/funnel','layout');revalidatePath('/opportunities','layout');revalidatePath('/project-codes','layout')
  return result
 })
}
