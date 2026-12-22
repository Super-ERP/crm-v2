import { z } from "zod"

export const VOID_ENTITY_TYPES = ['lead','account','person','product','opportunity','funnel','quotation','project','payment_milestone','sales_order','finance_doc','contract','contract_year','deal_cost'] as const
export type VoidEntityType = typeof VOID_ENTITY_TYPES[number]
export const voidTargetSchema=z.object({type:z.enum(VOID_ENTITY_TYPES),id:z.string().uuid()}).strict()
export type VoidTarget=z.infer<typeof voidTargetSchema>
export type VoidRecord=VoidTarget & {label:string;href:string|null;ownerMemberId:string|null;status:string|null;updatedAt:string|null;currency?:string|null;amount?:string|null}
export type VoidBlockerRecord={id:string;type:string;label:string;href:string|null}
export type VoidBlocker={code:string;message:string;records?:VoidBlockerRecord[];moreCount?:number}
export type VoidImpact={target:VoidRecord;blockers:VoidBlocker[];effects:string[];requiredPermissions?:string[];fingerprint:string}
export const recordVoidRequestSchema=z.object({target:voidTargetSchema,reason:z.string().trim().min(1,'Enter a reason').max(1000),fingerprint:z.string().regex(/^[a-f0-9]{64}$/)}).strict()
export const VOID_ENTITY_LABELS:Record<VoidEntityType,string>={lead:'Lead',account:'Account',person:'Contact',product:'Product',opportunity:'Opportunity',funnel:'Funnel',quotation:'Quotation',project:'Project',payment_milestone:'Payment milestone',sales_order:'Sales Order',finance_doc:'Finance document',contract:'Contract',contract_year:'Contract year',deal_cost:'Purchase cost'}
/** Funnels and Opportunities carry a PPVVC free-text `value` column; the void
 *  impact must show their monetary amount instead, never that text. */
export function voidMonetaryAmount(type:VoidEntityType,data:Record<string,unknown>,currency:string|null):{amount:string;currency:string|null}|null {
 const text=(value:unknown)=>value==null||value===''?'':String(value)
 if(type==='funnel')return {amount:text(data.amount??data.estimated_amount),currency}
 if(type!=='opportunity')return null
 const totals=Array.isArray(data.estimated_totals_by_currency)?data.estimated_totals_by_currency as {currency?:string;total?:string}[]:[]
 const single=totals.length===1?totals[0]:null
 return {amount:text(data.total_estimated_funnel_amount??single?.total),currency:currency??single?.currency??null}
}
