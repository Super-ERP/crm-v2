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
import { getAccountFamily } from '@/server/services/account-family'
import { quotationItemAllocations, billingRowsFromQuotationItems, billingRowsFromProducts, milestonePresetRows, type BillingScheduleInput } from '@/lib/billing-schedule'

export async function getCommitSetup(funnelId:string) {
 return withTenant(PERMISSIONS.STAGE_ADVANCE,async(tx,ctx)=> {
  const funnel=await assertFunnelCodeAccess(tx,ctx,funnelId)
  const [account] = await tx.select({name: accounts.name, code: accounts.code}).from(accounts).where(and(eq(accounts.id, funnel.accountId), eq(accounts.tenantId, ctx.tenantId), isNull(accounts.deletedAt)))
  const [parent]=await tx.select({projectCode:opportunities.projectCode}).from(opportunities).where(and(eq(opportunities.id,funnel.opportunityId),isNull(opportunities.deletedAt)))
  const codes=await availableProjectCodes(tx,ctx,funnel.accountId)
  const rows=await tx.select().from(paymentMilestones).where(and(eq(paymentMilestones.funnelId,funnelId),isNull(paymentMilestones.deletedAt))).orderBy(asc(paymentMilestones.sortOrder))
  const quote=ctx.can(PERMISSIONS.QUOTATION_VIEW) && funnel.primaryQuotationId ? (await tx.select().from(quotations).where(and(eq(quotations.id,funnel.primaryQuotationId),eq(quotations.funnelId,funnelId),isNull(quotations.deletedAt))))[0] : null
  const financialHistory=await tx.execute<{ id: string }>(sql`select m.id from payment_milestones m where m.funnel_id=${funnelId} and m.tenant_id=${ctx.tenantId} and m.deleted_at is null and (m.status='invoiced' or exists(select 1 from finance_docs d where d.milestone_id=m.id and d.tenant_id=m.tenant_id))`)
  const lockedIds = financialHistory.map(row => row.id)
  const lockedSet = new Set(lockedIds)
  const [funnelProducts, family] = await Promise.all([
    listFunnelProducts(tx, ctx, funnelId),
    getAccountFamily(tx, ctx.tenantId, funnel.accountId),
  ])
  const lines=quote ? await tx.select({id:quotationLineItems.id,description:quotationLineItems.description,lineSubtotal:quotationLineItems.lineSubtotal}).from(quotationLineItems).where(eq(quotationLineItems.quotationId,quote.id)).orderBy(asc(quotationLineItems.sortOrder)) : []
  const items=quote ? quotationItemAllocations(lines,String(quoteNet(quote))) : []
  const starterRows = quote
    ? funnelProducts.some(p => Number(p.totalPrice) > 0)
      ? billingRowsFromProducts(funnelProducts.map(p => ({ id: p.id, description: p.description ?? "Product", totalPrice: String(p.totalPrice ?? "0"), accountId: p.accountId })))
      : items.length
      ? billingRowsFromQuotationItems(items)
      : milestonePresetRows(String(quoteNet(quote)), "100")
    : []
  return {
    accountId:funnel.accountId,
    accountName:account?.name,
    missingAccountCode:!account?.code?.trim(),
    funnelName:funnel.name,
    currency:quote?.currency ?? funnel.currency,
    code:funnel.projectCode || parent?.projectCode || '',
    codes,
    quote:quote?{id:quote.id,number:quote.quoteNumber,net:quoteNet(quote)}:null,
    lines:items,
    funnelProducts: funnelProducts.map(p => ({ id: p.id, description: p.description, accountId: p.accountId, totalPrice: p.totalPrice })),
    familyAccounts: (family?.allAccounts ?? []).map(m => ({ id: m.id, name: m.name, label: m.code ? `${m.name} (${m.code})` : m.name })),
    lockedIds,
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
