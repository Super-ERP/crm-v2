import "server-only"
import { sql } from "drizzle-orm"
import type { Tx } from "@/db"

/**
 * One-time Cycle 1 release data steps, decided 5 Dec 2026. Run by
 * db/cycle1-release-data-steps.ts. Every write has an audit_log row (source 'admin').
 */

const LIVE_FUNNEL = sql`f.deleted_at is null and not exists (select 1 from record_void_requests r
  where r.tenant_id = f.tenant_id and r.entity_type = 'funnel' and r.entity_id = f.id and r.status = 'approved')`

export type CloseDateRow = {
  funnelId: string
  funnel: string
  owner: string
  awardDate: string
  closeDate: string
  action: "close date set" | "owner fills close date"
}

/**
 * JIE-141: Won deals imported without a close date get close date = award date.
 * `closed_at` is set to midnight Kuala Lumpur on that date, so it agrees with
 * `actual_close_date` like a Won recorded in the CRM. Won deals with no award
 * date are only reported, for their owners to fill in.
 */
export async function backfillWonCloseDates(tx: Tx, tenantId: string): Promise<CloseDateRow[]> {
  const rows = await tx.execute<{ id: string; name: string; owner: string | null; award_date: string | null }>(sql`
    select f.id, f.name, u.name as owner, f.award_date::text as award_date
    from funnels f
    left join member m on m.id = f.owner_member_id
    left join "user" u on u.id = m.user_id
    where f.tenant_id = ${tenantId} and f.status = 'won' and ${LIVE_FUNNEL}
      and f.actual_close_date is null and f.closed_at is null
    order by f.award_date is null desc, u.name, f.name`)

  const report: CloseDateRow[] = []
  for (const f of rows) {
    const base = { funnelId: f.id, funnel: f.name, owner: f.owner ?? "", awardDate: f.award_date ?? "" }
    if (!f.award_date) {
      report.push({ ...base, closeDate: "", action: "owner fills close date" })
      continue
    }
    await tx.execute(sql`
      update funnels set actual_close_date = award_date,
        closed_at = (award_date::timestamp at time zone 'Asia/Kuala_Lumpur'), updated_at = now()
      where id = ${f.id} and tenant_id = ${tenantId} and actual_close_date is null and closed_at is null`)
    await audit(tx, tenantId, "funnel.close_date_backfilled", "funnel", f.id, {
      script: "cycle1-release-data-steps", ticket: "JIE-141", source: "award_date", actualCloseDate: f.award_date,
    })
    report.push({ ...base, closeDate: f.award_date, action: "close date set" })
  }
  return report
}

export type TestAccountRow = {
  accountId: string
  account: string
  action: "parent removed" | "end user removed" | "contact removed" | "account removed" | "not found"
  detail: string
}

/**
 * JIE-142: soft-delete test accounts by exact name. Child accounts are detached
 * first (they stay), then the accounts' contacts and the accounts are removed.
 * Refuses, before any write, an account that still owns deals or documents.
 */
export async function removeTestAccounts(tx: Tx, tenantId: string, names: string[]): Promise<TestAccountRow[]> {
  const report: TestAccountRow[] = []
  const targets: { id: string; name: string }[] = []
  for (const name of names) {
    const found = await tx.execute<{ id: string; name: string }>(sql`
      select id, name from accounts
      where tenant_id = ${tenantId} and deleted_at is null and lower(btrim(name)) = lower(btrim(${name}))`)
    if (found.length > 1) throw new Error(`${name}: ${found.length} live accounts have this name; remove by hand`)
    if (!found.length) report.push({ accountId: "", account: name, action: "not found", detail: "no live account with this name" })
    else targets.push(found[0])
  }

  for (const t of targets) {
    const blockers = await dependants(tx, tenantId, t.id)
    if (blockers.length) throw new Error(`${t.name} still has ${blockers.join(", ")}; nothing was changed`)
  }

  const detached: TestAccountRow[] = []
  const removed: TestAccountRow[] = []
  const targetIds = targets.map(t => t.id)
  for (const t of targets) {
    for (const [column, action] of [["parent_account_id", "parent removed"], ["end_user_account_id", "end user removed"]] as const) {
      const children = await tx.execute<{ id: string; name: string }>(sql`
        update accounts set ${sql.identifier(column)} = null, updated_at = now()
        where tenant_id = ${tenantId} and ${sql.identifier(column)} = ${t.id} and deleted_at is null
          and not (id = any(${sql`array[${sql.join(targetIds.map(id => sql`${id}::uuid`), sql`, `)}]`}))
        returning id, name`)
      for (const c of children) {
        await audit(tx, tenantId, `account.${column === "parent_account_id" ? "parent" : "end_user"}_removed`, "account", c.id, {
          script: "cycle1-release-data-steps", ticket: "JIE-142", previous: t.id, previousName: t.name,
        })
        detached.push({ accountId: c.id, account: c.name, action, detail: `was under ${t.name}` })
      }
    }
    const contacts = await tx.execute<{ id: string; name: string }>(sql`
      update persons set deleted_at = now(), updated_at = now()
      where tenant_id = ${tenantId} and account_id = ${t.id} and deleted_at is null
      returning id, trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) as name`)
    for (const c of contacts) {
      await audit(tx, tenantId, "person.test_data_removed", "person", c.id, { script: "cycle1-release-data-steps", ticket: "JIE-142", account: t.id })
      removed.push({ accountId: t.id, account: t.name, action: "contact removed", detail: c.name })
    }
    await tx.execute(sql`update accounts set deleted_at = now(), updated_at = now() where id = ${t.id} and tenant_id = ${tenantId}`)
    await audit(tx, tenantId, "account.test_data_removed", "account", t.id, { script: "cycle1-release-data-steps", ticket: "JIE-142", name: t.name })
    removed.push({ accountId: t.id, account: t.name, action: "account removed", detail: "" })
  }
  return [...detached, ...removed, ...report]
}

/** Live records that make an account more than test data (contacts and child accounts are handled). */
async function dependants(tx: Tx, tenantId: string, id: string): Promise<string[]> {
  const checks: [string, ReturnType<typeof sql>][] = [
    ["opportunities", sql`select id from opportunities where tenant_id = ${tenantId} and account_id = ${id} and deleted_at is null`],
    ["funnels", sql`select id from funnels where tenant_id = ${tenantId} and account_id = ${id} and deleted_at is null`],
    ["projects", sql`select id from projects where tenant_id = ${tenantId} and account_id = ${id} and deleted_at is null`],
    ["contracts", sql`select id from contracts where tenant_id = ${tenantId} and account_id = ${id} and deleted_at is null`],
    ["Bill To quotations", sql`select id from quotations where tenant_id = ${tenantId} and bill_to_account_id = ${id} and deleted_at is null and status <> 'void'`],
    ["quotation line items", sql`select l.id from quotation_line_items l join quotations q on q.id = l.quotation_id and q.tenant_id = l.tenant_id
      where l.tenant_id = ${tenantId} and l.account_id = ${id} and q.deleted_at is null and q.status <> 'void'`],
    ["funnel products", sql`select id from opportunity_products where tenant_id = ${tenantId} and account_id = ${id}`],
    ["payment milestones", sql`select id from payment_milestones where tenant_id = ${tenantId} and account_id = ${id} and deleted_at is null`],
    ["converted leads", sql`select id from leads where tenant_id = ${tenantId} and converted_account_id = ${id}`],
  ]
  const found: string[] = []
  for (const [label, query] of checks) {
    const [row] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from (${query}) d`)
    if (row.n) found.push(`${row.n} ${label}`)
  }
  return found
}

async function audit(tx: Tx, tenantId: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown>) {
  await tx.execute(sql`
    insert into audit_log (tenant_id, action, entity_type, entity_id, outcome, source, metadata)
    values (${tenantId}, ${action}, ${entityType}, ${entityId}, 'success', 'admin', ${JSON.stringify(metadata)}::jsonb)`)
}
