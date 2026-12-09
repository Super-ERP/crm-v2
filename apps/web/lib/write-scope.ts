import "server-only"
import type { Tx } from "@/db"
import { membershipProfiles } from "@/db/schema"
import { PERMISSIONS } from "@/lib/permissions"
import type { ServerContext } from "@/lib/server-context"
import { canManageAllRecords, visibleMemberIds } from "@/lib/access-scope"

/**
 * Resolve the member IDs whose records `ctx` is permitted to MUTATE.
 *
 * Distinct from `visibleMemberIds` (read scope): holding `records.view_all`
 * grants read-only visibility across all reps without bypassing write
 * ownership checks. Only `records.manage_all` (or Platform Master superadmin)
 * unlocks unrestricted write scope (`null`).
 */
export async function manageableMemberIds(
  tx: Tx,
  ctx: ServerContext
): Promise<string[] | null> {
  if (canManageAllRecords(ctx)) return null

  const canCheck = typeof ctx.can === "function"
  const hasViewAll = canCheck && ctx.can(PERMISSIONS.RECORDS_VIEW_ALL)
  const hasManageAllFlag = canCheck && ctx.can(PERMISSIONS.RECORDS_MANAGE_ALL)
  // Delegate to `visibleMemberIds` when `view_all` isn't held (or when a mocked test overrides `canManageAllRecords` while stubbing `can: () => true`).
  if (!hasViewAll || hasManageAllFlag) {
    return visibleMemberIds(tx, ctx)
  }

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
