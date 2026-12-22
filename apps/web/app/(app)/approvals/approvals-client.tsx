"use client"

import * as React from 'react'
import {useRouter} from 'next/navigation'
import {ArrowLeft,CheckCheck,HelpCircle,Inbox,Loader2,Search} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select'
import {Tabs,TabsList,TabsTrigger} from '@/components/ui/tabs'
import {PageHeader} from '@/components/page-header'
import {ObjectTile} from '@/components/object-tile'
import {EmptyState} from '@/components/empty-state'
import {formatDate,formatMoney,formatRelativeDistance} from '@/lib/format'
import {cn} from '@/lib/utils'
import {APPROVAL_TYPE_LABELS,approvalItemTitle,approvalObjectKind,selectApproval,type ApprovalKind,type LinkedApproval,type ApprovalOrder,type ApprovalQueuePage} from '@/lib/approval-queue'
import {listApprovalQueue} from './queue-actions'
import {QuotationApprovalCard} from './quotation-cards'
import {LeadConversionApprovalCard,leadConversionStatusLabel} from './lead-conversion-cards'
import {RecordVoidReview} from './record-void-review'
import {VoidApprovalReview} from './void-approval-review'
import {StageApprovalReview} from './stage-approval-review'
import {FunnelCreationReview} from './funnel-creation-review'
import {SalesOrderReview} from './sales-order-review'
import {ReversalReview} from './reversal-review'
import {ApprovalReviewStatus} from './approval-review-parts'

const APPROVAL_TYPE_OPTIONS = [
  { value: 'all', label: 'All types' },
  { value: 'quotation', label: 'Quotations' },
  { value: 'funnel_create', label: 'New Funnels' },
  { value: 'stage', label: 'Funnel stages' },
  { value: 'sales_order', label: 'Sales Orders' },
  { value: 'reversal', label: 'Reversals' },
  { value: 'void', label: 'Earlier funnel voids' },
  { value: 'record_void', label: 'Record voids' },
  { value: 'lead', label: 'Lead conversions' },
] as const

const APPROVAL_ORDER_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
] as const

function RoutingHelp(){
 return <details className="relative max-w-full text-sm"><summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"><HelpCircle className="size-4"/>How approvals work</summary><div className="absolute right-0 z-20 mt-2 w-80 max-w-[calc(100vw-2rem)] space-y-3 rounded-md border bg-popover p-4 text-popover-foreground shadow-md"><p>Record void requests go to the Sales Admin review pool, with financial reversal permission required for posted money; you cannot decide your own request. Lead conversions go to the Sales Admin review pool to confirm the Account, then to the requester’s reporting Sales Manager. That second step is skipped when the requester approves conversions and has no manager above them. New Funnel, quotation and stage requests follow the reporting line to an eligible manager. You cannot approve your own request.</p><p>Managers with no reporting manager can proceed directly where the workflow permits. Managers with a superior need approval. Missing reporting configuration does not grant a bypass.</p><p>Review the submitted details before deciding. Quotation, lead-conversion and new Funnel rejections require a reason; the funnel-stage decision note is optional.</p></div></details>
}
export function ApprovalsClient({
  tab,
  initialPage,
  initialType = 'all',
  linked = null,
}:{
  tab:'incoming'|'mine'
  initialPage:ApprovalQueuePage
  initialType?:'all'|ApprovalKind
  linked?:LinkedApproval|null
}){
 const router=useRouter()
 const [navigating,startNavigation]=React.useTransition()
 const [search,setSearch]=React.useState('')
 const [type,setType]=React.useState<'all'|ApprovalKind>(initialType)
 const [order,setOrder]=React.useState<ApprovalOrder>('newest')
 const [trail,setTrail]=React.useState<Array<string|null>>([null])
 const [selectedKey,setSelectedKey]=React.useState<string|null>(linked?.key??null)
 const [mobileReview,setMobileReview]=React.useState(!!linked)
 const [retry,setRetry]=React.useState(0)
 const input={tab,search:search.trim(),type,order,cursor:trail[trail.length-1]}
 const queryKey=JSON.stringify(input)
 const firstKey=React.useRef(queryKey)
 const [loaded,setLoaded]=React.useState({source:initialPage,page:initialPage,key:queryKey})
 const [loading,setLoading]=React.useState(false)
 const [error,setError]=React.useState(false)
 const first=React.useRef(true)
 const queueRef=React.useRef<HTMLDivElement>(null)
 const reviewBackRef=React.useRef<HTMLButtonElement>(null)
 React.useEffect(()=>{if(mobileReview&&window.matchMedia("(max-width: 1023px)").matches)reviewBackRef.current?.focus()},[mobileReview,selectedKey])
 React.useEffect(()=>{
  if(first.current){first.current=false;if(queryKey===firstKey.current)return}
  let cancelled=false
  const timer=setTimeout(()=>{
   setLoading(true);setError(false)
   void listApprovalQueue(JSON.parse(queryKey)).then(page=>{
    if(!cancelled){setLoaded({source:initialPage,page,key:queryKey});queueRef.current?.scrollTo({top:0})}
   }).catch(()=>{if(!cancelled)setError(true)}).finally(()=>{if(!cancelled)setLoading(false)})
  },180)
  return ()=>{cancelled=true;clearTimeout(timer)}
 },[queryKey,initialPage,retry])
 const page=loaded.page
 const visibleTypeOptions = APPROVAL_TYPE_OPTIONS.filter(
   (option) => option.value !== 'void' || page.counts.void > 0 || type === 'void'
 )
 const stale=loaded.key!==queryKey||loaded.source!==initialPage
 const busy=loading||(!error&&stale)||navigating
 const {item:selected,unavailable}=selectApproval(page.items,selectedKey,linked)
 const links=[...(page.links??[]),...(linked?.links??[])]
 const total=Object.values(page.counts).reduce((sum,count)=>sum+count,0)
 const filtered=!!search.trim()||type!=='all'
 function leaveLink(){if(linked&&selectedKey===linked.key)setSelectedKey(null);setMobileReview(false)}
 function resetPage(){setTrail([null]);leaveLink()}
 function backToQueue(){setMobileReview(false);setTimeout(()=>queueRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),0)}
 return <div className="flex min-w-0 flex-col gap-4">
  <div className={cn(mobileReview&&'hidden lg:block')}><PageHeader title="Review requests" description="Review the context, then make your decision."><RoutingHelp/></PageHeader></div>
  <Tabs value={tab} onValueChange={value=>startNavigation(()=>router.push(`/approvals?tab=${value}`))} className={cn(mobileReview&&'hidden lg:block')}><TabsList variant="line"><TabsTrigger value="incoming" disabled={navigating}>Needs my review</TabsTrigger><TabsTrigger value="mine" disabled={navigating}>My requests</TabsTrigger></TabsList></Tabs>
  <div className={cn('flex flex-wrap items-center gap-2',mobileReview&&'hidden lg:flex')}>
   <div className="relative w-full sm:max-w-xs"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden/><Input aria-label="Search approval requests" placeholder="Search requests, customers or requesters…" className="pl-9" value={search} maxLength={200} onChange={event=>{setSearch(event.target.value);resetPage()}}/></div>
   <label className="sr-only" htmlFor="approval-type">Request type</label>
   <Select value={type} onValueChange={next=>{if(next){setType(next as typeof type);resetPage()}}} items={visibleTypeOptions}>
    <SelectTrigger id="approval-type" aria-label="Request type" className="min-w-[10.5rem]">
     <SelectValue>{visibleTypeOptions.find(option=>option.value===type)?.label??'All types'}</SelectValue>
    </SelectTrigger>
    <SelectContent alignItemWithTrigger={false}>
     {visibleTypeOptions.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
   </Select>
   <label className="sr-only" htmlFor="approval-order">Request order</label>
   <Select value={order} onValueChange={next=>{if(next){setOrder(next as ApprovalOrder);resetPage()}}} items={APPROVAL_ORDER_OPTIONS}>
    <SelectTrigger id="approval-order" aria-label="Request order" className="min-w-[9rem] sm:ml-auto">
     <SelectValue>{APPROVAL_ORDER_OPTIONS.find(option=>option.value===order)?.label??'Newest first'}</SelectValue>
    </SelectTrigger>
    <SelectContent alignItemWithTrigger={false} align="end">
     {APPROVAL_ORDER_OPTIONS.map(option=><SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
    </SelectContent>
   </Select>
  </div>
  {mobileReview?<Button ref={reviewBackRef} variant="ghost" className="min-h-11 self-start lg:hidden" onClick={backToQueue}><ArrowLeft/>Back to requests</Button>:null}
  {error?<div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 p-3 text-sm"><p>Could not load the current requests. Retry before making a decision.</p><Button variant="outline" onClick={()=>setRetry(value=>value+1)}>Retry</Button></div>:null}
  <div aria-busy={busy} className={cn('min-w-0 overflow-hidden rounded-lg border lg:grid lg:h-[calc(100dvh-19rem)] lg:min-h-[26rem] lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.8fr)]',mobileReview&&'h-[calc(100dvh-9rem)]')}>
   <div className={cn('flex h-full min-h-0 flex-col lg:border-r',mobileReview&&'hidden lg:flex')}>
    <div role="status" aria-live="polite" className="flex min-h-11 shrink-0 items-center justify-between gap-3 border-b px-4 py-3 text-xs text-muted-foreground"><span>{busy?'Loading requests…':`${total} ${total===1?'request':'requests'}${filtered?' matching filters':tab==='incoming'?' awaiting your review':''}`}</span>{busy?<Loader2 className="size-4 animate-spin" aria-hidden/>:null}</div>
    <div ref={queueRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
     {page.items.length?<ul>{page.items.map(item=>{
      const key=`${item.kind}:${item.id}`,active=selected?.kind===item.kind&&selected.id===item.id
      const context=item.kind==='record_void'?item.row.entityType.replaceAll('_',' '):item.kind==='quotation'?item.row.customerName:item.kind==='lead'?item.row.companyName:item.kind==='funnel_create'?[item.row.accountName,item.row.stageName].filter(Boolean).join(' · '):item.kind==='void'?`Keep: ${item.row.retainedName}`:item.kind==='sales_order'?`${item.row.projectCode} · ${item.row.projectName}`:item.kind==='reversal'?`${item.row.kind==='undo_won'?'Undo Won':'Undo invoiced'}${item.row.funnelName?` · ${item.row.funnelName}`:''}`:`${item.row.fromStageName??'—'} → ${item.row.targetStageName}${item.row.won?.quoteNumber?` · Won ${item.row.won.quoteNumber}`:''}`
      return <li key={key}><button aria-pressed={active} disabled={busy||error} onClick={()=>{setSelectedKey(key);setMobileReview(true)}} className={cn('flex w-full min-w-0 flex-col gap-1.5 border-b p-3 text-left transition-colors hover:bg-muted/50 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-wait',active&&'bg-primary/5 ring-1 ring-inset ring-primary/30')}>
       <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground"><span className="flex items-center gap-2"><ObjectTile kind={approvalObjectKind(item.kind)} className="size-5" iconClassName="size-3"/>{APPROVAL_TYPE_LABELS[item.kind]}</span><span title={item.row.requestedAt??undefined}>{item.row.requestedAt?(page.asOf?formatRelativeDistance(new Date(item.row.requestedAt),new Date(page.asOf)):formatDate(item.row.requestedAt)):'Date unavailable'}</span></span>
       <span className="flex w-full min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1"><span className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{approvalItemTitle(item)}</span>{item.kind==='quotation'?<span className="text-xs tabular-nums">{formatMoney(item.row.netTotal,item.row.currency)} excl. tax</span>:item.kind==='funnel_create'&&item.row.estimatedAmount?<span className="text-xs tabular-nums">{formatMoney(item.row.estimatedAmount,item.row.currency??undefined)} excl. tax</span>:null}</span>
       <span className="break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{context}</span>
       <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{item.row.requesterName??'Unknown requester'}</span>{tab==='mine'?<ApprovalReviewStatus status={item.row.status} label={item.kind==='lead'?leadConversionStatusLabel(item.row):item.kind==='funnel_create'&&item.row.status==='pending'?'Awaiting manager':undefined}/>:null}</span>
      </button></li>
     })}</ul>:<EmptyState icon={filtered?Search:CheckCheck} title={filtered?'No matching requests':trail.length>1?'No requests on this page':tab==='incoming'?"You’re up to date":'No requests yet'} description={filtered?'Try another search or request type.':trail.length>1?'Use Previous to return to earlier requests.':tab==='incoming'?'Requests assigned to you will appear here.':'Your submitted approval requests will appear here.'}/>}
    </div>
    <nav aria-label="Approval queue pages" className="flex shrink-0 items-center justify-between gap-2 border-t p-3"><Button size="sm" variant="outline" className="min-h-10" disabled={busy||trail.length===1} onClick={()=>{setTrail(current=>current.slice(0,-1));leaveLink()}}>Previous</Button><span className="text-xs text-muted-foreground">Page {trail.length}</span><Button size="sm" variant="outline" className="min-h-10" disabled={busy||!page.hasNextPage} onClick={()=>{if(page.nextCursor)setTrail(current=>[...current,page.nextCursor]);leaveLink()}}>Next</Button></nav>
   </div>
   <fieldset disabled={busy||error||stale} className={cn('h-full min-h-0 min-w-0 flex-col border-0 p-0 lg:flex',mobileReview?'flex':'hidden')}>
    {selected?(selected.kind==='record_void'?<RecordVoidReview key={`${selected.kind}:${selected.id}`} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='void'?<VoidApprovalReview key={`${selected.kind}:${selected.id}`} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='quotation'?<QuotationApprovalCard key={`${selected.kind}:${selected.id}`} links={links} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='funnel_create'?<FunnelCreationReview key={`${selected.kind}:${selected.id}`} links={links} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='sales_order'?<SalesOrderReview key={`${selected.kind}:${selected.id}`} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='reversal'?<ReversalReview key={`${selected.kind}:${selected.id}`} row={selected.row} incoming={tab==='incoming'}/>:selected.kind==='lead'?<LeadConversionApprovalCard key={`${selected.kind}:${selected.id}`} links={links} row={selected.row} incoming={tab==='incoming'}/>:<StageApprovalReview key={`${selected.kind}:${selected.id}`} links={links} row={selected.row} incoming={tab==='incoming'}/>):<div className="flex h-full items-center justify-center">{unavailable?<EmptyState icon={Inbox} title="This request is not available" description="It was already decided, or it is not in your queue. Choose another request from the list."/>:<EmptyState icon={Inbox} title="Select a request to review" description="Request details and decision controls appear here."/>}</div>}
   </fieldset>
  </div>
 </div>
}
