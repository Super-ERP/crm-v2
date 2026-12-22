import "server-only"
import { createHash } from 'node:crypto'
import { and,eq,sql } from 'drizzle-orm'
import type { Tx } from '@/db'
import type { ServerContext } from '@/lib/server-context'
import { recordVoidRequests } from '@/db/schema'
import { recordVoidRequestSchema, type VoidTarget,type VoidImpact,voidMonetaryAmount } from '@/lib/record-void'
import { validateVoidDecision } from '@/lib/funnel-void'
import { loadVoidRecord,canRequestRecordVoid } from './record-void-registry'
import { canManageAllRecords } from '@/lib/access-scope'
import { getSalesVoidImpact,executeSalesVoid } from './record-void-sales'
import { getFinanceVoidImpact,executeFinanceVoid } from './record-void-finance'
import { lockRecordVoidGraph } from './record-void-lock'
import { writeAudit } from '@/server/audit'
import { enqueueNotification, enqueueNotificationsForMembers, lookupMemberName } from '@/server/services/notifications'

export async function activeVoidMembers(tx:Tx,ctx:ServerContext) {
 const rows=await tx.execute<{id:string;keys:string[]}>(sql`select m.id,array_agg(distinct p.key) as keys from member m
 join membership_profiles mp on mp.member_id=m.id and mp.tenant_id=m.organization_id
 join roles r on r.tenant_id=m.organization_id and r.id in (
  select mr.role_id from member_roles mr where mr.member_id=m.id and mr.tenant_id=m.organization_id
  union all
  select mp.role_id where not exists (select 1 from member_roles mr where mr.member_id=m.id and mr.tenant_id=m.organization_id)
 )
 join role_permissions rp on rp.role_id=r.id and rp.tenant_id=m.organization_id join permissions p on p.id=rp.permission_id
 where m.organization_id=${ctx.tenantId} and mp.status='active' group by m.id`)
 return rows.map(row=>{const permissions=new Set(row.keys);return {...ctx,memberId:row.id,isSuperadmin:false,permissions,can:(key:string)=>permissions.has(key)} as ServerContext})
}
const INVOICED_PARENT_COLUMN={funnel:'funnel_id',quotation:'quotation_id',project:'project_id'} as const
async function hasLinkedInvoicedMilestones(tx:Tx,tenantId:string,target:VoidTarget):Promise<boolean> {
 if(!(target.type in INVOICED_PARENT_COLUMN))return false
 const column=sql.identifier(INVOICED_PARENT_COLUMN[target.type as keyof typeof INVOICED_PARENT_COLUMN])
 const [row]=await tx.execute<{linked:boolean}>(sql`select exists(select 1 from payment_milestones m where m.tenant_id=${tenantId} and m.${column}=${target.id} and m.deleted_at is null and (m.status='invoiced' or m.invoice_number is not null or m.invoice_date is not null or m.so_number is not null)) as linked`)
 return !!row?.linked
}
const VOLATILE_FINGERPRINT_KEYS=new Set(['updated_at','updatedAt','created_at','createdAt','notes','description'])
function semanticVoidData(data:Record<string,unknown>) {
 const out:Record<string,unknown>={}
 for(const [key,value] of Object.entries(data))if(!VOLATILE_FINGERPRINT_KEYS.has(key))out[key]=value
 return out
}
export async function getRecordVoidImpact(tx:Tx,ctx:ServerContext,target:VoidTarget,mode:'request'|'review'='request'):Promise<VoidImpact> {
 const loaded=await loadVoidRecord(tx,ctx,target,mode)
 // Permission requirements belong to the eventual reviewer, not the salesperson.
 // Execution adapters still enforce the real reviewer's reversal capability.
 const previewCtx={...ctx,can:(key:string)=>key==='finance.reverse'||ctx.can(key)}
 const adapter=(target.type==='finance_doc'||target.type==='sales_order')?getFinanceVoidImpact:getSalesVoidImpact
 const impact=await adapter(tx,previewCtx,target)
 const invoicedCascade=await hasLinkedInvoicedMilestones(tx,ctx.tenantId,target)
 const requiresFinance = (target.type==='finance_doc'&&loaded.data.status!=='draft') ||
 invoicedCascade ||
 (target.type==='payment_milestone'&&(loaded.data.status==='invoiced'||!!loaded.data.invoice_number||!!loaded.data.invoice_date||!!loaded.data.so_number)) ||
 (target.type==='contract_year'&&loaded.data.status==='invoiced') || (target.type==='deal_cost'&&!!loaded.data.po_number)
 if(requiresFinance)impact.effects.push('Requires an authorised financial reversal reviewer. No external payment or refund is executed by this action.')
 const fingerprint=createHash('sha256').update(JSON.stringify({type:target.type,data:semanticVoidData(loaded.data),blockers:impact.blockers,effects:impact.effects})).digest('hex')
 const monetary=voidMonetaryAmount(target.type,loaded.data,loaded.record.currency??null)
 return {target:monetary?{...loaded.record,...monetary}:loaded.record,...impact,requiredPermissions:requiresFinance?['finance.reverse']:[],fingerprint}
}
export async function canReviewRecordVoid(tx:Tx,ctx:ServerContext,target:VoidTarget,allowInactive=false) {
 if((!ctx.memberId&&!ctx.isSuperadmin)||(!ctx.isSuperadmin&&!ctx.can('record.void.approve')))return false
 try {
  const {data}=await loadVoidRecord(tx,ctx,target,'review',allowInactive)
  if(target.type==='sales_order'&&!ctx.isSuperadmin&&!ctx.can('sales_order.approve'))return false
  if(target.type==='finance_doc'&&!ctx.isSuperadmin&&!ctx.can('finance.manage'))return false
  const invoicedCascade=await hasLinkedInvoicedMilestones(tx,ctx.tenantId,target)
  if((target.type==='finance_doc'&&data.status!=='draft'||invoicedCascade||target.type==='payment_milestone'&&(data.status==='invoiced'||data.invoice_number||data.invoice_date||data.so_number)||target.type==='contract_year'&&data.status==='invoiced'||target.type==='deal_cost'&&data.po_number)&&!ctx.isSuperadmin&&!ctx.can('finance.reverse'))return false
  return true
 } catch { return false }
}
export async function requestRecordVoid(tx:Tx,ctx:ServerContext,input:unknown,outboxIds?:string[]):Promise<{requestId:string;completedDirectly:boolean}> {
 const value=recordVoidRequestSchema.parse(input)
 if(!ctx.memberId)throw new Error('FORBIDDEN')
 await lockRecordVoidGraph(tx,ctx.tenantId)
 const impact=await getRecordVoidImpact(tx,ctx,value.target)
 if(impact.fingerprint!==value.fingerprint)throw new Error('Record or linked records changed. Refresh the impact before submitting.')
 if(impact.blockers.length)throw new Error(impact.blockers.map(row=>row.message).join(' '))
 const eligibleReviewerIds:string[]=[]
 for(const reviewer of await activeVoidMembers(tx,ctx)) {
  if(reviewer.memberId&&reviewer.memberId!==ctx.memberId&&await canReviewRecordVoid(tx,reviewer,value.target)){eligibleReviewerIds.push(reviewer.memberId)}
 }
 const [pending]=await tx.select({id:recordVoidRequests.id}).from(recordVoidRequests).where(and(eq(recordVoidRequests.tenantId,ctx.tenantId),eq(recordVoidRequests.entityType,value.target.type),eq(recordVoidRequests.entityId,value.target.id),eq(recordVoidRequests.status,'pending')))
 if(pending)throw new Error('A void request is already awaiting review')
 if(!eligibleReviewerIds.length) {
  if(await canReviewRecordVoid(tx,ctx,value.target)) {
   if(value.target.type==='payment_milestone')throw new Error('Payment milestones can no longer be voided on their own.')
   if(value.target.type==='finance_doc'||value.target.type==='sales_order')await executeFinanceVoid(tx,ctx,value.target,value.reason)
   else await executeSalesVoid(tx,ctx,value.target,value.reason)
   const [request]=await tx.insert(recordVoidRequests).values({tenantId:ctx.tenantId,entityType:value.target.type,entityId:value.target.id,requesterMemberId:ctx.memberId,reason:value.reason,impact,status:'approved',decidedByMemberId:ctx.memberId,decidedAt:new Date(),decisionNote:'Direct void (sole eligible reviewer)'}).returning({id:recordVoidRequests.id})
   await writeAudit(tx,ctx,{action:'record.void_completed',entityType:'record_void_request',entityId:request.id,before:impact,after:{target:value.target,reason:value.reason,soloReviewerFallback:true}})
   return {requestId:request.id,completedDirectly:true}
  }
  throw new Error('No other active authorised reviewer has access to this record. Ask an administrator to configure Sales Admin or financial reversal permissions.')
 }
 const [request]=await tx.insert(recordVoidRequests).values({tenantId:ctx.tenantId,entityType:value.target.type,entityId:value.target.id,requesterMemberId:ctx.memberId,reason:value.reason,impact}).returning({id:recordVoidRequests.id})
 await writeAudit(tx,ctx,{action:'record.void_requested',entityType:'record_void_request',entityId:request.id,after:{target:value.target,label:impact.target.label,reason:value.reason,impact}})
 const requesterName=await lookupMemberName(tx,ctx.tenantId,ctx.memberId)
 const {outboxIds:queued}=await enqueueNotificationsForMembers(tx,eligibleReviewerIds,{
  tenantId:ctx.tenantId,
  actorMemberId:ctx.memberId,
  kind:'sales_admin.check_requested',
  title:`Sales Admin check: void ${impact.target.label}`,
  body:`${requesterName} requested to void "${impact.target.label}".`,
  href:`/approvals?tab=incoming&kind=record_void&id=${request.id}`,
  entityType:'record_void_request',
  entityId:request.id,
  sendEmail:true,
  emailSubject:`[Sales Admin Check] Void request: ${impact.target.label}`,
  emailCtaLabel:'Review void request',
  emailDetails:[
   {label:'Record',value:impact.target.label},
   {label:'Type',value:value.target.type.replaceAll('_',' ')},
   {label:'Requested By',value:requesterName},
   {label:'Reason',value:value.reason},
  ],
 })
 if(outboxIds)outboxIds.push(...queued)
 return {requestId:request.id,completedDirectly:false}
}
export async function decideRecordVoid(tx:Tx,ctx:ServerContext,input:{requestId:string;approve:boolean;note:string;fingerprint?:string},outboxIds?:string[]) {
 if((!ctx.memberId&&!ctx.isSuperadmin)||(!ctx.isSuperadmin&&!ctx.can('record.void.approve')))throw new Error('FORBIDDEN')
 await lockRecordVoidGraph(tx,ctx.tenantId)
 const [request]=await tx.select().from(recordVoidRequests).where(and(eq(recordVoidRequests.tenantId,ctx.tenantId),eq(recordVoidRequests.id,input.requestId))).for('update')
 if(!request)throw new Error('Request not available')
 const note=validateVoidDecision(request,ctx.memberId??null,input.approve,input.note)
 const target={type:request.entityType,id:request.entityId}
 // Rejection remains possible if source was archived/reassigned after submission;
 // reviewer still needs current read/record scope and financial capability.
 if(!await canReviewRecordVoid(tx,ctx,target,true))throw new Error('FORBIDDEN: reviewer permissions changed')
 if(input.approve) {
  if(target.type==='payment_milestone')throw new Error('Payment milestones can no longer be voided on their own. Reject or cancel this legacy request instead.')
  if(!await canReviewRecordVoid(tx,ctx,target))throw new Error('FORBIDDEN: reviewer permissions changed')
  const impact=await getRecordVoidImpact(tx,ctx,target,'review')
  if(impact.fingerprint!==input.fingerprint)throw new Error('Impact changed. Refresh and review it before approving.')
  if(impact.target.ownerMemberId!==request.impact.target.ownerMemberId)throw new Error('Record owner changed. Reject this request and ask the new owner to resubmit.')
  const requester=(await activeVoidMembers(tx,ctx)).find(member=>member.memberId===request.requesterMemberId)
  if(!requester||!canRequestRecordVoid(requester,target.type))throw new Error('Requester is no longer active or authorised. Reject this request.')
  await loadVoidRecord(tx,requester,target,'request')
  if(impact.blockers.length)throw new Error(impact.blockers.map(row=>row.message).join(' '))
  if(target.type==='finance_doc'||target.type==='sales_order')await executeFinanceVoid(tx,ctx,target,request.reason)
  else await executeSalesVoid(tx,ctx,target,request.reason)
  await writeAudit(tx,ctx,{action:'record.void_completed',entityType:'record_void_request',entityId:request.id,before:request.impact,after:{target,reason:request.reason,reviewedImpact:impact}})
 }
 await tx.update(recordVoidRequests).set({status:input.approve?'approved':'rejected',decisionNote:note,decidedByMemberId:ctx.memberId??null,decidedAt:new Date()}).where(eq(recordVoidRequests.id,request.id))
 await writeAudit(tx,ctx,{action:input.approve?'record.void_approved':'record.void_rejected',entityType:'record_void_request',entityId:request.id,after:{target,requesterMemberId:request.requesterMemberId,note}})
 const label=request.impact?.target?.label??request.entityId
 const deciderName=ctx.memberId?await lookupMemberName(tx,ctx.tenantId,ctx.memberId):'Platform Admin'
 const {outboxId}=await enqueueNotification(tx,{
  tenantId:ctx.tenantId,
  recipientMemberId:request.requesterMemberId,
  actorMemberId:ctx.memberId??null,
  kind:'approval.decided',
  title:`Void request ${input.approve?'approved':'rejected'}: ${label}`,
  body:`${deciderName} ${input.approve?'approved':'rejected'} your void request for "${label}".`,
  href:`/approvals?tab=mine&kind=record_void&id=${request.id}`,
  entityType:'record_void_request',
  entityId:request.id,
  sendEmail:true,
  emailSubject:`[${input.approve?'Approved':'Rejected'}] Void request: ${label}`,
  emailCtaLabel:'View request',
  emailDetails:[
   {label:'Record',value:label},
   {label:'Decision',value:input.approve?'Approved':'Rejected'},
   ...(note?[{label:'Note',value:note}]:[]),
  ],
 })
 if(outboxId&&outboxIds)outboxIds.push(outboxId)
 return target
}
export async function cancelRecordVoid(tx:Tx,ctx:ServerContext,requestId:string,note?:string) {
 if(!ctx.memberId&&!ctx.isSuperadmin)throw new Error('FORBIDDEN')
 await lockRecordVoidGraph(tx,ctx.tenantId)
 const [request]=await tx.select().from(recordVoidRequests).where(and(eq(recordVoidRequests.tenantId,ctx.tenantId),eq(recordVoidRequests.id,requestId))).for('update')
 if(!request)throw new Error('Request not available')
 if(request.status!=='pending')throw new Error('Request already decided')
 if(request.requesterMemberId!==ctx.memberId&&!canManageAllRecords(ctx)&&!ctx.isSuperadmin) {
  throw new Error('Only the requester or an administrator can cancel this request')
 }
 const cancelledByAdmin=request.requesterMemberId!==ctx.memberId
 const decisionNote=note?.trim()||(cancelledByAdmin?'Cancelled by administrator':null)
 await tx.update(recordVoidRequests).set({status:'cancelled',decidedAt:new Date(),decidedByMemberId:ctx.memberId??null,decisionNote}).where(eq(recordVoidRequests.id,request.id))
 await writeAudit(tx,ctx,{action:'record.void_cancelled',entityType:'record_void_request',entityId:request.id,after:{target:{type:request.entityType,id:request.entityId},cancelledByAdmin,decisionNote}})
 return {entityType:request.entityType,entityId:request.entityId}
}
