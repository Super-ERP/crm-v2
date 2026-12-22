"use client"
import * as React from 'react'
import { ListFilter, Plus, X, ArrowUp, ArrowDown, ArrowUpDown, ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTitle, PopoverDescription, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {prepareColumnFilter,filterHasField,describeFilter} from '@/lib/table-controls/header-filters'
import {cn} from '@/lib/utils'
import { validateFilterTree, RELATIVE_PERIODS } from '@/lib/table-controls/filter-tree'
import type { FilterCondition, FilterGroup, FilterNode, TableFieldDefinition } from '@/lib/table-controls/types'
const words=(s:string)=>({some:'has a matching record',none:'has no matching record',every:'all records match (at least one)'}[s]??s.replaceAll('-',' '))
const BOOLEAN_OPTIONS=[{value:'true',label:'Yes'},{value:'false',label:'No'}] as const
const GROUP_LOGIC_OPTIONS=[{value:'and',label:'Match all (AND)'},{value:'or',label:'Match any (OR)'}] as const
const initialValue=(field:TableFieldDefinition)=>field.type==='collection'?{kind:'group',id:crypto.randomUUID(),logic:'and',children:[]}:field.type==='boolean'?true:''
function FilterChoices({field,value,onChange}:{field:TableFieldDefinition;value:unknown;onChange:(value:string[])=>void}){
 const [search,setSearch]=React.useState('')
 const selected=Array.isArray(value)?value.map(String):typeof value==='string'?value.split(',').filter(Boolean):[]
 const configured=field.options??[]
 const options=[...configured,...selected.filter(value=>!configured.some(option=>option.value===value)).map(value=>({value,label:`${value} (saved value)`}))]
 return <div className="min-w-40 flex-1 rounded-md border p-2">{options.length>6?<Input aria-label={`Search ${field.label} options`} placeholder="Search options…" value={search} onChange={event=>setSearch(event.target.value)} className="mb-2"/>:null}<div className="max-h-40 overflow-y-auto">{options.filter(option=>option.label.toLowerCase().includes(search.toLowerCase())).map(option=><label key={option.value} className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-1 hover:bg-muted"><input type="checkbox" className="size-4 accent-primary" checked={selected.includes(option.value)} onChange={event=>onChange(event.target.checked?[...selected,option.value]:selected.filter(value=>value!==option.value))}/><span className="break-words">{option.label}</span></label>)}</div></div>
}
export function AdvancedFilterEditor({fields,value,onApply,timezone,fieldId,title,sorting,onSort,align='left'}:{fields:readonly TableFieldDefinition[];value:FilterGroup;onApply:(tree:FilterGroup)=>void;timezone:string;fieldId?:string;title?:string;sorting?:false|'asc'|'desc';onSort?:(direction:false|'asc'|'desc')=>void;align?:'left'|'right'}) {
 const [open,setOpen]=React.useState(false),[draft,setDraft]=React.useState(value),[error,setError]=React.useState('')
 const available=fields.filter(f=>f.operators.length)
 function update(id:string,change:(node:FilterNode)=>FilterNode){setDraft(current=>{
  const visit=(node:FilterNode):FilterNode=>node.id===id?change(node):node.kind==='group'?{...node,children:node.children.map(visit)}:node
  return visit(current) as FilterGroup
 })}
 function remove(id:string){const visit=(node:FilterNode):FilterNode=>node.kind==='group'?{...node,children:node.children.filter(child=>child.id!==id).map(visit)}:node;setDraft(current=>visit(current) as FilterGroup)}
 function newRule():FilterCondition{const field=available.find(field=>field.id===fieldId)??available[0];return {kind:'condition',id:crypto.randomUUID(),fieldId:field.id,operator:field.operators[0],value:initialValue(field)}}
 function operand(rule:FilterCondition,field:TableFieldDefinition){
  const set=(value:unknown)=>update(rule.id,node=>({...node,value} as FilterCondition))
  const op=rule.operator,v=rule.value
  if(op==='empty'||op==='not-empty')return null
  if(field.type==='collection')return <div className="min-w-48 flex-1 rounded-md border p-2"><AdvancedFilterEditor fields={field.relationship!.fields} value={v as FilterGroup} onApply={set} timezone={timezone} title={`${field.label}: matching conditions`}/><p className="mt-1 text-xs text-muted-foreground">{(v as FilterGroup).children.length?describeFilter(v as FilterGroup,field.relationship!.fields):'Choose conditions for one related record.'}</p><p className="mt-1 text-xs text-muted-foreground">All conditions here apply to the same related record.</p></div>
  if(field.type==='boolean'){const boolVal=String(v??'true');const boolLabel=BOOLEAN_OPTIONS.find(option=>option.value===boolVal)?.label??'Yes';return <Select value={boolVal} onValueChange={next=>{if(next)set(next==='true')}} items={BOOLEAN_OPTIONS}><SelectTrigger aria-label={`${field.label} value`} className="min-w-24"><SelectValue>{boolLabel}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{BOOLEAN_OPTIONS.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>}
  if(op==='relative'){const periodItems=[{value:'__none__',label:'Choose period'},...RELATIVE_PERIODS.map(period=>({value:period,label:words(period)}))];const periodVal=v?String(v):'__none__';const periodLabel=periodItems.find(option=>option.value===periodVal)?.label??'Choose period';return <Select value={periodVal} onValueChange={next=>set(!next||next==='__none__'?'':next)} items={periodItems}><SelectTrigger aria-label="Relative date period" className="min-w-36"><SelectValue>{periodLabel}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{periodItems.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>}
  if(op==='any-of'||op==='none-of')return field.options?.length?<FilterChoices field={field} value={v} onChange={set}/>:<Input className="min-w-32 flex-1" aria-label={`${field.label} values separated by commas`} placeholder="Values, separated by commas" value={Array.isArray(v)?v.join(','):String(v??'')} onChange={e=>set(e.target.value)}/>
  if(field.type==='money'){
   const money=(v&&typeof v==='object'?v:{currency:'',amount:'',min:'',max:''}) as Record<string,unknown>
   return <div className="flex flex-wrap gap-2"><Input className="w-20" aria-label="Currency" placeholder="MYR" value={String(money.currency??'')} maxLength={3} onChange={e=>set({...money,currency:e.target.value.toUpperCase()})}/>{(op==='between'?['min','max']:['amount']).map(key=><Input key={key} className="w-28" inputMode="decimal" aria-label={`${field.label} ${key}`} placeholder={key} value={String(money[key]??'')} onChange={e=>set({...money,[key]:e.target.value})}/>)}</div>
  }
  if(op==='between')return <div className="flex flex-wrap items-center gap-2">{[0,1].map(index=><Input key={index} className="w-36" type={field.type==='date'?'date':'text'} aria-label={`${field.label} ${index?'to':'from'}`} value={Array.isArray(v)?String(v[index]??''):''} onChange={e=>{const range=Array.isArray(v)?[...v]:['',''];range[index]=e.target.value;set(range)}}/>)}</div>
  return <Input className="min-w-32 flex-1" type={field.type==='date'&&op!=='year'?'date':'text'} inputMode={field.type==='number'||op==='year'?'numeric':undefined} aria-label={`${field.label} value`} placeholder={op==='year'?'2026':'Value'} value={String(v??'')} onChange={e=>set(e.target.value)}/>
 }
 function renderGroup(group:FilterGroup,depth:number):React.ReactNode{
  const fieldItems=available.map(field=>({value:field.id,label:field.label}))
  const logicLabel=GROUP_LOGIC_OPTIONS.find(option=>option.value===group.logic)?.label??'Match all (AND)'
  return <div className="space-y-3 border-l border-border pl-3" key={group.id}>
  <div className="flex items-center gap-2"><span className="text-sm text-muted-foreground">Match</span><Select value={group.logic} onValueChange={next=>{if(next)update(group.id,node=>({...node,logic:next as 'and'|'or'} as FilterGroup))}} items={GROUP_LOGIC_OPTIONS}><SelectTrigger aria-label="Filter group logic" className="min-w-36"><SelectValue>{logicLabel}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{GROUP_LOGIC_OPTIONS.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select><span className="text-sm text-muted-foreground">conditions</span>{depth>1?<Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Remove group" onClick={()=>remove(group.id)}><X/></Button>:null}</div>
  {group.children.map(node=>{if(node.kind==='group')return renderGroup(node,depth+1);const currentField=available.find(f=>f.id===node.fieldId);const operatorItems=(currentField?.operators??[]).map(op=>({value:op,label:words(op)}));const currentFieldLabel=currentField?.label??node.fieldId;const currentOpLabel=operatorItems.find(option=>option.value===node.operator)?.label??words(node.operator);return <div className="flex flex-wrap items-start gap-2" key={node.id}>
   <Select value={node.fieldId} onValueChange={next=>{if(!next)return;const field=available.find(f=>f.id===next);if(!field)return;update(node.id,()=>({...node,fieldId:field.id,operator:field.operators[0],value:initialValue(field)}))}} items={fieldItems}><SelectTrigger aria-label="Filter field" className="min-w-32"><SelectValue>{currentFieldLabel}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{fieldItems.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>
   <Select value={node.operator} onValueChange={next=>{if(!next)return;update(node.id,()=>({...node,operator:next as FilterCondition['operator'],value:currentField?.type==='collection'?(node.value&&typeof node.value==='object'&&'kind' in node.value&&node.value.kind==='group'?node.value:initialValue(currentField)):''}))}} items={operatorItems}><SelectTrigger aria-label="Filter operator" className="min-w-28"><SelectValue>{currentOpLabel}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{operatorItems.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select>
   {currentField?operand(node,currentField):null}
   <Button variant="ghost" size="icon-sm" aria-label="Remove condition" onClick={()=>remove(node.id)}><X/></Button>
  </div>})}
  <div className="flex gap-2"><Button variant="outline" size="sm" disabled={!available.length} onClick={()=>update(group.id,node=>({...node,children:[...(node as FilterGroup).children,newRule()]} as FilterGroup))}><Plus/>Add condition</Button><Button variant="ghost" size="sm" disabled={depth>=5} onClick={()=>update(group.id,node=>({...node,children:[...(node as FilterGroup).children,{kind:'group',id:crypto.randomUUID(),logic:'and',children:[newRule()]}]} as FilterGroup))}><Plus/>Add group</Button></div>
 </div>}
 function apply(){try{
  const number=(v:unknown)=>typeof v==='string'&&!v.trim()?NaN:Number(v)
  const coerce=(node:FilterNode):FilterNode=>{
   if(node.kind==='group')return {...node,children:node.children.map(coerce)}
   const field=fields.find(f=>f.id===node.fieldId),op=node.operator
   let v=node.value
   if(op==='empty'||op==='not-empty')return {...node,value:undefined}
   if(op==='any-of'||op==='none-of')v=Array.isArray(v)?v:String(v??'').split(',').map(s=>s.trim()).filter(Boolean)
   else if(field?.type==='boolean'&&typeof v!=='boolean')v=true
   else if(field?.type==='number'||op==='year')v=Array.isArray(v)?v.map(number):number(v)
   else if(field?.type==='money'&&v&&typeof v==='object'){const m=v as Record<string,unknown>;v=op==='between'?{currency:m.currency,min:number(m.min),max:number(m.max)}:{currency:m.currency,amount:number(m.amount)}}
   return {...node,value:v}
  }
  onApply(validateFilterTree(coerce(draft),fields));setOpen(false)
 }catch(e){setError(e instanceof Error?e.message:'Check the filter values.')}}
 const active=fieldId?filterHasField(value,fieldId):value.children.length>0
 const isToolbar=!fieldId&&!title
 return <Popover open={open} onOpenChange={next=>{if(next){const field=available.find(field=>field.id===fieldId);setDraft(field?prepareColumnFilter(value,field,crypto.randomUUID()):value);setError('')}setOpen(next)}}>
  <PopoverTrigger render={isToolbar?<Button variant="outline" aria-label="Edit filters" className={cn('min-w-0 max-w-full shrink',active&&'border-primary/40 text-primary')}><ListFilter className="size-4 shrink-0"/><span>Filters</span>{value.children.length>0?<Badge variant="secondary" className="ml-0.5 rounded px-1.5 text-xs">{value.children.length}</Badge>:null}</Button>:<Button variant="ghost" size="sm" aria-label={fieldId?`Sort and filter ${title}`:title?`Edit filter: ${title}`:'Edit filters'} className={cn(fieldId?(align==='right'?'w-full justify-end -mr-2 min-h-9 max-w-full px-2':'-ml-2 min-h-9 max-w-full justify-start px-2'):'min-h-9 min-w-0 max-w-full shrink',active&&'text-primary')}><span className="min-w-0 truncate">{title??'Filters'}</span>{active?<ListFilter className="size-3.5 shrink-0"/>:sorting==='asc'?<ArrowUp className="size-3.5 shrink-0"/>:sorting==='desc'?<ArrowDown className="size-3.5 shrink-0"/>:onSort?<ArrowUpDown className="size-3.5 shrink-0 text-muted-foreground"/>:<ChevronDown className="size-3.5 shrink-0"/>}</Button>}/>
  <PopoverContent align="start" className="w-[min(42rem,calc(100vw-2rem))] max-h-[min(42rem,80dvh)] gap-4 overflow-y-auto p-4">
   <div><PopoverTitle>{title?`${title} · Sort and filter`:'Filters'}</PopoverTitle><PopoverDescription>Match all conditions, or match any. Dates use {timezone}.</PopoverDescription></div>
   {onSort?<div className="flex flex-wrap gap-2 border-b pb-3"><Button size="sm" variant={sorting==='asc'?'secondary':'ghost'} onClick={()=>onSort('asc')}><ArrowUp/>Ascending</Button><Button size="sm" variant={sorting==='desc'?'secondary':'ghost'} onClick={()=>onSort('desc')}><ArrowDown/>Descending</Button>{sorting?<Button size="sm" variant="ghost" onClick={()=>onSort(false)}>Clear sort</Button>:null}</div>:null}
   {renderGroup(draft,1)}
   {error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}
   <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap justify-end gap-2 border-t bg-popover p-3"><Button variant="ghost" onClick={()=>setDraft({...value,children:[]})}>Clear filters</Button><Button variant="outline" onClick={()=>setOpen(false)}>Cancel</Button><Button onClick={()=>apply()}>Apply filters</Button></div>
  </PopoverContent>
 </Popover>
}
