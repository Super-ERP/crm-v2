'use server'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { withTenant } from '@/lib/actions'
import { PERMISSIONS } from '@/lib/permissions'
import { accounts, tenantSettings, funnels, opportunities, paymentMilestones, quotations, quotationLineItems } from '@/db/schema'
import { assertFunnelCodeAccess, availableProjectCodes, assignFunnelProjectCode, sharedProjectCodeImpact, renameSharedProjectCode } from '@/server/services/project-code-assignment'
import type { ProjectCodeChoice } from '@/lib/commit-stage'
import { canEnterProjectCodes } from '@/lib/project-code-permissions'
import { runAction } from '@/lib/action-result'
import { revalidatePath } from 'next/cache'
import { quoteNet } from '@/server/services/value'
import { listFunnelProducts } from '@/server/services/funnel-products'
import { buildStageGate, type StageGate } from '@/lib/stage-gate'
import { getEntitledModuleMap } from '@/lib/modules.server'
import { listProjectNatures } from '@/lib/lookups'
import type { StageWonQuotation } from './stage-advance-dialog'
import { getAccountFamily } from '@/server/services/account-family'
import { quotationItemAllocations, billingRowsFromQuotationItems, milestonePresetRows, type BillingScheduleInput } from '@/lib/billing-schedule'

export type StageAdvanceContext = {
  gate: StageGate
  opportunityId?: string
  opportunityName?: string
  wonQuotation: StageWonQuotation | null
}

/** Loads the live stage entry gate and Won-route quotation context for Kanban stage moves. */
export async function getStageAdvanceContext(funnelId: string): Promise<StageAdvanceContext> {
  return withTenant(PERMISSIONS.STAGE_ADVANCE, async (tx, ctx) => {
    const opp = await assertFunnelCodeAccess(tx, ctx, funnelId)
    const [containerRows, settingsRows, milestoneRows, primaryRows, modules, projectNatures] = await Promise.all([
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
      ctx.can(PERMISSIONS.QUOTATION_VIEW) && opp.primaryQuotationId
        ? tx
            .select({
              id: quotations.id,
              quoteNumber: quotations.quoteNumber,
              status: quotations.status,
              validUntil: quotations.validUntil,
            })
            .from(quotations)
            .where(and(eq(quotations.id, opp.primaryQuotationId), eq(quotations.funnelId, funnelId), isNull(quotations.deletedAt)))
            .limit(1)
        : Promise.resolve([]),
      getEntitledModuleMap(),
      listProjectNatures(),
    ])
    const container = containerRows[0]
    const customFunnelFields = settingsRows[0]?.customFunnelFields ?? []
    const projectNatureNames = opp.projectNatures?.length
      ? opp.projectNatures
      : opp.projectNatureCode
        ? [opp.projectNatureCode]
        : []
    const isZeroValueDeal =
      opp.amount != null &&
      Number(opp.amount) === 0 &&
      (!!opp.primaryQuotationId || opp.dealScopeMode === "independent")
    const gate = buildStageGate(
      {
        hasEstimate: (opp.estimatedAmount != null && Number(opp.estimatedAmount) > 0) || isZeroValueDeal,
        hasCloseDate: !!opp.expectedCloseDate,
        hasContact: !!opp.primaryPersonId,
        hasNature: projectNatureNames.length > 0,
        hasQuote: !!opp.primaryQuotationId,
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
    const primary = primaryRows[0] ?? null
    return {
      gate,
      opportunityId: container?.id,
      opportunityName: container?.name,
      wonQuotation: primary
        ? {
            id: primary.id,
            quoteNumber: primary.quoteNumber,
            status: primary.status,
            validUntil: primary.validUntil,
            canMarkWon: ctx.can(PERMISSIONS.QUOTATION_ACCEPT),
            manageAny: ctx.can(PERMISSIONS.QUOTATION_MANAGE_ANY),
            canCreateRevision: ctx.can(PERMISSIONS.QUOTATION_CREATE),
            canCreateProject: modules.projects && ctx.can(PERMISSIONS.PROJECT_CREATE),
            projectNatures,
          }
        : null,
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
  const quote=ctx.can(PERMISSIONS.QUOTATION_VIEW) && funnel.primaryQuotationId ? (await tx.select().from(quotations).where(and(eq(quotations.id,funnel.primaryQuotationId),eq(quotations.funnelId,funnelId),isNull(quotations.deletedAt))))[0] : null
  const financialHistory=await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id=${funnelId} and m.tenant_id=${ctx.tenantId} and m.deleted_at is null and (m.status='invoiced' or exists(select 1 from finance_docs d where d.milestone_id=m.id and d.tenant_id=m.tenant_id and d.status<>'cancelled'))`)
  const lockedIds = financialHistory.map(row => row.id)
  const lockedSet = new Set(lockedIds)
  const [funnelProducts, family] = await Promise.all([
    listFunnelProducts(tx, ctx, funnelId),
    getAccountFamily(tx, ctx.tenantId, funnel.accountId),
  ])
  const lines=quote ? await tx.select({id:quotationLineItems.id,description:quotationLineItems.description,lineSubtotal:quotationLineItems.lineSubtotal}).from(quotationLineItems).where(eq(quotationLineItems.quotationId,quote.id)).orderBy(asc(quotationLineItems.sortOrder)) : []
  const lineIdSet = new Set(lines.map(l => l.id))
  const items=quote ? quotationItemAllocations(lines,String(quoteNet(quote))) : []
  const targetNet =
    funnel.dealScopeMode === "independent" && funnelProducts.length > 0
      ? (funnelProducts.reduce((s, p) => s + Math.round(Number(p.totalPrice) * 100), 0) / 100).toFixed(2)
      : quote
        ? String(quoteNet(quote))
        : "0.00"
  const starterRows =
    Number(targetNet) <= 0
      ? []
      : quote && funnel.dealScopeMode !== "independent"
        ? items.length
          ? billingRowsFromQuotationItems(items)
          : milestonePresetRows(targetNet, "100")
        : milestonePresetRows(targetNet, "100")
  return {
    accountId:funnel.accountId,
    accountName:account?.name,
    missingAccountCode:!account?.code?.trim(),
    funnelName:funnel.name,
    currency:quote?.currency ?? funnel.currency,
    code:funnel.projectCode || parent?.projectCode || '',
    codes,
    quote:quote?{id:quote.id,number:quote.quoteNumber,net:quoteNet(quote)}:null,
    /** What the plan must add up to: Deal Scope when unlocked, otherwise the quotation net. */
    targetNet,
    independentScope:funnel.dealScopeMode === "independent",
    lines:items,
    funnelProducts: funnelProducts.map(p => ({ id: p.id, description: p.description, accountId: p.accountId, totalPrice: p.totalPrice })),
    familyAccounts: (family?.allAccounts ?? []).map(m => ({ id: m.id, name: m.name, label: m.code ? `${m.name} (${m.code})` : m.name })),
    lockedIds,
    /** Only truly invoiced rows; a locked row may just have an open finance document. */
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
        quotationLineItemId: lockedSet.has(row.id) || (row.quotationLineItemId && lineIdSet.has(row.quotationLineItemId)) ? row.quotationLineItemId : null,
        opportunityProductId:row.opportunityProductId,
        accountId:row.accountId,
        status:row.status,
        locked:lockedSet.has(row.id),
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
