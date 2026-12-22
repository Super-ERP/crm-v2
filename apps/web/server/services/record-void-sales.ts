import "server-only"
import { sql } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import type { VoidTarget,VoidBlocker } from "@/lib/record-void"
import { voidEntityCatalog,loadVoidRecord } from './record-void-registry'
import { recomputeOpportunityTotal } from './opportunity-container'
import { pendingWonRequestFor } from './quotation-won'
import { PENDING_WON_LOCK_MESSAGE } from '@/lib/quotation-won'


/** Parents whose payment milestones are voided with them (JIE-115: milestones can't be voided on their own).
 *  NOTE: Voiding a quotation whose Funnel stays live unlinks uninvoiced milestones instead of deleting them! */
const MILESTONE_PARENT_COLUMN={funnel:'funnel_id',project:'project_id'} as const
type MilestoneParent=keyof typeof MILESTONE_PARENT_COLUMN
const isMilestoneParent=(type:string):type is MilestoneParent=>type in MILESTONE_PARENT_COLUMN

async function milestoneCascadeImpact(tx:Tx,ctx:ServerContext,type:MilestoneParent,id:string,blockers:VoidBlocker[],effects:string[]) {
 const column=sql.identifier(MILESTONE_PARENT_COLUMN[type])
 const [row]=await tx.execute<{n:number;invoiced:number;finance:number}>(sql`select count(*)::int as n,
   count(*) filter (where m.status='invoiced' or m.invoice_number is not null or m.invoice_date is not null or m.so_number is not null)::int as invoiced,
   count(*) filter (where exists(select 1 from finance_docs d where d.tenant_id=m.tenant_id and d.milestone_id=m.id and d.status<>'cancelled'))::int as finance
   from payment_milestones m where m.tenant_id=${ctx.tenantId} and m.${column}=${id} and m.deleted_at is null`)
 if(!row?.n)return
 if(row.finance)blockers.push({code:'live_dependency',message:`Cancel the finance documents on ${row.finance} linked payment milestone(s) first.`})
 if(row.invoiced&&!ctx.can('finance.reverse'))blockers.push({code:'financial_review',message:'An authorised financial reviewer must reconcile the invoiced payment milestones before voiding this record.'})
 effects.push(`Its ${row.n} payment milestone(s) are voided with it. Their amounts and invoice history stay stored; no external invoice is cancelled.`)
}

/** Only ownership edges block upstream void. Shared master references are not cascaded. */
export async function getSalesVoidImpact(tx:Tx,ctx:ServerContext,target:VoidTarget):Promise<{blockers:VoidBlocker[];effects:string[]}> {
 const {data,record}=await loadVoidRecord(tx,ctx,target,'review')
 const blockers:VoidBlocker[]=[]
 const effects=['The record leaves active lists and totals. Its number, amounts, attachments and history remain stored.']
 async function references(label:string,query:ReturnType<typeof sql>) {
  const [row]=await tx.execute<{n:number}>(sql`select count(*)::int as n from (${query}) dependency`)
  if(row.n)blockers.push({code:'live_dependency',message:`Resolve ${row.n} linked ${label} first.`})
 }
 const tenant=ctx.tenantId,id=target.id
 if(isMilestoneParent(target.type))await milestoneCascadeImpact(tx,ctx,target.type,id,blockers,effects)
 switch(target.type) {
 case 'opportunity':
  await references('funnels',sql`select id from funnels where tenant_id=${tenant} and opportunity_id=${id} and deleted_at is null`)
  effects.push('No child funnel is silently closed or transferred.');break
 case 'funnel':
  await references('active quotations (approved, pending approval, or Won)',sql`select id from quotations where tenant_id=${tenant} and funnel_id=${id} and deleted_at is null and (status in ('pending_approval','approved','won') or exists(select 1 from projects p where p.tenant_id=${tenant} and p.quotation_id=quotations.id and p.deleted_at is null) or exists(select 1 from stage_approval_requests sar where sar.tenant_id=${tenant} and sar.won_quotation_id=quotations.id and sar.status='pending') or exists(select 1 from payment_milestones m where m.tenant_id=${tenant} and m.quotation_id=quotations.id and m.deleted_at is null and (m.status='invoiced' or exists(select 1 from finance_docs d where d.tenant_id=m.tenant_id and d.milestone_id=m.id and d.status<>'cancelled'))))`)
  await references('projects',sql`select id from projects where tenant_id=${tenant} and funnel_id=${id} and deleted_at is null`)
  await references('contracts',sql`select id from contracts where tenant_id=${tenant} and funnel_id=${id} and deleted_at is null`)
  await references('contract years',sql`select id from contract_years where tenant_id=${tenant} and funnel_id=${id} and deleted_at is null and status<>'cancelled'`)
  await references('purchase costs',sql`select id from deal_costs where tenant_id=${tenant} and funnel_id=${id} and deleted_at is null`)
  await references('intercompany relationships requiring reconciliation',sql`select id from intercompany_deal_parties where funnel_id=${id} union all select id from intercompany_deals where funnel_id=${id}`)
  effects.push('Unlinked draft, rejected, or expired quotations are voided with this Funnel. Parent Opportunity totals are recalculated; pending stage approvals are cancelled. Original stage and Won/Lost history remain.');break
 case 'quotation':
  if(data.status==='won')blockers.push({code:'won_quotation',message:'Undo Won on this quotation before voiding it.'})
  if(await pendingWonRequestFor(tx,tenant,id))blockers.push({code:'live_dependency',message:PENDING_WON_LOCK_MESSAGE})
  await references('projects',sql`select id from projects where tenant_id=${tenant} and quotation_id=${id} and deleted_at is null`)
  {
   const [msRow]=await tx.execute<{n:number;locked:number}>(sql`select count(*)::int as n, count(*) filter (where m.status='invoiced' or exists(select 1 from finance_docs d where d.tenant_id=m.tenant_id and d.milestone_id=m.id and d.status<>'cancelled'))::int as locked from payment_milestones m where m.tenant_id=${tenant} and m.quotation_id=${id} and m.deleted_at is null`)
   if(msRow?.locked)blockers.push({code:'live_dependency',message:`${msRow.locked} linked payment milestone(s) are invoiced or tied to finance documents. Resolve them first.`})
   else if(msRow?.n)effects.push(`Its ${msRow.n} pending payment milestone(s) are unlinked from this quotation and kept on the Funnel billing plan.`)
  }
  effects.push('The quotation is voided while the Funnel BOM and historical amounts remain unchanged.');break
 case 'project':
  await references('Sales Orders',sql`select id from sales_orders where tenant_id=${tenant} and project_id=${id} and status not in ('void','rejected')`)
  await references('finance documents',sql`select id from finance_docs where tenant_id=${tenant} and project_id=${id} and status<>'cancelled'`)
  if(data.intercompany_deal_id)blockers.push({code:'intercompany',message:'Reconcile the intercompany project before voiding it.'})
  effects.push('The project leaves delivery totals; its source quotation and funnel stay unchanged.');break
 case 'payment_milestone':
  await references('finance documents',sql`select id from finance_docs where tenant_id=${tenant} and milestone_id=${id} and status<>'cancelled'`)
  if(data.status==='invoiced'||data.invoice_number||data.invoice_date||data.so_number) {
    if(!ctx.can('finance.reverse'))blockers.push({code:'financial_review',message:'An authorised financial reviewer must reconcile the invoice history before voiding this milestone.'})
    effects.push('Invoice history is retained as a snapshot. This corrects the schedule only; it does not cancel an external invoice or refund money.')
  }
  effects.push(`Release ${data.amount} ${record.currency??''} from active project or quotation allocation; retain the original schedule amount.`);break
 case 'contract_year':
  if(data.status==='invoiced'&&!ctx.can('finance.reverse'))blockers.push({code:'financial_review',message:'An authorised financial reviewer must reconcile this invoiced contract year.'})
  effects.push(`Remove ${data.amount} ${data.currency??''} from active contract-year totals; preserve the historical amount.`);break
 case 'deal_cost':
  if(data.po_number&&!ctx.can('finance.reverse'))blockers.push({code:'financial_review',message:'An authorised financial reviewer must reconcile this purchase-order cost.'})
  effects.push(`Remove ${data.amount} ${data.currency??''} from active costs and its stored base cost from margin calculations. No supplier document is cancelled implicitly.`);break
 case 'contract':
  if(data.funnel_id)await references('contract years on the funnel',sql`select id from contract_years where tenant_id=${tenant} and funnel_id=${data.funnel_id} and deleted_at is null and status<>'cancelled'`)
  effects.push('The contract is archived; signatures and original terms remain stored.');break
 case 'account':
  await references('child accounts',sql`select id from accounts where tenant_id=${tenant} and (parent_account_id=${id} or end_user_account_id=${id}) and deleted_at is null`)
  for(const table of ['persons','opportunities','funnels','projects','contracts'])await references(table,sql`select id from ${sql.identifier(table)} where tenant_id=${tenant} and account_id=${id} and deleted_at is null`)
  await references('Bill To quotations',sql`select id from quotations where tenant_id=${tenant} and bill_to_account_id=${id} and deleted_at is null and status<>'void'`)
  await references('quotation line items',sql`select l.id from quotation_line_items l join quotations q on q.id=l.quotation_id and q.tenant_id=l.tenant_id where l.tenant_id=${tenant} and l.account_id=${id} and q.deleted_at is null and q.status<>'void'`)
  await references('funnel products',sql`select p.id from opportunity_products p join funnels f on f.id=p.funnel_id and f.tenant_id=p.tenant_id where p.tenant_id=${tenant} and p.account_id=${id} and f.deleted_at is null`)
  await references('payment milestones',sql`select id from payment_milestones where tenant_id=${tenant} and account_id=${id} and deleted_at is null`)
  effects.push('Shared customer/reseller records are archived only after active references are resolved.');break
 case 'person':
  await references('Attention quotations',sql`select id from quotations where tenant_id=${tenant} and attention_contact_id=${id} and deleted_at is null and status<>'void'`)
  await references('funnel contacts',sql`select id from funnels where tenant_id=${tenant} and deleted_at is null and primary_person_id=${id}`)
  await references('opportunity contacts',sql`select id from opportunities where tenant_id=${tenant} and deleted_at is null and (primary_person_id=${id} or owner_contact_id=${id} or power_sponsor_contact_id=${id})`)
  if(data.is_primary){
   const otherActive=await tx.execute<{id:string}>(sql`select id from persons where tenant_id=${tenant} and account_id=${data.account_id} and id<>${id} and deleted_at is null limit 1`)
   if(otherActive.length)blockers.push({code:'primary_contact',message:'Choose another primary contact before archiving this contact.'})
  }
  break
 case 'product':
  await references('quotation lines on live quotations',sql`select l.id from quotation_line_items l join quotations q on q.id=l.quotation_id and q.tenant_id=l.tenant_id where l.tenant_id=${tenant} and l.product_id=${id} and q.deleted_at is null and q.status<>'void'`)
  await references('active funnel products',sql`select p.id from opportunity_products p join funnels f on f.id=p.funnel_id and f.tenant_id=p.tenant_id where p.tenant_id=${tenant} and p.product_id=${id} and f.deleted_at is null`);break
 case 'lead': {
  const convertedAt=data.converted_at?String(data.converted_at):null
  if(data.converted_account_id)await references('converted accounts',convertedAt
   ?sql`select id from accounts where tenant_id=${tenant} and id=${data.converted_account_id} and deleted_at is null and created_at >= (${convertedAt}::timestamptz - interval '1 minute')`
   :sql`select id from accounts where tenant_id=${tenant} and id=${data.converted_account_id} and deleted_at is null`)
  if(data.converted_person_id)await references('converted contacts',sql`select id from persons where tenant_id=${tenant} and id=${data.converted_person_id} and deleted_at is null`)
  if(data.converted_opportunity_id)await references('converted deals',convertedAt
   ?sql`select id from funnels where tenant_id=${tenant} and id=${data.converted_opportunity_id} and deleted_at is null and created_at >= (${convertedAt}::timestamptz - interval '1 minute') union all select id from opportunities where tenant_id=${tenant} and id=${data.converted_opportunity_id} and deleted_at is null and created_at >= (${convertedAt}::timestamptz - interval '1 minute')`
   :sql`select id from funnels where tenant_id=${tenant} and id=${data.converted_opportunity_id} and deleted_at is null union all select id from opportunities where tenant_id=${tenant} and id=${data.converted_opportunity_id} and deleted_at is null`)
  break
 }
 default:throw new Error('Unsupported sales void target')
 }
 return {blockers,effects}
}

export async function executeSalesVoid(tx:Tx,ctx:ServerContext,target:VoidTarget,reason:string) {
 const {data}=await loadVoidRecord(tx,ctx,target,'review')
 const impact=await getSalesVoidImpact(tx,ctx,target)
 if(impact.blockers.length)throw new Error(impact.blockers.map(row=>row.message).join(' '))
 const table=voidEntityCatalog[target.type].table
 if(isMilestoneParent(target.type))await tx.execute(sql`update payment_milestones set deleted_at=now(),updated_at=now() where tenant_id=${ctx.tenantId} and ${sql.identifier(MILESTONE_PARENT_COLUMN[target.type])}=${target.id} and deleted_at is null`)
 if(target.type==='quotation') {
  // Preserve the Funnel billing plan: unlink uninvoiced milestones instead of deleting them.
  await tx.execute(sql`update payment_milestones set quotation_id=null,quotation_line_item_id=null,updated_at=now() where tenant_id=${ctx.tenantId} and quotation_id=${target.id} and deleted_at is null`)
  await tx.execute(sql`update quotations set status='void',deleted_at=now(),updated_at=now() where tenant_id=${ctx.tenantId} and id=${target.id}`)
 } else {
  await tx.execute(sql`update ${sql.identifier(table)} set deleted_at=now(),updated_at=now() where tenant_id=${ctx.tenantId} and id=${target.id}`)
 }
 if(target.type==='funnel') {
  await tx.execute(sql`update quotations set status='void',deleted_at=now(),updated_at=now() where tenant_id=${ctx.tenantId} and funnel_id=${target.id} and deleted_at is null and status in ('draft','rejected','expired')`)
  await tx.execute(sql`update funnel_void_requests set status='cancelled',decision_note=${`Superseded by completed record void: ${reason}`},decided_at=now() where tenant_id=${ctx.tenantId} and funnel_id=${target.id} and status='pending'`)
  await tx.execute(sql`update stage_approval_requests set status='cancelled',decision_note=${`Funnel voided: ${reason}`},decided_at=now(),updated_at=now() where tenant_id=${ctx.tenantId} and funnel_id=${target.id} and status='pending'`)
  await recomputeOpportunityTotal(tx,ctx.tenantId,String(data.opportunity_id))
 }
 if(target.type==='lead')await tx.execute(sql`update lead_conversion_approval_requests set status='cancelled',decision_note=${`Lead voided: ${reason}`},decided_at=now() where tenant_id=${ctx.tenantId} and lead_id=${target.id} and status='pending'`)
}
