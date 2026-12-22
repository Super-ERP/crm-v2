import "server-only"
import { sql, type SQL } from "drizzle-orm"
import type { Tx } from "@/db"

/**
 * Resolve the first eligible reporting manager in one bounded query.
 * RLS scopes every table to the caller's tenant. Match normal authorization:
 * union assigned roles; use the legacy primary role only when none are assigned.
 */
export function managerApproverQuery(memberId: string | SQL, permission: string): SQL {
  return sql`
    WITH RECURSIVE reporting_line AS (
      SELECT p.manager_member_id AS member_id, 1 AS depth,
        ARRAY[p.member_id, p.manager_member_id]::text[] AS seen
      FROM membership_profiles p
      WHERE p.member_id = ${memberId} AND p.manager_member_id IS NOT NULL
        AND p.manager_member_id <> p.member_id
      UNION ALL
      SELECT p.manager_member_id, line.depth + 1, line.seen || p.manager_member_id
      FROM reporting_line line
      JOIN membership_profiles p ON p.member_id = line.member_id
      WHERE line.depth < 25 AND p.manager_member_id IS NOT NULL
        AND NOT (p.manager_member_id = ANY(line.seen))
    )
    SELECT profile.member_id AS "memberId"
    FROM reporting_line line
    JOIN membership_profiles profile ON profile.member_id = line.member_id
    WHERE profile.status = 'active' AND EXISTS (
      SELECT 1 FROM role_permissions rp
      JOIN permissions perm ON perm.id = rp.permission_id
      WHERE perm.key = ${permission} AND rp.role_id IN (
        SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = profile.member_id
        UNION ALL
        SELECT profile.role_id WHERE NOT EXISTS (
          SELECT 1 FROM member_roles mr WHERE mr.member_id = profile.member_id
        )
      )
    )
    ORDER BY line.depth LIMIT 1
  `
}

export async function findManagerApprover(tx: Tx, memberId: string, permission: string): Promise<string | null> {
  const rows = await tx.execute<{ memberId: string }>(managerApproverQuery(memberId, permission))
  return rows[0]?.memberId ?? null
}

export async function requireManagerApprover(tx: Tx, memberId: string, permission: string): Promise<string> {
  const approver = await findManagerApprover(tx, memberId, permission)
  if (!approver) throw new Error("No eligible manager is available. Ask an administrator to configure your reporting manager and their approval permission.")
  return approver
}

export async function findActiveApproverMember(tx: Tx, memberId: string, permission: string): Promise<string | null> {
  const rows = await tx.execute<{ memberId: string }>(sql`
    SELECT profile.member_id AS "memberId"
    FROM membership_profiles profile
    WHERE profile.member_id = ${memberId} AND profile.status = 'active' AND EXISTS (
      SELECT 1 FROM role_permissions rp
      JOIN permissions perm ON perm.id = rp.permission_id
      WHERE perm.key = ${permission} AND rp.role_id IN (
        SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = profile.member_id
        UNION ALL
        SELECT profile.role_id WHERE NOT EXISTS (
          SELECT 1 FROM member_roles mr WHERE mr.member_id = profile.member_id
        )
      )
    )
    LIMIT 1
  `)
  return rows[0]?.memberId ?? null
}

/** Shared stage/owner-fallback approver resolution used by stage moves and inbox routing. */
export async function resolveApprover(
  tx: Tx,
  requesterMemberId: string,
  permission: string,
  opts?: { funnelOwnerMemberId?: string | null; allowOwnerFallback?: boolean }
): Promise<string | null> {
  const direct = await findManagerApprover(tx, requesterMemberId, permission)
  if (direct) return direct
  if (opts?.allowOwnerFallback && opts.funnelOwnerMemberId && opts.funnelOwnerMemberId !== requesterMemberId) {
    const ownerManager = await findManagerApprover(tx, opts.funnelOwnerMemberId, permission)
    if (ownerManager && ownerManager !== requesterMemberId) return ownerManager
    const ownerSelf = await findActiveApproverMember(tx, opts.funnelOwnerMemberId, permission)
    if (ownerSelf) return ownerSelf
  }
  return null
}

/** Only active approvers at the top of their reporting line may act directly.
 * A missing/ineligible superior is a configuration error, not a bypass.
 * Platform superadmins retain the existing operational override.
 */
export async function resolveApprovalRoute(
  tx: Tx,
  ctx: { memberId: string | null; isSuperadmin: boolean; can: (permission: string) => boolean },
  permission: string,
): Promise<{ direct: boolean; approverMemberId: string | null }> {
  if (ctx.isSuperadmin) return { direct: true, approverMemberId: null }
  if (!ctx.memberId) throw new Error("No member context")
  const [profile] = await tx.execute<{ managerMemberId: string | null; status: string }>(sql`
    SELECT manager_member_id AS "managerMemberId", status FROM membership_profiles
    WHERE member_id = ${ctx.memberId} LIMIT 1
  `)
  if (!profile || profile.status !== "active") {
    throw new Error("An active reporting profile is required. Ask an administrator to configure your reporting line.")
  }
  if (ctx.can(permission) && profile.managerMemberId === null) {
    return { direct: true, approverMemberId: null }
  }
  return { direct: false, approverMemberId: await requireManagerApprover(tx, ctx.memberId, permission) }
}
