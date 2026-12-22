"use server"

import { and, eq, inArray, asc, sql } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { db, runInTenant, type Tx } from "@/db"
import { requireContext, assertCan, type ServerContext } from "@/lib/actions"
import { type ActionResult, runAction } from "@/lib/action-result"
import { writeAudit } from "@/server/audit"
import { findActiveApproverMember, findManagerApprover, managerApproverQuery } from "@/server/services/approval-routing"
import { PERMISSIONS, permLabel } from "@/lib/permissions"
import {
  canEditRolePermissions,
  getDefaultPermissionsForSystemRole,
  isLockedOwnerRole,
} from "@/lib/role-permissions-policy"
import {
  getEntitledModuleMap,
  requireEntitledModule,
} from "@/lib/modules.server"
import {
  activateMembership,
  disableOrRemoveMembership,
  normalizeSeatEmail,
  releaseInvitation,
  reserveInvitation,
} from "@/lib/deployment-seats"
import {
  member,
  membershipProfiles,
  memberRoles,
  roles,
  rolePermissions,
  permissions,
  user,
  session,
  pendingInvites,
} from "@/db/schema"

/**
 * True if `memberId` is the only ACTIVE member holding the system "Owner" role
 * in the current tenant. Used to refuse demoting/disabling/removing the last
 * Owner (which would orphan the tenant). Must run inside the tenant tx.
 */
async function isLastOwner(tx: Tx, memberId: string): Promise<boolean> {
  const owners = await tx.execute<{ memberId: string }>(sql`
    SELECT DISTINCT mp.member_id AS "memberId"
    FROM membership_profiles mp
    JOIN roles r ON r.name = 'Owner' AND r.is_system = true AND r.tenant_id = mp.tenant_id
    WHERE mp.status = 'active'
      AND (
        EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id AND mr.role_id = r.id)
        OR (
          mp.role_id = r.id
          AND NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id)
        )
      )
  `)
  return owners.length === 1 && owners[0].memberId === memberId
}

/** True if `ctx.memberId` holds the built-in system "Owner" role in the current tenant. */
async function isTenantOwner(tx: Tx, ctx: Pick<ServerContext, "memberId" | "tenantId">): Promise<boolean> {
  if (!ctx.memberId) return false
  const [hit] = await tx.execute<{ hit: number }>(sql`
    SELECT 1 AS hit
    FROM membership_profiles mp
    JOIN roles r ON lower(trim(r.name)) = 'owner' AND r.is_system = true AND r.tenant_id = mp.tenant_id
    WHERE mp.member_id = ${ctx.memberId}
      AND mp.tenant_id = ${ctx.tenantId}
      AND mp.status = 'active'
      AND (
        EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id AND mr.role_id = r.id)
        OR (
          mp.role_id = r.id
          AND NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id)
        )
      )
    LIMIT 1
  `)
  return Boolean(hit)
}

/** Whether the current actor (Platform Admin or tenant Owner) may edit built-in system role permissions. */
export async function canEditSystemRoles(): Promise<boolean> {
  const ctx = await requireContext()
  if (ctx.isSuperadmin) return true
  return runInTenant(ctx.tenantId, (tx) => isTenantOwner(tx, ctx))
}

/**
 * Privilege-escalation guard for role assignment. A non-superadmin may only
 * assign a role whose every permission key they themselves hold — mirrors
 * `setRolePermissions`' subset check so an actor can't confer (via a role) a
 * permission they lack. Names the first withheld permission on rejection.
 * Must run inside the tenant tx.
 */
async function assertCanAssignRole(
  tx: Tx,
  ctx: ServerContext,
  roleId: string
): Promise<void> {
  if (ctx.isSuperadmin) return
  const rows = await tx
    .select({ key: permissions.key })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(eq(rolePermissions.roleId, roleId))
  const illegal = rows.find((r) => !ctx.permissions.has(r.key))
  if (illegal) {
    throw new Error(
      `You can't assign a role that grants a permission you don't hold yourself: "${permLabel(illegal.key)}".`
    )
  }
}

// ─── View shapes ─────────────────────────────────────────────────────────────

export type TeamMemberView = {
  memberId: string
  name: string
  email: string
  /** Legacy "primary" role (first of `roleIds`); kept for back-compat display. */
  roleId: string | null
  roleName: string | null
  /** Every role assigned to this member — access = the union of these grids. */
  roleIds: string[]
  roleNames: string[]
  managerMemberId: string | null
  managerName: string | null
  status: string
  /** Stamped on each sign-in. Null if the user has never logged in. */
  lastLoginAt: Date | null
  /** Approximate — newest session refresh (session.updatedAt, ~daily precision). */
  lastActiveAt: Date | null
}

export type TeamRoleView = {
  id: string
  name: string
  description: string | null
  isSystem: boolean
  tierLevel: number
  memberCount: number
  permissionCount: number
}

// ─── Reads ───────────────────────────────────────────────────────────────────

/**
 * Every member of the active tenant joined to their profile + role.
 * member/user are NOT RLS — query with `db`, filtered by organizationId.
 * membershipProfiles/roles ARE RLS — read them inside `runInTenant`.
 */
export async function listTeamMembers(): Promise<TeamMemberView[]> {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  // member + user (not RLS).
  const memberRows = await db
    .select({
      memberId: member.id,
      userId: member.userId,
      name: user.name,
      email: user.email,
      lastLoginAt: user.lastLoginAt,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.organizationId, ctx.tenantId))

  // Approximate "last active" = newest session refresh per user (session is not
  // RLS). session.updatedAt bumps ~daily, so this is a coarse recency signal.
  const userIds = memberRows.map((m) => m.userId)
  const activeRows = userIds.length
    ? await db
        .select({
          userId: session.userId,
          lastActiveAt: sql<Date | null>`max(${session.updatedAt})`,
        })
        .from(session)
        .where(inArray(session.userId, userIds))
        .groupBy(session.userId)
    : []
  const lastActiveByUser = new Map(activeRows.map((r) => [r.userId, r.lastActiveAt]))

  // membership profiles + roles + role assignments (RLS).
  const { profiles, roleRows, assignments } = await runInTenant(
    ctx.tenantId,
    async (tx) => {
      const profiles = await tx
        .select({
          memberId: membershipProfiles.memberId,
          roleId: membershipProfiles.roleId,
          managerMemberId: membershipProfiles.managerMemberId,
          status: membershipProfiles.status,
        })
        .from(membershipProfiles)
      const roleRows = await tx
        .select({ id: roles.id, name: roles.name })
        .from(roles)
      const assignments = await tx
        .select({ memberId: memberRoles.memberId, roleId: memberRoles.roleId })
        .from(memberRoles)
      return { profiles, roleRows, assignments }
    }
  )

  const profileByMember = new Map(profiles.map((p) => [p.memberId, p]))
  const roleNameById = new Map(roleRows.map((r) => [r.id, r.name]))
  const nameByMember = new Map(memberRows.map((m) => [m.memberId, m.name]))
  // member → assigned role ids (from the many-to-many join).
  const rolesByMember = new Map<string, string[]>()
  for (const a of assignments) {
    const arr = rolesByMember.get(a.memberId) ?? []
    arr.push(a.roleId)
    rolesByMember.set(a.memberId, arr)
  }

  return memberRows
    .map((m) => {
      const p = profileByMember.get(m.memberId)
      // Prefer the join table; fall back to the legacy single primary role.
      let roleIds = rolesByMember.get(m.memberId) ?? []
      if (roleIds.length === 0 && p?.roleId) roleIds = [p.roleId]
      // Stable, name-sorted for display.
      roleIds = [...roleIds].sort((a, b) =>
        (roleNameById.get(a) ?? "").localeCompare(roleNameById.get(b) ?? "")
      )
      const roleNames = roleIds.map((id) => roleNameById.get(id) ?? "").filter(Boolean)
      const managerMemberId = p?.managerMemberId ?? null
      return {
        memberId: m.memberId,
        name: m.name,
        email: m.email,
        roleId: roleIds[0] ?? null,
        roleName: roleNames[0] ?? null,
        roleIds,
        roleNames,
        managerMemberId,
        managerName: managerMemberId
          ? nameByMember.get(managerMemberId) ?? null
          : null,
        status: p?.status ?? "active",
        lastLoginAt: m.lastLoginAt ?? null,
        lastActiveAt: lastActiveByUser.get(m.userId) ?? null,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Roles for the tenant, with member + permission counts. */
export async function listTeamRoles(): Promise<TeamRoleView[]> {
  const advancedRoles = (await getEntitledModuleMap()).advancedRoles
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  return runInTenant(ctx.tenantId, async (tx) => {
    const roleRows = await tx
      .select()
      .from(roles)
      .where(eq(roles.tenantId, ctx.tenantId))
      .orderBy(sql`${roles.defaultTierLevel} desc`, asc(roles.name))

    const memberCounts =
      typeof tx.execute === "function"
        ? await tx.execute<{ roleId: string | null; count: number }>(sql`
            SELECT role_id AS "roleId", count(DISTINCT member_id)::int AS count
            FROM (
              SELECT mr.member_id, mr.role_id FROM member_roles mr
              UNION ALL
              SELECT mp.member_id, mp.role_id FROM membership_profiles mp
              WHERE mp.role_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id)
            ) combined
            GROUP BY role_id
          `)
        : await tx
            .select({
              roleId: membershipProfiles.roleId,
              count: sql<number>`count(*)::int`,
            })
            .from(membershipProfiles)
            .groupBy(membershipProfiles.roleId)

    const permCounts = await tx
      .select({
        roleId: rolePermissions.roleId,
        count: sql<number>`count(*)::int`,
      })
      .from(rolePermissions)
      .groupBy(rolePermissions.roleId)

    const memberCountByRole = new Map(
      memberCounts.map((r) => [r.roleId, Number(r.count)])
    )
    const permCountByRole = new Map(
      permCounts.map((r) => [r.roleId, Number(r.count)])
    )

    return roleRows.filter((r) => advancedRoles || r.isSystem).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      tierLevel: r.defaultTierLevel,
      memberCount: memberCountByRole.get(r.id) ?? 0,
      permissionCount: permCountByRole.get(r.id) ?? 0,
    }))
  })
}

export type RoleWithPermissions = TeamRoleView & { permissions: string[] }

/** All roles with their granted permission keys — for the roles page. */
export async function listRolesWithPermissions(): Promise<RoleWithPermissions[]> {
  await requireEntitledModule("advancedRoles")
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)
  const roleViews = await listTeamRoles()
  return runInTenant(ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({ roleId: rolePermissions.roleId, key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    const byRole = new Map<string, string[]>()
    for (const r of rows) {
      const arr = byRole.get(r.roleId) ?? []
      arr.push(r.key)
      byRole.set(r.roleId, arr)
    }
    return roleViews.map((r) => ({ ...r, permissions: byRole.get(r.id) ?? [] }))
  })
}

// ─── Role mutations ──────────────────────────────────────────────────────────

/** Replace the full permission set for a role. */
export async function setRolePermissions(
  roleId: string,
  keys: string[]
): Promise<ActionResult<void>> {
  return runAction(async () => {
    await requireEntitledModule("advancedRoles")
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.TENANT_MANAGE_ROLES)

    await runInTenant(ctx.tenantId, async (tx) => {
      const [role] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.id, roleId), eq(roles.tenantId, ctx.tenantId)))
        .limit(1)
      if (!role) throw new Error("Role not found.")

      if (isLockedOwnerRole(role)) {
        throw new Error("The Owner role always holds full permissions and can't be edited.")
      }

      if (role.isSystem) {
        const isOwner = ctx.isSuperadmin ? true : await isTenantOwner(tx, ctx)
        if (!canEditRolePermissions(role, { isSuperadmin: ctx.isSuperadmin, isOwner })) {
          throw new Error("Only Owner or Platform Admin can edit system roles' permissions.")
        }
      }

      if (!ctx.isSuperadmin) {
        // You can't edit the permissions of the role you yourself hold
        // (would let you grant yourself anything indirectly).
        if (ctx.memberId) {
          const [selfRole] = await tx.execute<{ hit: number }>(sql`
            SELECT 1 AS hit FROM (
              SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = ${ctx.memberId}
              UNION ALL
              SELECT mp.role_id FROM membership_profiles mp
              WHERE mp.member_id = ${ctx.memberId}
                AND mp.role_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM member_roles mr2 WHERE mr2.member_id = ${ctx.memberId})
            ) self_roles
            WHERE self_roles.role_id = ${roleId}
            LIMIT 1
          `)
          if (selfRole) {
            throw new Error("You can't edit your own role's permissions.")
          }
        }

        // You may only ADD/REMOVE permission keys you hold yourself. Keys
        // already on the role that you don't hold are left untouched.
        const currentRows = await tx
          .select({ key: permissions.key })
          .from(rolePermissions)
          .innerJoin(
            permissions,
            eq(rolePermissions.permissionId, permissions.id)
          )
          .where(eq(rolePermissions.roleId, roleId))
        const current = new Set(currentRows.map((r) => r.key))
        const next = new Set(keys)
        const changed = [
          ...[...next].filter((k) => !current.has(k)),
          ...[...current].filter((k) => !next.has(k)),
        ]
        const illegal = changed.filter((k) => !ctx.permissions.has(k))
        if (illegal.length) {
          throw new Error(
            `You can only grant or revoke permissions you hold yourself — "${permLabel(illegal[0])}" is not one of yours.`
          )
        }
      }

      const unique = Array.from(new Set(keys))
      const permRows = unique.length
        ? await tx
            .select({ id: permissions.id })
            .from(permissions)
            .where(inArray(permissions.key, unique))
        : []

      await tx
        .delete(rolePermissions)
        .where(eq(rolePermissions.roleId, roleId))

      if (permRows.length) {
        await tx.insert(rolePermissions).values(
          permRows.map((p) => ({
            tenantId: ctx.tenantId,
            roleId,
            permissionId: p.id,
          }))
        )
      }

      await writeAudit(tx, ctx, {
        action: "role.permissions_set",
        entityType: "role",
        entityId: roleId,
        after: { permissions: unique },
      })
    })

    revalidatePath("/team")
    revalidatePath("/team/roles")
  })
}

/** Reset a built-in system role (except Owner) back to its default template permissions. */
export async function resetSystemRolePermissions(
  roleId: string
): Promise<ActionResult<string[]>> {
  return runAction(async () => {
    await requireEntitledModule("advancedRoles")
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.TENANT_MANAGE_ROLES)

    const defaultKeys = await runInTenant(ctx.tenantId, async (tx) => {
      const [role] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.id, roleId), eq(roles.tenantId, ctx.tenantId)))
        .limit(1)
      if (!role) throw new Error("Role not found.")
      if (!role.isSystem) throw new Error("Only built-in system roles can be reset to defaults.")
      if (isLockedOwnerRole(role)) {
        throw new Error("The Owner role always holds full permissions and can't be edited.")
      }

      const isOwner = ctx.isSuperadmin ? true : await isTenantOwner(tx, ctx)
      if (!canEditRolePermissions(role, { isSuperadmin: ctx.isSuperadmin, isOwner })) {
        throw new Error("Only Owner or Platform Admin can reset system roles' permissions.")
      }

      const defaults = getDefaultPermissionsForSystemRole(role.name)
      if (!defaults) {
        throw new Error(`No default permission template found for "${role.name}".`)
      }

      const permRows = defaults.length
        ? await tx
            .select({ id: permissions.id, key: permissions.key })
            .from(permissions)
            .where(inArray(permissions.key, defaults))
        : []

      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId))
      if (permRows.length) {
        await tx.insert(rolePermissions).values(
          permRows.map((p) => ({
            tenantId: ctx.tenantId,
            roleId,
            permissionId: p.id,
          }))
        )
      }

      const applied = permRows.map((p) => p.key)
      await writeAudit(tx, ctx, {
        action: "role.permissions_reset",
        entityType: "role",
        entityId: roleId,
        after: { permissions: applied },
      })
      return applied
    })

    revalidatePath("/team")
    revalidatePath("/team/roles")
    return defaultKeys
  })
}

function validateRoleInput(name: string) {
  if (name.trim().length === 0) throw new Error("Role name is required.")
}

export async function createRole(input: {
  name: string
  /** Legacy seniority tier — dormant (access is now the union of role grids). */
  tier?: number
}): Promise<ActionResult<TeamRoleView>> {
  return runAction(async () => {
    await requireEntitledModule("advancedRoles")
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.TENANT_MANAGE_ROLES)
    validateRoleInput(input.name)

    const view = await runInTenant(ctx.tenantId, async (tx) => {
      const name = input.name.trim()
      const [existing] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, ctx.tenantId), eq(roles.name, name)))
        .limit(1)
      if (existing) throw new Error("A role with that name already exists.")

      const [created] = await tx
        .insert(roles)
        .values({
          tenantId: ctx.tenantId,
          name,
          defaultTierLevel: input.tier ?? 0,
          isSystem: false,
        })
        .returning()
      await writeAudit(tx, ctx, {
        action: "role.created",
        entityType: "role",
        entityId: created.id,
        after: { name: created.name, tierLevel: created.defaultTierLevel },
      })
      return {
        id: created.id,
        name: created.name,
        description: created.description,
        isSystem: created.isSystem,
        tierLevel: created.defaultTierLevel,
        memberCount: 0,
        permissionCount: 0,
      }
    })

    revalidatePath("/team")
    return view
  })
}

export async function updateRole(
  id: string,
  input: { name: string; tier?: number }
): Promise<ActionResult<void>> {
  return runAction(async () => {
  await requireEntitledModule("advancedRoles")
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_ROLES)
  validateRoleInput(input.name)

  await runInTenant(ctx.tenantId, async (tx) => {
    const [role] = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.id, id), eq(roles.tenantId, ctx.tenantId)))
      .limit(1)
    if (!role) throw new Error("Role not found.")

    const name = input.name.trim()
    // System roles are immutable templates: they can't be renamed.
    if (role.isSystem && name !== role.name) {
      throw new Error("System roles can't be renamed.")
    }

    if (name !== role.name) {
      const [clash] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, ctx.tenantId), eq(roles.name, name)))
        .limit(1)
      if (clash) throw new Error("A role with that name already exists.")
    }

    await tx
      .update(roles)
      .set({
        name: role.isSystem ? role.name : name,
        updatedAt: new Date(),
      })
      .where(eq(roles.id, id))

    await writeAudit(tx, ctx, {
      action: "role.updated",
      entityType: "role",
      entityId: id,
      before: { name: role.name },
      after: {
        name: role.isSystem ? role.name : name,
      },
    })
  })

  revalidatePath("/team")
  })
}

export async function deleteRole(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
  await requireEntitledModule("advancedRoles")
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_ROLES)

  await runInTenant(ctx.tenantId, async (tx) => {
    const [role] = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.id, id), eq(roles.tenantId, ctx.tenantId)))
      .limit(1)
    if (!role) throw new Error("Role not found.")
    if (role.isSystem) throw new Error("System roles can't be deleted.")

    const [inUse] = await tx.execute<{ hit: number }>(sql`
      SELECT 1 AS hit FROM member_roles WHERE role_id = ${id}
      UNION ALL
      SELECT 1 AS hit FROM membership_profiles mp
      WHERE mp.role_id = ${id}
        AND NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = mp.member_id)
      LIMIT 1
    `)
    if (inUse) throw new Error("Role is in use")

    await tx.delete(roles).where(eq(roles.id, id))

    await writeAudit(tx, ctx, {
      action: "role.deleted",
      entityType: "role",
      entityId: id,
      before: { name: role.name, tierLevel: role.defaultTierLevel },
    })
  })

  revalidatePath("/team")
  })
}

// ─── Member mutations ────────────────────────────────────────────────────────

export async function addMember(input: {
  email: string
  roleId: string
}): Promise<ActionResult<{ invited: boolean }>> {
  return runAction(async () => {
  const advancedRoles = (await getEntitledModuleMap()).advancedRoles
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  const rawEmail = input.email ?? ""
  if (!rawEmail.trim()) throw new Error("Email is required.")
  const email = normalizeSeatEmail(rawEmail)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid email address.")
  }
  if (!input.roleId) throw new Error("Pick a role.")

  // Validate the role (tenant ownership, tier ceiling, permission subset)
  // BEFORE creating the member row — a failed insert below would otherwise
  // leave a profile-less but `active`-resolving member (an unintended foothold).
  const roleTier = await runInTenant(ctx.tenantId, async (tx) => {
    const [role] = await tx
      .select({
        id: roles.id,
        tier: roles.defaultTierLevel,
        isSystem: roles.isSystem,
      })
      .from(roles)
      .where(and(eq(roles.id, input.roleId), eq(roles.tenantId, ctx.tenantId)))
      .limit(1)
    if (!role) throw new Error("Role not found.")
    if (!advancedRoles && !role.isSystem) {
      await requireEntitledModule("advancedRoles")
    }
    // Can't confer (via a role) a permission the actor doesn't hold.
    await assertCanAssignRole(tx, ctx, input.roleId)
    return role.tier
  })

  // Find a user by email (case-insensitive). user is not RLS. This runs only
  // after a custom role has passed the signed Advanced Roles gate.
  const [u] = await db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = lower(${email})`)
    .limit(1)

  // Already a member of this tenant? (member is not RLS.)
  if (u) {
    const [existingMember] = await db
      .select({ id: member.id })
      .from(member)
      .where(
        and(eq(member.userId, u.id), eq(member.organizationId, ctx.tenantId))
      )
      .limit(1)
    if (existingMember) throw new Error("Already a member.")
  }

  // No user with that email yet: record a PENDING INVITE that the auth hooks
  // consume on their first sign-in (creating the member + profile with this
  // role/tier). Upsert so re-inviting updates the role/tier.
  if (!u) {
    await reserveInvitation({
      tenantId: ctx.tenantId,
      email,
      roleId: input.roleId,
      tierLevel: roleTier,
      invitedByMemberId: ctx.memberId,
      actor: { userId: ctx.userId, memberId: ctx.memberId! },
    })
    revalidatePath("/team")
    return { invited: true }
  }

  await activateMembership({
    tenantId: ctx.tenantId,
    userId: u.id,
    roleId: input.roleId,
    tierLevel: roleTier,
    actor: { userId: ctx.userId, memberId: ctx.memberId! },
  })

  revalidatePath("/team")
  return { invited: false }
  })
}

export type PendingInviteView = {
  id: string
  email: string
  roleName: string | null
  tierLevel: number
  invitedByName: string | null
  createdAt: Date
}

/** Invites awaiting the person's first sign-in, newest first. */
export async function listPendingInvites(): Promise<PendingInviteView[]> {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)
  return runInTenant(ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: pendingInvites.id,
        email: pendingInvites.email,
        roleName: roles.name,
        tierLevel: pendingInvites.tierLevel,
        invitedByName: user.name,
        createdAt: pendingInvites.createdAt,
      })
      .from(pendingInvites)
      .leftJoin(roles, eq(pendingInvites.roleId, roles.id))
      .leftJoin(member, eq(pendingInvites.invitedByMemberId, member.id))
      .leftJoin(user, eq(member.userId, user.id))
      .orderBy(sql`${pendingInvites.createdAt} desc`)
    return rows
  })
}

export async function revokePendingInvite(
  id: string
): Promise<ActionResult<void>> {
  return runAction(async () => {
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)
    await releaseInvitation({
      tenantId: ctx.tenantId,
      invitationId: id,
      actor: { userId: ctx.userId, memberId: ctx.memberId! },
    })
    revalidatePath("/team")
  })
}

async function resyncPendingStageApprovers(tx: Tx, tenantId: string) {
  if (typeof (tx as { execute?: unknown }).execute !== "function") return
  await tx.execute(sql`
    UPDATE stage_approval_requests r
    SET approver_member_id = COALESCE(
      (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.STAGE_ADVANCE_APPROVE)}),
      CASE WHEN r.won_quotation_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM membership_profiles req_profile
        WHERE req_profile.member_id = r.requester_member_id
          AND req_profile.status = 'active'
          AND EXISTS (
            SELECT 1 FROM role_permissions rp
            JOIN permissions perm ON perm.id = rp.permission_id
            WHERE perm.key = ${PERMISSIONS.QUOTATION_MANAGE_ANY}
              AND rp.role_id IN (
                SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = req_profile.member_id
                UNION ALL
                SELECT req_profile.role_id WHERE NOT EXISTS (
                  SELECT 1 FROM member_roles mr WHERE mr.member_id = req_profile.member_id
                )
              )
          )
      ) THEN (
        SELECT COALESCE(
          NULLIF((${managerApproverQuery(sql`f.owner_member_id`, PERMISSIONS.STAGE_ADVANCE_APPROVE)}), r.requester_member_id),
          (
            SELECT profile.member_id FROM membership_profiles profile
            WHERE profile.member_id = f.owner_member_id
              AND profile.status = 'active'
              AND profile.member_id <> r.requester_member_id
              AND EXISTS (
                SELECT 1 FROM role_permissions rp
                JOIN permissions perm ON perm.id = rp.permission_id
                WHERE perm.key = ${PERMISSIONS.STAGE_ADVANCE_APPROVE}
                  AND rp.role_id IN (
                    SELECT mr.role_id FROM member_roles mr WHERE mr.member_id = profile.member_id
                    UNION ALL
                    SELECT profile.role_id WHERE NOT EXISTS (
                      SELECT 1 FROM member_roles mr WHERE mr.member_id = profile.member_id
                    )
                  )
              )
            LIMIT 1
          )
        )
        FROM funnels f WHERE f.id = r.funnel_id AND f.tenant_id = r.tenant_id
      ) END
    ),
    updated_at = now()
    WHERE r.tenant_id = ${tenantId} AND r.status = 'pending'
  `)
  await tx.execute(sql`
    UPDATE lead_conversion_approval_requests r
    SET approver_member_id = (${managerApproverQuery(sql`r.requester_member_id`, PERMISSIONS.LEAD_CONVERSION_MANAGER_APPROVE)})
    WHERE r.tenant_id = ${tenantId}
      AND r.status = 'pending'
      AND r.account_confirmed_by IS NOT NULL
  `)
  await tx.execute(sql`
    UPDATE quotations q
    SET approver_member_id = (
      SELECT (${managerApproverQuery(sql`COALESCE(submission.actor_member_id, f.owner_member_id)`, PERMISSIONS.QUOTATION_APPROVE)})
      FROM funnels f
      LEFT JOIN LATERAL (
        SELECT a.actor_member_id FROM audit_log a
        WHERE a.tenant_id = q.tenant_id AND a.entity_type = 'quotation'
          AND a.entity_id = q.id::text AND a.action = 'quotation.submitted_for_approval'
          AND a.outcome = 'success'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1
      ) submission ON true
      WHERE f.id = q.funnel_id AND f.tenant_id = q.tenant_id
    ),
    updated_at = now()
    WHERE q.tenant_id = ${tenantId}
      AND q.status = 'pending_approval'
      AND q.deleted_at IS NULL
  `)
}

export async function updateMember(
  memberId: string,
  input: {
    name?: string
    /** Full set of roles for the member (many-to-many). Union = effective access. */
    roleIds?: string[]
    managerMemberId?: string | null
  }
): Promise<ActionResult<{ managerApprovalWarning?: string }>> {
  return runAction(async () => {
  const advancedRoles = (await getEntitledModuleMap()).advancedRoles
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  const displayName = input.name?.trim().replace(/\s+/g, " ")
  if (input.name !== undefined && (!displayName || displayName.length > 100)) {
    throw new Error("Name must be between 1 and 100 characters.")
  }

  if (input.managerMemberId && input.managerMemberId === memberId) {
    throw new Error("A member can't manage themselves.")
  }

  const isSelf = ctx.memberId === memberId
  let managerApprovalWarning: string | undefined

  await runInTenant(ctx.tenantId, async (tx) => {
    const [target] = await tx
      .select({ managerMemberId: membershipProfiles.managerMemberId })
      .from(membershipProfiles)
      .where(eq(membershipProfiles.memberId, memberId))
      .limit(1)
    if (!target) throw new Error("Member profile not found.")

    if (displayName) {
      const [targetMember] = await tx.select({ userId: member.userId }).from(member)
        .where(and(eq(member.id, memberId), eq(member.organizationId, ctx.tenantId))).limit(1)
      if (!targetMember) throw new Error("Member not found.")
      await tx.update(user).set({ name: displayName, updatedAt: new Date() })
        .where(eq(user.id, targetMember.userId))
    }

    // ── Roles (many-to-many) ─────────────────────────────────────────────
    if (input.roleIds !== undefined) {
      if (isSelf && !ctx.isSuperadmin) {
        throw new Error("You can't change your own roles.")
      }
      // Every role must belong to this tenant, and you can't confer (via a
      // role) a permission you don't hold yourself.
      const found = input.roleIds.length
        ? await tx
            .select({ id: roles.id, isSystem: roles.isSystem })
            .from(roles)
            .where(
              and(inArray(roles.id, input.roleIds), eq(roles.tenantId, ctx.tenantId))
            )
        : []
      const valid = new Set(found.map((r) => r.id))
      for (const rid of input.roleIds) {
        if (!valid.has(rid)) throw new Error("Role not found.")
        if (!advancedRoles && !found.find((role) => role.id === rid)?.isSystem) {
          await requireEntitledModule("advancedRoles")
        }
        await assertCanAssignRole(tx, ctx, rid)
      }
      // Protect the last Owner: can't strip the Owner role off the last owner.
      const [ownerRole] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(
          and(
            eq(roles.name, "Owner"),
            eq(roles.isSystem, true),
            eq(roles.tenantId, ctx.tenantId)
          )
        )
        .limit(1)
      if (
        ownerRole &&
        !input.roleIds.includes(ownerRole.id) &&
        (await isLastOwner(tx, memberId))
      ) {
        throw new Error("You can't remove the Owner role from the last Owner.")
      }

      await tx.delete(memberRoles).where(eq(memberRoles.memberId, memberId))
      if (input.roleIds.length) {
        await tx.insert(memberRoles).values(
          input.roleIds.map((roleId) => ({
            tenantId: ctx.tenantId,
            memberId,
            roleId,
          }))
        )
      }
      // Keep the legacy primary role_id in sync (first role) for back-compat.
      await tx
        .update(membershipProfiles)
        .set({ roleId: input.roleIds[0] ?? null, updatedAt: new Date() })
        .where(eq(membershipProfiles.memberId, memberId))
    }

    // ── Reporting line (manager) ─────────────────────────────────────────
    if (input.managerMemberId !== undefined) {
      if (input.managerMemberId) {
        const [mgr] = await tx
          .select({ status: membershipProfiles.status })
          .from(membershipProfiles)
          .where(eq(membershipProfiles.memberId, input.managerMemberId))
          .limit(1)
        if (!mgr || mgr.status !== "active") {
          throw new Error("Manager must be an active member of this organization.")
        }
        // No cycles: walking UP from the proposed manager must never reach the edited member.
        const uplines = await tx
          .select({
            memberId: membershipProfiles.memberId,
            managerId: membershipProfiles.managerMemberId,
          })
          .from(membershipProfiles)
        const managerOf = new Map(uplines.map((r) => [r.memberId, r.managerId]))
        const seen = new Set<string>()
        let cursor: string | null = input.managerMemberId
        while (cursor) {
          if (cursor === memberId) {
            throw new Error("That manager assignment would create a reporting cycle.")
          }
          if (seen.has(cursor)) break
          seen.add(cursor)
          cursor = managerOf.get(cursor) ?? null
        }
      }
      await tx
        .update(membershipProfiles)
        .set({ managerMemberId: input.managerMemberId, updatedAt: new Date() })
        .where(eq(membershipProfiles.memberId, memberId))

      if (input.managerMemberId && typeof (tx as { execute?: unknown }).execute === "function") {
        const directApprover = await findActiveApproverMember(
          tx,
          input.managerMemberId,
          PERMISSIONS.STAGE_ADVANCE_APPROVE
        )
        const uplineApprover = directApprover
          ? directApprover
          : await findManagerApprover(tx, input.managerMemberId, PERMISSIONS.STAGE_ADVANCE_APPROVE)
        if (!uplineApprover) {
          managerApprovalWarning =
            "The selected manager does not have an active stage-approval upline (stage.advance.approve). Approvals routed through them may be blocked until an eligible approver is assigned."
        }
      }
    }

    if (input.roleIds !== undefined || input.managerMemberId !== undefined) {
      await resyncPendingStageApprovers(tx, ctx.tenantId)
    }

    await writeAudit(tx, ctx, {
      action: "member.updated",
      entityType: "member",
      entityId: memberId,
      after: { name: displayName, roleIds: input.roleIds, managerMemberId: input.managerMemberId },
    })
  })

  revalidatePath("/team")
  if (input.roleIds !== undefined || input.managerMemberId !== undefined) revalidatePath("/approvals")
  if (displayName) revalidatePath("/funnel")
  return managerApprovalWarning ? { managerApprovalWarning } : {}
  })
}

/**
 * Activate or disable a member without deleting them. A disabled member keeps
 * their row/history but gets zero effective permissions (enforced in
 * getServerContext), so access is revoked immediately and reversibly.
 */
export async function setMemberStatus(
  memberId: string,
  status: "active" | "disabled"
): Promise<ActionResult<void>> {
  return runAction(async () => {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  if (status !== "active" && status !== "disabled") {
    throw new Error("Invalid member status.")
  }
  if (ctx.memberId && ctx.memberId === memberId) {
    throw new Error("You can't change your own status.")
  }

  const memberRow = await runInTenant(ctx.tenantId, async (tx) => {
    const [profile] = await tx
      .select({
        status: membershipProfiles.status,
        roleId: membershipProfiles.roleId,
        tierLevel: membershipProfiles.tierLevel,
      })
      .from(membershipProfiles)
      .where(eq(membershipProfiles.memberId, memberId))
      .limit(1)
    if (!profile) throw new Error("Member profile not found.")
    return profile
  })

  if (status === "active" && memberRow.status !== "active") {
    const [target] = await db.select({ userId: member.userId }).from(member)
      .where(and(eq(member.id, memberId), eq(member.organizationId, ctx.tenantId))).limit(1)
    if (!target) throw new Error("Member profile not found.")
    await activateMembership({
      tenantId: ctx.tenantId,
      memberId,
      userId: target.userId,
      roleId: memberRow.roleId,
      tierLevel: memberRow.tierLevel,
      actor: { userId: ctx.userId, memberId: ctx.memberId! },
    })
  } else if (status === "disabled" && memberRow.status !== "disabled") {
    await disableOrRemoveMembership({
      tenantId: ctx.tenantId,
      memberId,
      remove: false,
      actor: { userId: ctx.userId, memberId: ctx.memberId! },
    })
  }

  await runInTenant(ctx.tenantId, (tx) => resyncPendingStageApprovers(tx, ctx.tenantId))
  revalidatePath("/team")
  revalidatePath("/approvals")
  })
}

export async function removeMember(memberId: string): Promise<ActionResult<void>> {
  return runAction(async () => {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_MANAGE_USERS)

  if (ctx.memberId && ctx.memberId === memberId) {
    throw new Error("You can't remove yourself.")
  }

  await runInTenant(ctx.tenantId, async (tx) => {
    const owned = await tx.execute<{ kind: string; n: number }>(sql`
      SELECT 'account' AS kind, count(*)::int AS n FROM accounts WHERE tenant_id = ${ctx.tenantId} AND owner_member_id = ${memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'lead', count(*)::int FROM leads WHERE tenant_id = ${ctx.tenantId} AND owner_member_id = ${memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'opportunity', count(*)::int FROM opportunities WHERE tenant_id = ${ctx.tenantId} AND owner_member_id = ${memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'funnel', count(*)::int FROM funnels WHERE tenant_id = ${ctx.tenantId} AND owner_member_id = ${memberId} AND deleted_at IS NULL
    `)
    const holding = owned.filter((r) => r.n > 0)
    if (holding.length > 0) {
      const summary = holding.map((r) => `${r.n} ${r.kind}${r.n === 1 ? "" : "s"}`).join(", ")
      throw new Error(
        `This team member still owns active CRM records (${summary}). Reassign those records to another owner (or disable the member instead) before removing them.`
      )
    }
  })

  try {
    await disableOrRemoveMembership({
      tenantId: ctx.tenantId,
      memberId,
      remove: true,
      actor: { userId: ctx.userId, memberId: ctx.memberId! },
    })
  } catch (error) {
    const err = error as { code?: string; cause?: { code?: string } }
    if (err?.code === "23503" || err?.cause?.code === "23503") {
      throw new Error(
        "This member is still referenced by existing records or approvals. Reassign their records or disable them instead."
      )
    }
    throw error
  }

  await runInTenant(ctx.tenantId, (tx) => resyncPendingStageApprovers(tx, ctx.tenantId))
  revalidatePath("/team")
  revalidatePath("/approvals")
  })
}
