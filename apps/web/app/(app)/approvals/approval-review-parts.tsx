import * as React from 'react'
import Link from 'next/link'
import {Check,CircleDot,X} from 'lucide-react'
import {StatusBadge} from '@/components/status-badge'
import {ObjectTile} from '@/components/object-tile'
import {Button} from '@/components/ui/button'
import {formatDate} from '@/lib/format'
import {cn} from '@/lib/utils'
import {APPROVAL_TYPE_LABELS,approvalObjectKind,type ApprovalKind} from '@/lib/approval-queue'

export function ApprovalReviewStatus({status,label}:{status:string;label?:string}) {
 const waiting=status==='pending'||status==='pending_approval'
 return <StatusBadge status={waiting?'pending':status} label={label??(waiting?'Awaiting approval':undefined)}/>
}
export function ApprovalReviewFrame({kind,title,subtitle,status,statusLabel,children,recordHref,recordLabel,actions}:{kind:ApprovalKind;title:string;subtitle?:React.ReactNode;status:string;statusLabel?:string;children?:React.ReactNode;recordHref?:string;recordLabel:string;actions?:React.ReactNode}) {
 return <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={`${APPROVAL_TYPE_LABELS[kind]} review`}>
  <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b p-5">
   <div className="flex min-w-0 items-start gap-3"><ObjectTile kind={approvalObjectKind(kind)} className="size-9"/><div className="min-w-0 space-y-1"><h2 className="break-words text-lg font-semibold [overflow-wrap:anywhere]">{title}</h2><p className="text-sm text-muted-foreground">{APPROVAL_TYPE_LABELS[kind]}</p>{subtitle?<div className="text-sm">{subtitle}</div>:null}</div></div>
   <ApprovalReviewStatus status={status} label={statusLabel}/>
  </header>
  <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-5 [overflow-wrap:anywhere]">{children}</div>
  {(recordHref || actions) && <footer data-slot="approval-review-actions" className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t bg-muted/20 p-4">
   {recordHref && <Button nativeButton={false} variant="outline" className="min-h-10 max-sm:min-h-11" render={<Link href={recordHref}/>}>{recordLabel}</Button>}
   <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>
  </footer>}
 </section>
}
/** Titled block inside a review pane. Every pane uses the same heading weight and rhythm. */
export function ApprovalSection({title,children,className}:{title:string;children:React.ReactNode;className?:string}) {
 return <section className={cn('space-y-3',className)}><h3 className="text-sm font-semibold">{title}</h3>{children}</section>
}
export function ApprovalFact({label,children}:{label:string;children:React.ReactNode}) {
 return <div className="min-w-0 space-y-1"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm">{children}</dd></div>
}
export function ApprovalFacts({children}:{children:React.ReactNode}) {
 return <dl className="grid gap-4 sm:grid-cols-2">{children}</dl>
}
export function ApprovalRequestMetadata({row,incoming}:{row:{requesterName:string|null;approverName:string|null;requestedAt:string|null;decidedAt:string|null};incoming:boolean}) {
 return <dl className="grid gap-4 border-t pt-4 sm:grid-cols-2">
  <ApprovalFact label="Requested by">{row.requesterName??'Unknown'}</ApprovalFact>
  <ApprovalFact label="Submitted">{row.requestedAt?<time dateTime={row.requestedAt} title={row.requestedAt}>{formatDate(row.requestedAt)}</time>:'Submission date unavailable'}</ApprovalFact>
  {!incoming?<ApprovalFact label="Approver">{row.approverName??'Not assigned yet'}</ApprovalFact>:null}
  {row.decidedAt?<ApprovalFact label="Last decision">{formatDate(row.decidedAt)}</ApprovalFact>:null}
 </dl>
}
/** Rejection reason or decision note, shown the same way in every workflow. */
export function ApprovalOutcome({label,text,tone='neutral'}:{label:string;text:string|null|undefined;tone?:'neutral'|'danger'}) {
 if(!text)return null
 return <section className={cn('space-y-1 rounded-md border p-3',tone==='danger'&&'border-destructive/30 bg-destructive/5')}>
  <h3 className={cn('text-sm font-semibold',tone==='danger'&&'text-destructive')}>{label}</h3>
  <p className="whitespace-pre-wrap text-sm text-muted-foreground">{text}</p>
 </section>
}

export type ApprovalStep = { label:string; detail?:React.ReactNode; state:'done'|'current'|'upcoming'|'stopped' }
/** Ordered progress for multi-step requests: who has acted, who acts next. */
export function ApprovalProgress({steps,label='Request progress'}:{steps:ApprovalStep[];label?:string}) {
 return <ol aria-label={label} className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr sm:gap-2">
  {steps.map((step,i)=><li key={step.label} aria-current={step.state==='current'?'step':undefined} className="flex min-w-0 gap-2.5 sm:flex-col sm:gap-2">
   <div className="flex items-center gap-2 sm:w-full">
    <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border text-xs',
     step.state==='done'&&'border-success bg-success text-background',
     step.state==='current'&&'border-warning bg-warning-soft text-warning dark:bg-warning/15',
     step.state==='stopped'&&'border-destructive bg-destructive/10 text-destructive',
     step.state==='upcoming'&&'text-muted-foreground')}>
     {step.state==='done'?<Check className="size-3.5" aria-hidden/>:step.state==='stopped'?<X className="size-3.5" aria-hidden/>:step.state==='current'?<CircleDot className="size-3.5" aria-hidden/>:<span aria-hidden>{i+1}</span>}
    </span>
    {i<steps.length-1?<span aria-hidden className={cn('hidden h-px flex-1 sm:block',step.state==='done'?'bg-success':'bg-border')}/>:null}
   </div>
   <div className="min-w-0 space-y-0.5">
    <p className={cn('text-sm font-medium',step.state==='upcoming'&&'text-muted-foreground')}>{step.label}<span className="sr-only">{` — ${step.state==='done'?'complete':step.state==='current'?'in progress':step.state==='stopped'?'stopped':'not started'}`}</span></p>
    {step.detail?<p className="text-xs text-muted-foreground">{step.detail}</p>:null}
   </div>
  </li>)}
 </ol>
}
