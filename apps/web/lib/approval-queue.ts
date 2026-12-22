import { z } from 'zod'
import type { LinkAccess } from '@/lib/record-link-access'
import type { ApprovalRow } from '@/app/(app)/approvals/actions'
import type { QuotationApprovalRow } from '@/app/(app)/approvals/quotation-actions'
import type { LeadConversionApprovalRow } from '@/app/(app)/approvals/lead-conversion-actions'

import type { FunnelVoidApprovalRow } from '@/app/(app)/approvals/void-actions'

import type { UniversalVoidRow } from '@/app/(app)/_shared/record-void-actions'
import type { FunnelCreationApprovalRow } from '@/app/(app)/approvals/funnel-creation-actions'
import type { SalesOrderApprovalRow } from '@/app/(app)/approvals/sales-order-actions'
import type { ReversalApprovalRow } from '@/app/(app)/approvals/reversal-actions'

export const APPROVAL_KINDS = ['lead','funnel_create','quotation','stage','sales_order','reversal','void','record_void'] as const
export type ApprovalKind = typeof APPROVAL_KINDS[number]
export type ApprovalOrder = 'oldest'|'newest'
export type QueuePosition = { kind:ApprovalKind; id:string; queueSortKey:string }
const positionSchema=z.object({kind:z.enum(APPROVAL_KINDS),id:z.string().uuid(),queueSortKey:z.string().regex(/^-?\d{1,20}$/)}).strict()
export type ApprovalQueueRead = { order:ApprovalOrder; id?:string; search?:string; cursor?:QueuePosition|null }
export type ApprovalQueueMeta = { queueSortKey?:string }
export type ApprovalQueueItem = QueuePosition & (
 {kind:'record_void';row:UniversalVoidRow}|{kind:'funnel_create';row:FunnelCreationApprovalRow}|{kind:'void';row:FunnelVoidApprovalRow}|{kind:'stage';row:ApprovalRow}|{kind:'quotation';row:QuotationApprovalRow}|{kind:'lead';row:LeadConversionApprovalRow}|{kind:'sales_order';row:SalesOrderApprovalRow}|{kind:'reversal';row:ReversalApprovalRow}
)
export type ApprovalQueuePage = { items:ApprovalQueueItem[]; counts:Record<ApprovalKind,number>; hasNextPage:boolean; nextCursor:string|null; asOf?:string; links?:LinkAccess }
export const approvalQueueInputSchema=z.object({tab:z.enum(['incoming','mine']).default('incoming'),type:z.enum(['all',...APPROVAL_KINDS]).default('all'),order:z.enum(['oldest','newest']).default('newest'),search:z.string().trim().max(200).default(''),id:z.string().uuid().optional(),cursor:z.string().max(512).nullable().optional()}).strict()
export type ApprovalQueueInput=z.input<typeof approvalQueueInputSchema>
export function encodeApprovalCursor(row:QueuePosition):string {
 return btoa(JSON.stringify({kind:row.kind,id:row.id,queueSortKey:row.queueSortKey}))
}
export function decodeApprovalCursor(value:string):QueuePosition {
 if(value.length>512)throw new Error('Invalid approval cursor')
 try{return positionSchema.parse(JSON.parse(atob(value)))}catch{throw new Error('Invalid approval cursor')}
}
export function validateApprovalQueueRead(input:ApprovalQueueRead):ApprovalQueueRead {
 return {order:z.enum(['oldest','newest']).parse(input.order),...(input.id?{id:z.string().uuid().parse(input.id)}:{}),search:z.string().trim().max(200).parse(input.search??''),cursor:input.cursor?positionSchema.parse(input.cursor):null}
}
export function mergeApprovalQueue<T extends QueuePosition>(rows:T[],order:ApprovalOrder):T[] {
 return [...rows].sort((a,b)=>{
  const ta=BigInt(a.queueSortKey),tb=BigInt(b.queueSortKey)
  const n=ta<tb?-1:ta>tb?1:a.id<b.id?-1:a.id>b.id?1:a.kind<b.kind?-1:a.kind>b.kind?1:0
  return order==='oldest'?n:-n
 })
}
/** A request opened from a direct link; `item` is null when it is not in the viewer's queue. */
export type LinkedApproval = { key:string; item:ApprovalQueueItem|null; links?:LinkAccess }
/** Pick the request to review. A direct link never falls back to a different request. */
export function selectApproval(items:ApprovalQueueItem[],selectedKey:string|null,linked:LinkedApproval|null):{item:ApprovalQueueItem|undefined;unavailable:boolean} {
 const match=items.find(item=>`${item.kind}:${item.id}`===selectedKey)
 if(match)return {item:match,unavailable:false}
 if(linked&&linked.key===selectedKey)return {item:linked.item??undefined,unavailable:!linked.item}
 return {item:items[0],unavailable:false}
}
export const APPROVAL_TYPE_LABELS:Record<ApprovalKind,string>={lead:'Lead conversion',funnel_create:'New Funnel',quotation:'Quotation',stage:'Funnel stage',sales_order:'Sales Order',reversal:'Reversal',void:'Funnel void',record_void:'Record void'}
export function approvalItemTitle(item:ApprovalQueueItem):string {
 return item.kind==='record_void'?item.row.impact.target.label:item.kind==='quotation'?item.row.quoteNumber:item.kind==='lead'?item.row.leadName:item.kind==='funnel_create'?item.row.funnelName:item.kind==='sales_order'?(item.row.soNumber??item.row.projectName):item.kind==='reversal'?item.row.entityLabel:item.row.opportunityName
}
/** Object tile shown for each request type in the queue and review header. */
export function approvalObjectKind(kind:ApprovalKind):'funnel'|'lead'|'quotation'|'salesOrder' {
 return kind==='lead'?'lead':kind==='quotation'?'quotation':kind==='sales_order'?'salesOrder':'funnel'
}
