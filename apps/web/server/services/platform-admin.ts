import "server-only"

import { and, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm"

import { db, runInTenant } from "@/db"
import {
  apiKeys,
  emailOutbox,
  member,
  memberRoles,
  membershipProfiles,
  operatorAlerts,
  organization,
  pendingInvites,
  roles,
  session,
  tenantSettings,
  twoFactor,
  user,
} from "@/db/schema"
import { listAllOrganizations, type OrgRow } from "@/app/(app)/_shared/entity-actions"
import {
  canAllowUnreleasedModules,
  getDeploymentSettings,
  type DeploymentSettings,
} from "@/lib/deployment-control"
import { getDeploymentSeatUsage, type DeploymentSeatResult } from "@/lib/deployment-seats"
import { env } from "@/lib/env"
import { drainEmailOutbox, getEmailStatusSummary, type EmailStatusSummary } from "@/server/services/mailer"
import { listOperatorAlerts } from "@/server/services/operator-alerts"
import type { OperatorAlertRow } from "@/server/services/operator-alerts-types"

export type PlatformUserMembership = {
  organizationId: string
  organizationName: string
  memberId: string
  roleNames: string[]
  status: string
  tierLevel: number
}

export type PlatformUserRow = {
  id: string
  name: string
  email: string
  isSuperadmin: boolean
  isVendorSupport: boolean
  isBreakGlass: boolean
  twoFactorEnabled: boolean
  lastLoginAt: Date | null
  createdAt: Date
  activeSessions: number
  seatConsuming: boolean
  memberships: PlatformUserMembership[]
}

export type PlatformPendingInviteRow = {
  id: string
  tenantId: string
  tenantName: string
  email: string
  roleName: string | null
  expiresAt: Date
  createdAt: Date
}

export type PlatformApiKeyRow = {
  id: string
  tenantId: string
  tenantName: string
  memberId: string
  userName: string
  userEmail: string
  name: string
  keyPrefix: string
  createdAt: Date
  expiresAt: Date
  lastUsedAt: Date | null
  revokedAt: Date | null
  expired: boolean
}

export type PlatformOutboxCounts = {
  pending: number
  sending: number
  sent: number
  failed: number
  skipped: number
}

export type PlatformOutboxItem = {
  id: string
  tenantId: string
  tenantName: string
  recipientEmail: string
  subject: string
  status: string
  attempts: number
  maxAttempts: number
  lastError: string | null
  createdAt: Date
  nextAttemptAt: Date
}

export type PlatformSystemDiagnostics = {
  deploymentEnv: string
  nodeEnv: string
  allowUnreleasedModules: boolean
  releaseTag: string | null
  sourceCommitSha: string | null
  migrationVersion: string | null
  migrationPublishedAt: Date | null
  configuredOwnerEmail: string | null
  dbHealthy: boolean
  dbLatencyMs: number | null
  locationCatalogueSource: string | null
  locationCatalogueImportedAt: Date | null
  microsoftConfigured: boolean
  microsoftAllowedDomains: string[]
  storageDriver: string
  demoMode: boolean
  demoTenantId: string
}

export type PlatformAdminSnapshot = {
  settings: DeploymentSettings
  seatUsage: DeploymentSeatResult
  allowUnreleasedModules: boolean
  deploymentEnv: string
  activeNonAdminSessionCount: number
  organizations: OrgRow[]
  demoTenantId: string
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
  emailStatus: EmailStatusSummary
  outboxCounts: PlatformOutboxCounts
  outboxItems: PlatformOutboxItem[]
  system: PlatformSystemDiagnostics
  alerts: OperatorAlertRow[]
  unresolvedAlertCount: number
}

const DEFAULT_SETTINGS: DeploymentSettings = {
  serviceMode: "active",
  maintenanceMessage: null,
  seatLimit: null,
  moduleIds: ["advancedRoles", "documentation"],
  revision: 1,
  updatedBy: null,
  updatedAt: new Date(0),
}

export async function loadPlatformAdminSnapshot(
  actorUserId: string
): Promise<PlatformAdminSnapshot> {
  const demoTenantId = process.env.DEMO_TENANT_ID?.trim() || "demo-entity"
  const allowUnreleasedModules = canAllowUnreleasedModules()
  const deploymentEnv = env.DEPLOYMENT_ENV

  const [
    settingsRow,
    seatUsage,
    organizations,
    alerts,
    unresolvedRow,
    system,
  ] = await Promise.all([
    getDeploymentSettings(),
    getDeploymentSeatUsage(),
    listAllOrganizations(),
    listOperatorAlerts({ limit: 100 }),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(operatorAlerts)
      .where(isNull(operatorAlerts.resolvedAt)),
    loadSystemDiagnostics(actorUserId, allowUnreleasedModules, demoTenantId),
  ])

  const [usersData, { outboxCounts, outboxItems }] = await Promise.all([
    loadUsersAndAccessData(organizations),
    loadEmailOutboxSummary(organizations),
  ])

  const activeNonAdminSessionCount = usersData.users
    .filter((u) => !u.isSuperadmin)
    .reduce((sum, u) => sum + u.activeSessions, 0)

  return {
    settings: settingsRow ?? DEFAULT_SETTINGS,
    seatUsage,
    allowUnreleasedModules,
    deploymentEnv,
    activeNonAdminSessionCount,
    organizations,
    demoTenantId,
    users: usersData.users,
    pendingInvites: usersData.pendingInvites,
    apiKeys: usersData.apiKeys,
    emailStatus: getEmailStatusSummary(),
    outboxCounts,
    outboxItems,
    system,
    alerts,
    unresolvedAlertCount: Number(unresolvedRow[0]?.count ?? 0),
  }
}

async function loadUsersAndAccessData(
  orgRows: Array<{ id: string; name: string }>
): Promise<{
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
}> {
  const now = new Date()
  const [userRows, sessionRows, twoFactorRows, memberRows] = await Promise.all([
    db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        isSuperadmin: user.isSuperadmin,
        isVendorSupport: user.isVendorSupport,
        isBreakGlass: user.isBreakGlass,
        twoFactorEnabled: user.twoFactorEnabled,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
      })
      .from(user)
      .orderBy(user.email),
    db
      .select({ userId: session.userId })
      .from(session)
      .where(gt(session.expiresAt, now)),
    db
      .select({ userId: twoFactor.userId, verified: twoFactor.verified })
      .from(twoFactor),
    db
      .select({
        id: member.id,
        organizationId: member.organizationId,
        userId: member.userId,
      })
      .from(member),
  ])

  const orgNameMap = new Map(orgRows.map((o) => [o.id, o.name]))
  const userById = new Map(userRows.map((u) => [u.id, u]))
  const sessionCounts = new Map<string, number>()
  for (const row of sessionRows) {
    sessionCounts.set(row.userId, (sessionCounts.get(row.userId) ?? 0) + 1)
  }
  const verifiedTwoFactorUsers = new Set(
    twoFactorRows.filter((row) => row.verified).map((row) => row.userId)
  )

  const tenantData = await Promise.all(
    orgRows.map((org) =>
      runInTenant(org.id, async (tx) => {
        const [profiles, roleAssignments, roleList, invites, keys] =
          await Promise.all([
            tx
              .select({
                memberId: membershipProfiles.memberId,
                roleId: membershipProfiles.roleId,
                tierLevel: membershipProfiles.tierLevel,
                status: membershipProfiles.status,
              })
              .from(membershipProfiles),
            tx
              .select({
                memberId: memberRoles.memberId,
                roleName: roles.name,
              })
              .from(memberRoles)
              .innerJoin(roles, eq(roles.id, memberRoles.roleId)),
            tx.select({ id: roles.id, name: roles.name }).from(roles),
            tx
              .select({
                id: pendingInvites.id,
                email: pendingInvites.email,
                roleId: pendingInvites.roleId,
                expiresAt: pendingInvites.expiresAt,
                createdAt: pendingInvites.createdAt,
              })
              .from(pendingInvites),
            tx
              .select({
                id: apiKeys.id,
                memberId: apiKeys.memberId,
                name: apiKeys.name,
                keyPrefix: apiKeys.keyPrefix,
                createdAt: apiKeys.createdAt,
                expiresAt: apiKeys.expiresAt,
                lastUsedAt: apiKeys.lastUsedAt,
                revokedAt: apiKeys.revokedAt,
              })
              .from(apiKeys),
          ])
        return { orgId: org.id, profiles, roleAssignments, roleList, invites, keys }
      })
    )
  )

  const profileByMember = new Map<
    string,
    { roleId: string | null; tierLevel: number; status: string }
  >()
  const roleNamesByMember = new Map<string, string[]>()
  const memberById = new Map(memberRows.map((m) => [m.id, m]))
  const pendingInvitesList: PlatformPendingInviteRow[] = []
  const apiKeysList: PlatformApiKeyRow[] = []

  for (const data of tenantData) {
    const orgName = orgNameMap.get(data.orgId) ?? data.orgId
    const roleMap = new Map(data.roleList.map((r) => [r.id, r.name]))
    for (const p of data.profiles) {
      profileByMember.set(p.memberId, {
        roleId: p.roleId,
        tierLevel: p.tierLevel,
        status: p.status,
      })
    }
    for (const assignment of data.roleAssignments) {
      const existing = roleNamesByMember.get(assignment.memberId) ?? []
      existing.push(assignment.roleName)
      roleNamesByMember.set(assignment.memberId, existing)
    }
    for (const invite of data.invites) {
      pendingInvitesList.push({
        id: invite.id,
        tenantId: data.orgId,
        tenantName: orgName,
        email: invite.email,
        roleName: invite.roleId ? (roleMap.get(invite.roleId) ?? null) : null,
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt,
      })
    }
    for (const key of data.keys) {
      const m = memberById.get(key.memberId)
      const u = m ? userById.get(m.userId) : undefined
      apiKeysList.push({
        id: key.id,
        tenantId: data.orgId,
        tenantName: orgName,
        memberId: key.memberId,
        userName: u?.name ?? "Unknown",
        userEmail: u?.email ?? "—",
        name: key.name,
        keyPrefix: key.keyPrefix,
        createdAt: key.createdAt,
        expiresAt: key.expiresAt,
        lastUsedAt: key.lastUsedAt,
        revokedAt: key.revokedAt,
        expired: key.expiresAt <= now,
      })
    }
  }

  const membershipsByUser = new Map<string, PlatformUserMembership[]>()
  for (const m of memberRows) {
    const profile = profileByMember.get(m.id)
    const assignedRoles = roleNamesByMember.get(m.id) ?? []
    const list = membershipsByUser.get(m.userId) ?? []
    list.push({
      organizationId: m.organizationId,
      organizationName: orgNameMap.get(m.organizationId) ?? m.organizationId,
      memberId: m.id,
      roleNames: assignedRoles,
      status: profile?.status ?? "active",
      tierLevel: profile?.tierLevel ?? 0,
    })
    membershipsByUser.set(m.userId, list)
  }

  const users: PlatformUserRow[] = userRows.map((u) => {
    const memberships = membershipsByUser.get(u.id) ?? []
    const hasActiveMembership = memberships.some((m) => m.status === "active")
    return {
      ...u,
      twoFactorEnabled: u.twoFactorEnabled || verifiedTwoFactorUsers.has(u.id),
      activeSessions: sessionCounts.get(u.id) ?? 0,
      seatConsuming: !u.isSuperadmin && !u.isVendorSupport && hasActiveMembership,
      memberships,
    }
  })

  pendingInvitesList.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  apiKeysList.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

  return { users, pendingInvites: pendingInvitesList, apiKeys: apiKeysList }
}

async function loadEmailOutboxSummary(
  organizations: OrgRow[]
): Promise<{ outboxCounts: PlatformOutboxCounts; outboxItems: PlatformOutboxItem[] }> {
  const counts: PlatformOutboxCounts = {
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  }
  const items: PlatformOutboxItem[] = []

  await Promise.all(
    organizations.map((org) =>
      runInTenant(org.id, async (tx) => {
        const grouped = (await tx
          .select({
            status: emailOutbox.status,
            count: sql<number>`count(*)::int`,
          })
          .from(emailOutbox)
          .groupBy(emailOutbox.status)) as Array<{ status: string; count: number }>

        for (const row of grouped) {
          if (row.status in counts) {
            counts[row.status as keyof PlatformOutboxCounts] += Number(row.count)
          }
        }

        const recent = await tx
          .select({
            id: emailOutbox.id,
            recipientEmail: emailOutbox.recipientEmail,
            subject: emailOutbox.subject,
            status: emailOutbox.status,
            attempts: emailOutbox.attempts,
            maxAttempts: emailOutbox.maxAttempts,
            lastError: emailOutbox.lastError,
            createdAt: emailOutbox.createdAt,
            nextAttemptAt: emailOutbox.nextAttemptAt,
          })
          .from(emailOutbox)
          .where(inArray(emailOutbox.status, ["failed", "pending", "sending"]))
          .orderBy(desc(emailOutbox.createdAt))
          .limit(15)

        for (const row of recent) {
          items.push({
            ...row,
            tenantId: org.id,
            tenantName: org.name,
          })
        }
      })
    )
  )

  items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  return { outboxCounts: counts, outboxItems: items.slice(0, 25) }
}

async function loadSystemDiagnostics(
  actorUserId: string,
  allowUnreleasedModules: boolean,
  demoTenantId: string
): Promise<PlatformSystemDiagnostics> {
  let dbHealthy = false
  let dbLatencyMs: number | null = null
  const startedAt = Date.now()
  try {
    await db.execute(sql`select 1`)
    dbHealthy = true
    dbLatencyMs = Date.now() - startedAt
  } catch {
    dbHealthy = false
  }

  type MetadataRow = {
    migration_version: string | null
    migration_published_at: Date | string | null
    configured_owner_email: string | null
  }
  const metaRows = (await db
    .execute(sql`select * from read_platform_system_metadata(${actorUserId})`)
    .catch(() => [])) as unknown as MetadataRow[]
  const meta = metaRows[0]

  type LocationRow = {
    source: string
    imported_at: Date | string
  }
  const locationRows = (await db
    .execute(
      sql`select source, imported_at from location_catalogue_imports order by imported_at desc limit 1`
    )
    .catch(() => [])) as unknown as LocationRow[]
  const location = locationRows[0]

  const allowedDomains = (process.env.MICROSOFT_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean)

  return {
    deploymentEnv: env.DEPLOYMENT_ENV,
    nodeEnv: env.NODE_ENV,
    allowUnreleasedModules,
    releaseTag: env.RELEASE_TAG || null,
    sourceCommitSha: env.SOURCE_COMMIT_SHA || null,
    migrationVersion: meta?.migration_version ?? null,
    migrationPublishedAt: meta?.migration_published_at
      ? new Date(meta.migration_published_at)
      : null,
    configuredOwnerEmail: meta?.configured_owner_email ?? null,
    dbHealthy,
    dbLatencyMs,
    locationCatalogueSource: location?.source ?? null,
    locationCatalogueImportedAt: location?.imported_at
      ? new Date(location.imported_at)
      : null,
    microsoftConfigured: Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
    microsoftAllowedDomains: allowedDomains,
    storageDriver: env.STORAGE_DRIVER,
    demoMode: process.env.DEMO_MODE === "true",
    demoTenantId,
  }
}

export async function flushNonAdminSessions(
  actorUserId: string
): Promise<{ deletedCount: number }> {
  const nonAdmins = await db
    .select({ id: user.id })
    .from(user)
    .where(and(ne(user.id, actorUserId), eq(user.isSuperadmin, false)))
  const nonAdminIds = nonAdmins.map((row) => row.id)
  if (nonAdminIds.length === 0) return { deletedCount: 0 }

  const deleted = await db
    .delete(session)
    .where(inArray(session.userId, nonAdminIds))
    .returning({ id: session.id })
  return { deletedCount: deleted.length }
}

export async function revokeSingleUserSessions(
  actorUserId: string,
  targetUserId: string
): Promise<{ deletedCount: number }> {
  if (targetUserId === actorUserId) {
    throw new Error("You cannot revoke your own active Platform Master session.")
  }
  const deleted = await db
    .delete(session)
    .where(eq(session.userId, targetUserId))
    .returning({ id: session.id })
  return { deletedCount: deleted.length }
}

export async function revokePlatformInvite(
  actorUserId: string,
  tenantId: string,
  invitationId: string
): Promise<void> {
  await db.execute(sql`
    select * from revoke_platform_invitation(
      ${actorUserId},
      ${tenantId},
      ${invitationId}::uuid
    )
  `)
}

export async function revokePlatformApiKey(
  tenantId: string,
  keyId: string
): Promise<void> {
  await runInTenant(tenantId, async (tx) => {
    const updated = await tx
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(apiKeys.id, keyId),
          eq(apiKeys.organizationId, tenantId),
          isNull(apiKeys.revokedAt)
        )
      )
      .returning({ id: apiKeys.id })
    if (updated.length === 0) {
      throw new Error("API key was not found or is already revoked.")
    }
  })
}

export async function retryPlatformEmailOutbox(
  tenantId: string,
  outboxId?: string
): Promise<{ retriedCount: number; sent: number; failed: number }> {
  const retriedIds = await runInTenant(tenantId, async (tx) => {
    const condition = outboxId
      ? and(
          eq(emailOutbox.tenantId, tenantId),
          eq(emailOutbox.id, outboxId),
          eq(emailOutbox.status, "failed")
        )
      : and(
          eq(emailOutbox.tenantId, tenantId),
          eq(emailOutbox.status, "failed")
        )
    const rows = await tx
      .update(emailOutbox)
      .set({
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(condition)
      .returning({ id: emailOutbox.id })
    return rows.map((r) => r.id)
  })
  if (retriedIds.length === 0) {
    return { retriedCount: 0, sent: 0, failed: 0 }
  }
  const drain = await drainEmailOutbox(tenantId, { outboxIds: retriedIds })
  return {
    retriedCount: retriedIds.length,
    sent: drain.sent,
    failed: drain.failed,
  }
}

export async function toggleDemoWorkspaceStatus(active: boolean): Promise<void> {
  const demoTenantId = process.env.DEMO_TENANT_ID?.trim() || "demo-entity"
  const [org] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, demoTenantId))
    .limit(1)
  if (!org) throw new Error(`Demo organization "${demoTenantId}" does not exist.`)

  await runInTenant(demoTenantId, async (tx) => {
    await tx
      .update(tenantSettings)
      .set({ status: active ? "active" : "suspended" })
      .where(eq(tenantSettings.organizationId, demoTenantId))
  })
}
