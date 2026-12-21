import "server-only"
import { inArray, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import { paymentMilestones } from "@/db/schema"
import { visibleMemberIds } from "@/lib/access-scope"
import type { ServerContext } from "@/lib/server-context"

/** Hide ineligible schedules while retaining owned invoiced history. */
export async function milestoneReadScope(tx: Tx, ctx: ServerContext, includeInvoicedHistory = true) {
  const visible = await visibleMemberIds(tx, ctx)
  const funnelOwner = visible === null ? sql`true` : visible.length
    ? inArray(sql`mf.owner_member_id`, visible) : sql`false`
  const projectOwner = visible === null ? sql`true` : visible.length
    ? inArray(sql`mp.owner_member_id`, visible) : sql`false`
  return sql`${paymentMilestones.deletedAt} is null and (
    exists (
      select 1 from funnels mf
      join pipeline_stages ms on ms.id = mf.current_stage_id and ms.tenant_id = mf.tenant_id
      left join quotations mq on mq.funnel_id = mf.id and mq.tenant_id = mf.tenant_id and mq.status = 'won' and mq.deleted_at is null
      where mf.id = coalesce(${paymentMilestones.funnelId}, (
        select mp.funnel_id from projects mp where mp.id = ${paymentMilestones.projectId} and mp.tenant_id = ${paymentMilestones.tenantId}
      )) and mf.tenant_id = ${paymentMilestones.tenantId} and ${funnelOwner}
      and ((${includeInvoicedHistory} and ${paymentMilestones.status} = 'invoiced') or (
        mf.deleted_at is null and mf.status in ('open', 'won')
        and ${paymentMilestones.expectedInvoiceMonth} is not null and ${paymentMilestones.expectedInvoiceYear} is not null
        and exists(select 1 from quotations prepared where prepared.funnel_id = mf.id
          and prepared.id = ${paymentMilestones.quotationId} and prepared.tenant_id = mf.tenant_id
          and prepared.deleted_at is null and prepared.status in ('approved', 'won')
          and prepared.bom_superseded_at is null)
      ) or (
        mf.deleted_at is null and (
          (mf.status = 'won' and ms.kind = 'WON') or
          (mf.status in ('open', 'won') and mq.status = 'won'
            and (ms.kind = 'WON' or (ms.kind = 'OPEN' and ms.code = '4a')))
        )
      ))
    ) or (${includeInvoicedHistory} and ${paymentMilestones.funnelId} is null and ${paymentMilestones.status} = 'invoiced' and exists (
      select 1 from projects mp where mp.id = ${paymentMilestones.projectId}
      and mp.tenant_id = ${paymentMilestones.tenantId} and mp.funnel_id is null and ${projectOwner}
    ))
  )`
}

/** Detail page access. Adds to the list scope: milestones on a live Funnel owned by a
 * visible member, because that Funnel already shows them. Lists and reports keep
 * `milestoneReadScope`; edits keep their own ownership checks. */
export async function milestoneDetailScope(tx: Tx, ctx: ServerContext) {
  const visible = await visibleMemberIds(tx, ctx)
  const ownFunnel = visible === null ? sql`true` : visible.length
    ? inArray(sql`own_funnel.owner_member_id`, visible) : sql`false`
  return sql`${paymentMilestones.deletedAt} is null and ${paymentMilestones.tenantId} = ${ctx.tenantId} and (
    (${await milestoneReadScope(tx, ctx)}) or exists (
      select 1 from funnels own_funnel
      where own_funnel.id = ${paymentMilestones.funnelId} and own_funnel.tenant_id = ${paymentMilestones.tenantId}
      and own_funnel.deleted_at is null and ${ownFunnel}
    )
  )`
}
