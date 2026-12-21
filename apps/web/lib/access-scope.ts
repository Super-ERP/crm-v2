import "server-only"
import { eq, inArray, or, sql, type SQL, type Column } from "drizzle-orm"
import { type Tx } from "@/db"
import {
  membershipProfiles,
  accounts,
  leads,
  funnels,
  opportunities,
  projects,
  persons,
  quotations,
  salesOrders,
  stageApprovalRequests,
} from "@/db/schema"
import { PERMISSIONS } from "@/lib/permissions"
import { requireEntitledModule } from "@/lib/modules.server"
import type { ModuleId } from "@/lib/module-registry"
import { type ServerContext } from "@/lib/server-context"

/**
 * Record-level access: owner + managed-subtree, with elevation.
 *
 * Sales members see only their own records. Members with team-record permission
 * also see their management subtree (transitive reports via `managerMemberId`). Holding
 * `records.view_all` (or being a superadmin) removes the owner filter entirely;
 * `records.manage_all` does the same for edit/delete. Tenant isolation still
 * comes from RLS — this layer narrows within a tenant.
 */

export function canViewAllRecords(ctx: ServerContext): boolean {
  return ctx.isSuperadmin || ctx.can(PERMISSIONS.RECORDS_VIEW_ALL)
}

export function canManageAllRecords(ctx: ServerContext): boolean {
  return ctx.isSuperadmin || ctx.can(PERMISSIONS.RECORDS_MANAGE_ALL)
}

/**
 * Member ids whose records `ctx` may see: self, plus transitive reports with team-record permission. Returns
 * `null` when the user may see everything (view-all / superadmin) — callers
 * treat null as "no owner filter". Returns `[]` when the user has no membership
 * (sees nothing of their own).
 */
export async function visibleMemberIds(
  tx: Tx,
  ctx: ServerContext
): Promise<string[] | null> {
  if (canViewAllRecords(ctx)) return null
  if (!ctx.memberId) return []
  if (!ctx.can(PERMISSIONS.RECORDS_VIEW_TEAM)) return [ctx.memberId]

  const rows = await tx
    .select({
      memberId: membershipProfiles.memberId,
      managerId: membershipProfiles.managerMemberId,
    })
    .from(membershipProfiles)

  const childrenOf = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.managerId) continue
    const arr = childrenOf.get(r.managerId)
    if (arr) arr.push(r.memberId)
    else childrenOf.set(r.managerId, [r.memberId])
  }

  const visible = new Set<string>([ctx.memberId])
  const stack = [ctx.memberId]
  while (stack.length) {
    const cur = stack.pop() as string
    for (const child of childrenOf.get(cur) ?? []) {
      if (!visible.has(child)) {
        visible.add(child)
        stack.push(child)
      }
    }
  }
  return [...visible]
}

/**
 * Member ids whose records `ctx` may MUTATE: self, plus transitive reports
 * with `records.view_team`. Unlike `visibleMemberIds`, holding `records.view_all`
 * without `records.manage_all` keeps write scope restricted to own (+ team).
 */
export async function manageableMemberIds(
  tx: Tx,
  ctx: ServerContext
): Promise<string[] | null> {
  if (canManageAllRecords(ctx)) return null
  if (!ctx.memberId) return []
  if (!ctx.can(PERMISSIONS.RECORDS_VIEW_TEAM)) return [ctx.memberId]

  const rows = await tx
    .select({
      memberId: membershipProfiles.memberId,
      managerId: membershipProfiles.managerMemberId,
    })
    .from(membershipProfiles)

  const childrenOf = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.managerId) continue
    const arr = childrenOf.get(r.managerId)
    if (arr) arr.push(r.memberId)
    else childrenOf.set(r.managerId, [r.memberId])
  }

  const manageable = new Set<string>([ctx.memberId])
  const stack = [ctx.memberId]
  while (stack.length) {
    const cur = stack.pop() as string
    for (const child of childrenOf.get(cur) ?? []) {
      if (!manageable.has(child)) {
        manageable.add(child)
        stack.push(child)
      }
    }
  }
  return [...manageable]
}

/**
 * A WHERE predicate restricting `ownerColumn` to the visible member set:
 * `undefined` for view-all (no filter), an `inArray`, or a fail-closed `false`
 * when the user may see nothing. Compose with `and(...)` alongside existing
 * conditions.
 */
export function ownerScope(
  ownerColumn: Column,
  visible: string[] | null
): SQL | undefined {
  if (visible === null) return undefined
  if (visible.length === 0) return sql`false`
  return inArray(ownerColumn, visible)
}

/** Reseller master data is shared, and visible parent accounts expose their subaccounts. */
export function accountReadScope(visible: string[] | null): SQL | undefined {
  if (visible === null) return undefined
  if (visible.length === 0) return eq(accounts.accountType, "reseller")
  const parentOwners = sql.join(visible.map((id) => sql`${id}`), sql`, `)
  return or(
    eq(accounts.accountType, "reseller"),
    ownerScope(accounts.ownerMemberId, visible),
    sql`exists (select 1 from accounts parent_acc where parent_acc.id = "accounts"."parent_account_id" and parent_acc.tenant_id = "accounts"."tenant_id" and parent_acc.deleted_at is null and parent_acc.owner_member_id in (${parentOwners}))`
  )
}

/**
 * True if `ctx` may act on a record owned by `ownerMemberId` under `visible`
 * (own + subtree). Use for detail reads and ownership-scoped mutations after
 * loading the record's owner.
 */
export function ownsOrManages(
  visible: string[] | null,
  ownerMemberId: string | null
): boolean {
  if (visible === null) return true
  if (!ownerMemberId) return false
  return visible.includes(ownerMemberId)
}

const ATTACHABLE_MODULE: Partial<Record<string, ModuleId>> = {
  project: "projects",
  sales_order: "salesOrders",
  finance_doc: "finance",
}

export async function requireAttachableEntitlement(
  type: string,
  requireModule: (id: ModuleId) => Promise<void> = requireEntitledModule
): Promise<void> {
  const moduleId = ATTACHABLE_MODULE[type]
  if (moduleId) await requireModule(moduleId)
}

/**
 * Resolve the owning member of the record an attachment hangs off, following
 * the parent FK for entities that don't carry an owner column themselves.
 * Returns null when the parent is missing or has no owner (fails closed).
 */
export async function attachableOwner(
  tx: Tx,
  type: string,
  id: string
): Promise<string | null> {
  switch (type) {
    case "account": {
      const [r] = await tx
        .select({ o: accounts.ownerMemberId })
        .from(accounts)
        .where(eq(accounts.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "lead": {
      const [r] = await tx
        .select({ o: leads.ownerMemberId })
        .from(leads)
        .where(eq(leads.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "opportunity": {
      const [r] = await tx
        .select({ o: funnels.ownerMemberId })
        .from(funnels)
        .where(eq(funnels.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "opportunity_container": {
      const [r] = await tx
        .select({ o: opportunities.ownerMemberId })
        .from(opportunities)
        .where(eq(opportunities.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "project": {
      const [r] = await tx
        .select({ o: projects.ownerMemberId })
        .from(projects)
        .where(eq(projects.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "person": {
      const [r] = await tx
        .select({ o: accounts.ownerMemberId })
        .from(persons)
        .innerJoin(accounts, eq(persons.accountId, accounts.id))
        .where(eq(persons.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "quotation": {
      const [r] = await tx
        .select({ o: funnels.ownerMemberId })
        .from(quotations)
        .innerJoin(
          funnels,
          eq(quotations.funnelId, funnels.id)
        )
        .where(eq(quotations.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "sales_order": {
      const [r] = await tx
        .select({ o: projects.ownerMemberId })
        .from(salesOrders)
        .innerJoin(projects, eq(salesOrders.projectId, projects.id))
        .where(eq(salesOrders.id, id))
        .limit(1)
      return r?.o ?? null
    }
    case "stage_approval_request": {
      const [r] = await tx
        .select({ o: funnels.ownerMemberId })
        .from(stageApprovalRequests)
        .innerJoin(
          funnels,
          eq(stageApprovalRequests.funnelId, funnels.id)
        )
        .where(eq(stageApprovalRequests.id, id))
        .limit(1)
      return r?.o ?? null
    }
    default:
      return null
  }
}

/**
 * Whether `ctx` may view/manage the record an attachment belongs to.
 * Approval permissions do not bypass ownership. Used by attachment actions
 * and the download route.
 */
export async function canAccessAttachable(
  tx: Tx,
  ctx: ServerContext,
  type: string,
  id: string,
  mode: "view" | "manage"
): Promise<boolean> {
  try {
    await requireAttachableEntitlement(type)
  } catch {
    return false
  }
  // Finance documents carry no owner — access is purely capability-based
  // (finance.view / finance.manage, already asserted by the caller via
  // ATTACH_PERMS) within the RLS-scoped tenant. Signed module entitlement
  // still applies: without finance, its attachments/activity are unavailable.
  if (type === "finance_doc") {
    return true
  }
  if (mode === "view" && canViewAllRecords(ctx)) return true
  if (mode === "manage" && canManageAllRecords(ctx)) return true
  const owner = await attachableOwner(tx, type, id)
  const scope = mode === "manage"
    ? await manageableMemberIds(tx, ctx)
    : await visibleMemberIds(tx, ctx)
  return ownsOrManages(scope, owner)
}
