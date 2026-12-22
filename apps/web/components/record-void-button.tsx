"use client"

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem,DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { previewRecordVoid,submitRecordVoid,listRelatedVoidRecords } from '@/app/(app)/_shared/record-void-actions'
import { isCleanVoidEntityType, previewVoidImpact, requestVoid } from '@/lib/api-v2/client'
import { VOID_ENTITY_LABELS, type VoidTarget,type VoidImpact,type VoidRecord } from '@/lib/record-void'
import type { RelatedVoidCursor } from '@/server/services/related-void-records'

export function VoidImpactDetails({impact}:{impact:VoidImpact}) {
 return <div className="grid gap-3 text-sm"><p className="font-medium">{impact.target.label}</p>{impact.target.amount&&impact.target.currency?<p>{impact.target.amount} {impact.target.currency}</p>:null}<ul className="list-disc space-y-1 pl-5">{impact.effects.map(effect=><li key={effect}>{effect}</li>)}</ul>{impact.blockers.length?<div className="rounded-md border border-destructive/30 bg-destructive/5 p-3"><p className="font-medium text-destructive">Resolve before voiding</p><ul className="mt-1 space-y-2 pl-0">{impact.blockers.map((blocker,index)=><li key={`${blocker.code}-${index}`} className="grid gap-1"><span>{blocker.message}</span>{blocker.records?.length?<span className="flex flex-wrap gap-1.5">{blocker.records.map(rec=>rec.href?<Link key={`${rec.type}-${rec.id}`} href={rec.href} className="rounded border bg-background px-2 py-0.5 text-xs font-medium text-foreground hover:underline">{rec.label} ↗</Link>:<span key={`${rec.type}-${rec.id}`} className="rounded border bg-background px-2 py-0.5 text-xs">{rec.label}</span>)}{blocker.moreCount?<span className="self-center text-xs text-muted-foreground">+{blocker.moreCount} more</span>:null}</span>:null}</li>)}</ul></div>:null}</div>
}

/** Record-local More menu. The same reviewed Void dialog handles every target. */
export function RecordVoidButton({target,allowVoid=true,allowRelated=target.type==='account'||target.type==='funnel',menuItems,actionLabel='More record actions'}:{target:VoidTarget;allowVoid?:boolean;allowRelated?:boolean;menuItems?:React.ReactNode;actionLabel?:string}) {
 const router=useRouter()
 const [open,setOpen]=React.useState(false)
 const [dialogTarget,setDialogTarget]=React.useState(target)
 const [impact,setImpact]=React.useState<VoidImpact|null>(null)
 const [loading,setLoading]=React.useState(false)
 const [reason,setReason]=React.useState(''),[error,setError]=React.useState('')
 const [busy,setBusy]=React.useState(false)
 const [relatedOpen,setRelatedOpen]=React.useState(false)
 const [related,setRelated]=React.useState<{rows:VoidRecord[];nextCursor:RelatedVoidCursor|null}>({rows:[],nextCursor:null})
 const [relatedLoading,setRelatedLoading]=React.useState(false)
 const [relatedError,setRelatedError]=React.useState('')
 const [cursors,setCursors]=React.useState<Array<RelatedVoidCursor|undefined>>([undefined])
 const [page,setPage]=React.useState(0)
 const openingChild=React.useRef(false),moreButton=React.useRef<HTMLButtonElement>(null)
 const impactReq=React.useRef(0),relatedReq=React.useRef(0)
 const id=React.useId()
 async function loadImpact(next:VoidTarget) {
  const nextTarget={type:next.type,id:next.id}
  const req=++impactReq.current
  setLoading(true);setImpact(null);setError('')
  try {
   const nextImpact=isCleanVoidEntityType(nextTarget.type)
    ? await previewVoidImpact<VoidImpact>({type:nextTarget.type,id:nextTarget.id})
    : await (async()=>{
       const result=await previewRecordVoid(nextTarget)
       if(!result.ok)throw new Error(result.error)
       return result.data
      })()
   if(req===impactReq.current)setImpact(nextImpact)
  }catch(err){
   if(req===impactReq.current)setError(err instanceof Error&&err.message?err.message:'Unable to preview this record')
  }finally{
   if(req===impactReq.current)setLoading(false)
  }
 }
 function openVoid(next:VoidTarget) {
  const nextTarget={type:next.type,id:next.id}
  setDialogTarget(nextTarget);setReason('');setError('');setOpen(true)
  void loadImpact(nextTarget)
 }
 async function loadRelated(after?:RelatedVoidCursor) {
  const req=++relatedReq.current
  setRelatedLoading(true);setRelatedError('')
  try {
   const result=await listRelatedVoidRecords({parent:target,after})
   if(req!==relatedReq.current)return
   if(result.ok)setRelated(result.data)
   else setRelatedError(result.error||'Could not load related records.')
  }catch{
   if(req===relatedReq.current)setRelatedError('Could not load related records.')
  }finally{
   if(req===relatedReq.current)setRelatedLoading(false)
  }
 }
 function showRelated() {
  openingChild.current=false;setCursors([undefined]);setPage(0);setRelated({rows:[],nextCursor:null});setRelatedOpen(true)
  void loadRelated(undefined)
 }
 function changePage(next:number,after?:RelatedVoidCursor) {
  setPage(next)
  void loadRelated(after)
 }
 async function submit(event:React.FormEvent) {
  event.preventDefault()
  if(!impact||busy||impact.blockers.length>0)return
  setBusy(true);setError('')
  try {
   if(isCleanVoidEntityType(dialogTarget.type)){
    await requestVoid({target:{type:dialogTarget.type,id:dialogTarget.id},reason,fingerprint:impact.fingerprint})
    toast.success('Void request sent for review');setOpen(false);router.push('/approvals?tab=mine');router.refresh()
    return
   }
   const result=await submitRecordVoid({target:dialogTarget,reason,fingerprint:impact.fingerprint})
   if(!result.ok){setError(result.error);return}
   if(result.data.completedDirectly){toast.success('Record voided');setOpen(false);router.refresh()}
   else{toast.success('Void request sent for review');setOpen(false);router.push('/approvals?tab=mine');router.refresh()}
  }catch(err){setError(err instanceof Error&&err.message?err.message:'Could not submit the request. Reopen to refresh the impact and try again.')}
  finally{setBusy(false)}
 }
 return <>
  <DropdownMenu>
   <DropdownMenuTrigger render={<Button ref={moreButton} variant="ghost" size="icon-sm" aria-label={actionLabel} title={actionLabel}/>}><MoreHorizontal className="size-4"/></DropdownMenuTrigger>
   <DropdownMenuContent align="end">
    {menuItems}
    {menuItems && (allowVoid || allowRelated) ? <DropdownMenuSeparator/> : null}
    {allowVoid?<DropdownMenuItem variant="destructive" onClick={()=>openVoid(target)}>Void…</DropdownMenuItem>:null}
    {allowRelated?<>{allowVoid?<DropdownMenuSeparator/>:null}<DropdownMenuItem onClick={showRelated}>Related records…</DropdownMenuItem></>:null}
   </DropdownMenuContent>
  </DropdownMenu>
  <Dialog open={open} onOpenChange={next=>{if(!busy){if(!next)impactReq.current++;setOpen(next)}}}>
   <DialogContent size="md" finalFocus={moreButton} className="max-h-[90dvh] overflow-y-auto">
    <DialogHeader><DialogTitle>Request to void</DialogTitle><DialogDescription>Review the impact and enter a reason. Nothing changes until an authorised reviewer approves.</DialogDescription></DialogHeader>
    <form id={id} className="grid gap-4" onSubmit={submit}>
     {loading?<p role="status">Loading impact…</p>:impact?<VoidImpactDetails impact={impact}/>:null}
     <div className="grid gap-2"><Label htmlFor={`${id}-reason`} required>Reason</Label><Textarea id={`${id}-reason`} required value={reason} maxLength={1000} disabled={busy} onChange={event=>setReason(event.target.value)}/></div>
     {error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}
    </form>
    <DialogFooter><Button variant="outline" disabled={busy} onClick={()=>{impactReq.current++;setOpen(false)}}>Cancel</Button><Button type="submit" variant="destructive" form={id} disabled={busy||loading||!impact||impact.blockers.length>0||!reason.trim()}>{busy?'Submitting…':'Submit request'}</Button></DialogFooter>
   </DialogContent>
  </Dialog>
  <Dialog open={relatedOpen} onOpenChange={next=>{if(!next)relatedReq.current++;setRelatedOpen(next)}}>
   <DialogContent size="md" finalFocus={()=>openingChild.current?false:moreButton.current}>
    <DialogHeader><DialogTitle>Related records</DialogTitle><DialogDescription>Linked contracts, contract years and purchase costs. Review these here when they need correction.</DialogDescription></DialogHeader>
    {relatedLoading?<p role="status">Loading related records…</p>:relatedError?<div role="alert" className="grid gap-2 text-sm"><p>{relatedError}</p><Button variant="outline" onClick={()=>void loadRelated(cursors[page])}>Retry</Button></div>:<>
     {related.rows.length?<ul className="grid gap-3">{related.rows.map(row=><li key={`${row.type}:${row.id}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-3"><div className="min-w-0 text-sm [overflow-wrap:anywhere]"><p>{row.label}</p><p className="text-xs text-muted-foreground">{VOID_ENTITY_LABELS[row.type]}{row.status?` · ${row.status}`:''}</p></div><Button size="sm" variant="outline" onClick={()=>{openingChild.current=true;relatedReq.current++;setRelatedOpen(false);openVoid(row)}}>Review void…</Button></li>)}</ul>:<p className="text-sm text-muted-foreground">No related records available to you.</p>}
    </>}
    <DialogFooter><Button variant="outline" onClick={()=>{relatedReq.current++;setRelatedOpen(false)}}>Close</Button><div className="flex gap-2"><Button size="sm" variant="outline" disabled={relatedLoading||page===0} onClick={()=>changePage(page-1,cursors[page-1])}>Previous</Button><Button size="sm" variant="outline" disabled={relatedLoading||!!relatedError||!related.nextCursor} onClick={()=>{if(related.nextCursor){const nextCursor=related.nextCursor;setCursors(current=>[...current.slice(0,page+1),nextCursor]);changePage(page+1,nextCursor)}}}>Next</Button></div></DialogFooter>
   </DialogContent>
  </Dialog>
 </>
}
