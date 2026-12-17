import "server-only"

import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm"

import { db, runInTenant, type Tx } from "@/db"
import {
  account,
  apiKeys,
  emailOutbox,
  member,
  memberRoles,
  membershipProfiles,
  organization,
  pendingInvites,
  rateLimit,
  roles,
  session,
  tenantSettings,
  twoFactor,
  user,
} from "@/db/schema"
import { listAllOrganizations, type OrgRow } from "@/app/(app)/_shared/entity-actions"
import { auth } from "@/lib/auth"
import {
  canAllowUnreleasedModules,
  getDeploymentSettings,
  type DeploymentSettings,
} from "@/lib/deployment-control"
import {
  activateMembership,
  disableOrRemoveMembership,
  getDeploymentSeatUsage,
  normalizeSeatEmail,
  reserveInvitation,
  type DeploymentSeatResult,
} from "@/lib/deployment-seats"
import { env } from "@/lib/env"
import {
  drainDueEmailOutboxes,
  drainEmailOutbox,
  getEmailStatusSummary,
  type EmailStatusSummary,
  type OutboxSweepResult,
} from "@/server/services/mailer"
import { queryOperatorAlerts } from "@/server/services/operator-alerts"
import type { OperatorAlertRow } from "@/server/services/operator-alerts-types"
import { writePlatformAudit } from "@/server/services/platform-admin-db"
import { getBackupStatusSnapshot } from "@/server/services/platform-backups"
import type {
  BackupStatusSnapshot,
  PlatformOrgRoleOption,
  PlatformRateLimitRow,
  PlatformUserSessionRow,
} from "@/server/services/platform-admin-types"

export type PlatformUserMembership = {
  organizationId: string
  organizationName: string
  memberId: string
  roleIds: string[]
  roleNames: string[]
  status: string
  tierLevel: number
}

export type PlatformUserRow = {
  id: string
  name: string
  email: string
  emailVerified: boolean
  hasPasswordAccount: boolean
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
  uptimeSeconds: number
  nodeVersion: string
  memoryRssBytes: number
  memoryHeapUsedBytes: number
  memoryHeapTotalBytes: number
  loadAvg1m: number
  gotenbergHealthy: boolean | null
  gotenbergLatencyMs: number | null
  uploadsBytes: number | null
  uploadsFileCount: number | null
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  rateLimitCount: number
}

export type PlatformAdminSnapshot = {
  settings: DeploymentSettings
  seatUsage: DeploymentSeatResult
  allowUnreleasedModules: boolean
  deploymentEnv: string
  activeNonAdminSessionCount: number
  organizations: OrgRow[]
  orgRoles: Record<string, PlatformOrgRoleOption[]>
  demoTenantId: string
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
  emailStatus: EmailStatusSummary
  outboxCounts: PlatformOutboxCounts
  outboxItems: PlatformOutboxItem[]
  system: PlatformSystemDiagnostics
  backups: BackupStatusSnapshot
  alerts: OperatorAlertRow[]
  alertSources: string[]
  totalAlertCount: number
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
    alertResult,
    system,
    backups,
  ] = await Promise.all([
    getDeploymentSettings(),
    getDeploymentSeatUsage(),
    listAllOrganizations(),
    queryOperatorAlerts({ limit: 100 }),
    loadSystemDiagnostics(actorUserId, allowUnreleasedModules, demoTenantId),
    getBackupStatusSnapshot(),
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
    orgRoles: usersData.orgRoles,
    demoTenantId,
    users: usersData.users,
    pendingInvites: usersData.pendingInvites,
    apiKeys: usersData.apiKeys,
    emailStatus: getEmailStatusSummary(),
    outboxCounts,
    outboxItems,
    system,
    backups,
    alerts: alertResult.rows,
    alertSources: alertResult.sources,
    totalAlertCount: alertResult.totalCount,
    unresolvedAlertCount: alertResult.unresolvedCount,
  }
}

async function loadUsersAndAccessData(
  orgRows: Array<{ id: string; name: string }>
): Promise<{
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
  orgRoles: Record<string, PlatformOrgRoleOption[]>
}> {
  const now = new Date()
  const [userRows, sessionRows, twoFactorRows, credentialRows, memberRows] =
    await Promise.all([
      db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerified,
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
        .select({ userId: account.userId })
        .from(account)
        .where(eq(account.providerId, "credential")),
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
  const passwordUserIds = new Set(credentialRows.map((row) => row.userId))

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
                roleId: memberRoles.roleId,
                roleName: roles.name,
              })
              .from(memberRoles)
              .innerJoin(roles, eq(roles.id, memberRoles.roleId)),
            tx
              .select({
                id: roles.id,
                name: roles.name,
                isSystem: roles.isSystem,
                tierLevel: roles.defaultTierLevel,
              })
              .from(roles)
              .orderBy(desc(roles.defaultTierLevel), asc(roles.name)),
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
  const roleAssignmentsByMember = new Map<
    string,
    Array<{ roleId: string; roleName: string }>
  >()
  const orgRoles: Record<string, PlatformOrgRoleOption[]> = {}
  const memberById = new Map(memberRows.map((m) => [m.id, m]))
  const pendingInvitesList: PlatformPendingInviteRow[] = []
  const apiKeysList: PlatformApiKeyRow[] = []

  for (const data of tenantData) {
    const orgName = orgNameMap.get(data.orgId) ?? data.orgId
    orgRoles[data.orgId] = data.roleList
    const roleMap = new Map(data.roleList.map((r) => [r.id, r.name]))
    for (const p of data.profiles) {
      profileByMember.set(p.memberId, {
        roleId: p.roleId,
        tierLevel: p.tierLevel,
        status: p.status,
      })
    }
    for (const assignment of data.roleAssignments) {
      const existing = roleAssignmentsByMember.get(assignment.memberId) ?? []
      existing.push({ roleId: assignment.roleId, roleName: assignment.roleName })
      roleAssignmentsByMember.set(assignment.memberId, existing)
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
    const assigned = roleAssignmentsByMember.get(m.id) ?? []
    const fallbackRole =
      assigned.length === 0 && profile?.roleId
        ? orgRoles[m.organizationId]?.find((r) => r.id === profile.roleId)
        : undefined
    const effective =
      assigned.length > 0
        ? [...assigned].sort((a, b) => a.roleName.localeCompare(b.roleName))
        : fallbackRole
          ? [{ roleId: fallbackRole.id, roleName: fallbackRole.name }]
          : []
    const list = membershipsByUser.get(m.userId) ?? []
    list.push({
      organizationId: m.organizationId,
      organizationName: orgNameMap.get(m.organizationId) ?? m.organizationId,
      memberId: m.id,
      roleIds: effective.map((r) => r.roleId),
      roleNames: effective.map((r) => r.roleName),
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
      hasPasswordAccount: passwordUserIds.has(u.id),
      twoFactorEnabled: u.twoFactorEnabled || verifiedTwoFactorUsers.has(u.id),
      activeSessions: sessionCounts.get(u.id) ?? 0,
      seatConsuming: !u.isSuperadmin && !u.isVendorSupport && hasActiveMembership,
      memberships,
    }
  })

  pendingInvitesList.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  apiKeysList.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

  return { users, pendingInvites: pendingInvitesList, apiKeys: apiKeysList, orgRoles }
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

async function probeGotenbergHealth(): Promise<{
  gotenbergHealthy: boolean | null
  gotenbergLatencyMs: number | null
}> {
  const baseUrl = env.GOTENBERG_URL.trim().replace(/\/+$/, "")
  if (!baseUrl) return { gotenbergHealthy: null, gotenbergLatencyMs: null }
  const startedAt = Date.now()
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(2000),
      cache: "no-store",
    })
    return {
      gotenbergHealthy: res.ok,
      gotenbergLatencyMs: Date.now() - startedAt,
    }
  } catch {
    return { gotenbergHealthy: false, gotenbergLatencyMs: null }
  }
}

async function measureUploadsStorage(): Promise<{
  uploadsBytes: number | null
  uploadsFileCount: number | null
  diskFreeBytes: number | null
  diskTotalBytes: number | null
}> {
  const uploadsRoot = path.resolve(env.STORAGE_LOCAL_DIR || "./var/uploads")
  try {
    const rootStat = await fs.stat(uploadsRoot)
    if (!rootStat.isDirectory()) {
      return {
        uploadsBytes: null,
        uploadsFileCount: null,
        diskFreeBytes: null,
        diskTotalBytes: null,
      }
    }
  } catch {
    return {
      uploadsBytes: 0,
      uploadsFileCount: 0,
      diskFreeBytes: null,
      diskTotalBytes: null,
    }
  }

  let uploadsBytes = 0
  let uploadsFileCount = 0
  const maxEntries = 5000
  const stack = [uploadsRoot]

  while (stack.length > 0 && uploadsFileCount < maxEntries) {
    const current = stack.pop()!
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (uploadsFileCount >= maxEntries) break
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        const s = await fs.stat(fullPath).catch(() => null)
        if (s) {
          uploadsBytes += s.size
          uploadsFileCount += 1
        }
      }
    }
  }

  const statfs = await fs.statfs(uploadsRoot).catch(() => null)
  return {
    uploadsBytes,
    uploadsFileCount,
    diskFreeBytes: statfs ? Number(statfs.bavail) * Number(statfs.bsize) : null,
    diskTotalBytes: statfs ? Number(statfs.blocks) * Number(statfs.bsize) : null,
  }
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
  const [metaRows, locationRows, rateLimitRows, gotenberg, storage] =
    await Promise.all([
      db
        .execute(sql`select * from read_platform_system_metadata(${actorUserId})`)
        .catch(() => []) as Promise<unknown[]>,
      db
        .execute(
          sql`select source, imported_at from location_catalogue_imports order by imported_at desc limit 1`
        )
        .catch(() => []) as Promise<unknown[]>,
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(rateLimit)
        .catch(() => [{ count: 0 }]),
      probeGotenbergHealth(),
      measureUploadsStorage(),
    ])

  const meta = (metaRows as MetadataRow[])[0]
  type LocationRow = { source: string; imported_at: Date | string }
  const location = (locationRows as LocationRow[])[0]

  const allowedDomains = (process.env.MICROSOFT_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean)

  const mem = process.memoryUsage()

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
    uptimeSeconds: Math.floor(process.uptime()),
    nodeVersion: process.version,
    memoryRssBytes: mem.rss,
    memoryHeapUsedBytes: mem.heapUsed,
    memoryHeapTotalBytes: mem.heapTotal,
    loadAvg1m: os.loadavg()[0] ?? 0,
    gotenbergHealthy: gotenberg.gotenbergHealthy,
    gotenbergLatencyMs: gotenberg.gotenbergLatencyMs,
    uploadsBytes: storage.uploadsBytes,
    uploadsFileCount: storage.uploadsFileCount,
    diskFreeBytes: storage.diskFreeBytes,
    diskTotalBytes: storage.diskTotalBytes,
    rateLimitCount: Number(rateLimitRows[0]?.count ?? 0),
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

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.flush_sessions",
    entityType: "session",
    entityId: "bulk_non_admin",
    metadata: { deletedCount: deleted.length },
  })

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

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.revoke_user_sessions",
    entityType: "user",
    entityId: targetUserId,
    metadata: { deletedCount: deleted.length },
  })

  return { deletedCount: deleted.length }
}

export async function listUserSessions(
  targetUserId: string
): Promise<PlatformUserSessionRow[]> {
  const now = new Date()
  const [rows, orgs] = await Promise.all([
    db
      .select({
        id: session.id,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
        activeOrganizationId: session.activeOrganizationId,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
      })
      .from(session)
      .where(and(eq(session.userId, targetUserId), gt(session.expiresAt, now)))
      .orderBy(desc(session.createdAt)),
    db.select({ id: organization.id, name: organization.name }).from(organization),
  ])

  const orgMap = new Map(orgs.map((o) => [o.id, o.name]))
  return rows.map((row) => ({
    id: row.id,
    ipAddress: row.ipAddress ?? null,
    userAgent: row.userAgent ?? null,
    activeOrganizationId: row.activeOrganizationId ?? null,
    activeOrganizationName: row.activeOrganizationId
      ? (orgMap.get(row.activeOrganizationId) ?? row.activeOrganizationId)
      : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }))
}

export async function revokeSingleSession(
  actorUserId: string,
  currentSessionId: string | null,
  sessionId: string
): Promise<{ deletedCount: number }> {
  if (currentSessionId && sessionId === currentSessionId) {
    throw new Error("You cannot revoke your own active Platform Master session.")
  }
  const deleted = await db
    .delete(session)
    .where(eq(session.id, sessionId))
    .returning({ id: session.id, userId: session.userId })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.revoke_session",
    entityType: "session",
    entityId: sessionId,
    metadata: { targetUserId: deleted[0]?.userId ?? null },
  })

  return { deletedCount: deleted.length }
}

export async function resetUserTwoFactor(
  actorUserId: string,
  targetUserId: string
): Promise<{ clearedSessions: number }> {
  if (targetUserId === actorUserId) {
    throw new Error("You cannot reset two-factor authentication on your own Platform Master account.")
  }

  const [target] = await db
    .select({ id: user.id, email: user.email, isSuperadmin: user.isSuperadmin })
    .from(user)
    .where(eq(user.id, targetUserId))
    .limit(1)
  if (!target) {
    throw new Error("User not found.")
  }
  if (target.isSuperadmin) {
    throw new Error("Cannot reset 2FA on another Platform Master account from UI.")
  }

  const clearedSessions = await db.transaction(async (tx) => {
    await tx.delete(twoFactor).where(eq(twoFactor.userId, targetUserId))
    await tx
      .update(user)
      .set({ twoFactorEnabled: false, updatedAt: new Date() })
      .where(eq(user.id, targetUserId))
    const deleted = await tx
      .delete(session)
      .where(eq(session.userId, targetUserId))
      .returning({ id: session.id })
    return deleted.length
  })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.reset_2fa",
    entityType: "user",
    entityId: targetUserId,
    metadata: { targetEmail: target.email, clearedSessions },
  })

  return { clearedSessions }
}

export async function listRateLimitEntries(): Promise<PlatformRateLimitRow[]> {
  const rows = await db
    .select()
    .from(rateLimit)
    .orderBy(desc(rateLimit.lastRequest))
    .limit(100)
  return rows.map((row) => ({
    id: row.id,
    key: row.key,
    count: row.count,
    lastRequestAt: new Date(row.lastRequest).toISOString(),
  }))
}

export async function clearRateLimitEntries(
  actorUserId: string,
  id?: string
): Promise<{ deletedCount: number }> {
  const deleted = id
    ? await db
        .delete(rateLimit)
        .where(eq(rateLimit.id, id))
        .returning({ id: rateLimit.id })
    : await db.delete(rateLimit).returning({ id: rateLimit.id })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.clear_rate_limit",
    entityType: "rate_limit",
    entityId: id ?? "all",
    metadata: { deletedCount: deleted.length },
  })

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

export async function drainEmailOutboxNow(
  actorUserId: string
): Promise<OutboxSweepResult> {
  const result = await drainDueEmailOutboxes()
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.drain_email_outbox",
    entityType: "email_outbox",
    entityId: "all",
    metadata: result,
  })
  return result
}

export async function retryAllFailedEmailOutboxes(
  actorUserId: string
): Promise<{ retriedCount: number; sent: number; failed: number }> {
  const orgs = await db.select({ id: organization.id }).from(organization)
  let retriedCount = 0
  let sent = 0
  let failed = 0

  for (const org of orgs) {
    const res = await retryPlatformEmailOutbox(org.id)
    retriedCount += res.retriedCount
    sent += res.sent
    failed += res.failed
  }

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.retry_failed_emails",
    entityType: "email_outbox",
    entityId: "all_failed",
    metadata: { retriedCount, sent, failed },
  })

  return { retriedCount, sent, failed }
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

async function requireActiveTargetOrganization(organizationId: string): Promise<{
  id: string
  name: string
}> {
  const [org] = await db
    .select({
      id: organization.id,
      name: organization.name,
      status: organization.status,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!org) {
    throw new Error("Organization not found.")
  }
  if (org.status === "archived") {
    throw new Error(`Organization "${org.name}" is archived. Restore it before modifying members.`)
  }
  return { id: org.id, name: org.name }
}

async function isLastActiveTenantOwner(tx: Tx, memberId: string): Promise<boolean> {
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

async function validateOrgRoles(
  tx: Tx,
  organizationId: string,
  roleIds: string[]
): Promise<{ uniqueRoleIds: string[]; maxTier: number; ownerRoleId: string | null }> {
  const uniqueRoleIds = [...new Set(roleIds.filter(Boolean))]
  if (uniqueRoleIds.length === 0) {
    throw new Error("Select at least one role.")
  }
  const allRoles = await tx
    .select({
      id: roles.id,
      name: roles.name,
      isSystem: roles.isSystem,
      tierLevel: roles.defaultTierLevel,
    })
    .from(roles)
    .where(eq(roles.tenantId, organizationId))

  const byId = new Map(allRoles.map((r) => [r.id, r]))
  let maxTier = 0
  for (const rid of uniqueRoleIds) {
    const found = byId.get(rid)
    if (!found) throw new Error("One or more selected roles do not belong to this organization.")
    if (found.tierLevel > maxTier) maxTier = found.tierLevel
  }
  const ownerRole = allRoles.find((r) => r.isSystem && r.name === "Owner")
  return { uniqueRoleIds, maxTier, ownerRoleId: ownerRole?.id ?? null }
}

export async function addPlatformUserToOrg(
  actorUserId: string,
  input: { userId: string; organizationId: string; roleIds: string[] }
): Promise<{ memberId: string }> {
  const org = await requireActiveTargetOrganization(input.organizationId)
  const [target] = await db
    .select({
      id: user.id,
      email: user.email,
      isSuperadmin: user.isSuperadmin,
      isVendorSupport: user.isVendorSupport,
    })
    .from(user)
    .where(eq(user.id, input.userId))
    .limit(1)
  if (!target) throw new Error("User not found.")
  if (target.isSuperadmin || target.isVendorSupport) {
    throw new Error(
      "Platform Master and Vendor Support accounts cannot be added as organization members."
    )
  }

  const [existing] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, target.id), eq(member.organizationId, org.id)))
    .limit(1)
  if (existing) {
    throw new Error(`User is already a member of "${org.name}". Edit their roles instead.`)
  }

  const { uniqueRoleIds, maxTier } = await runInTenant(org.id, (tx) =>
    validateOrgRoles(tx, org.id, input.roleIds)
  )

  const activated = await activateMembership({
    tenantId: org.id,
    userId: target.id,
    roleId: uniqueRoleIds[0],
    tierLevel: maxTier,
    actor: { userId: actorUserId, memberId: null },
  })

  await runInTenant(org.id, async (tx) => {
    await tx.delete(memberRoles).where(eq(memberRoles.memberId, activated.memberId))
    await tx.insert(memberRoles).values(
      uniqueRoleIds.map((roleId) => ({
        tenantId: org.id,
        memberId: activated.memberId,
        roleId,
      }))
    )
    await tx
      .update(membershipProfiles)
      .set({
        roleId: uniqueRoleIds[0],
        tierLevel: maxTier,
        updatedAt: new Date(),
      })
      .where(eq(membershipProfiles.memberId, activated.memberId))
  })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_add_membership",
    entityType: "member",
    entityId: activated.memberId,
    metadata: {
      targetUserId: target.id,
      targetEmail: target.email,
      organizationId: org.id,
      organizationName: org.name,
      roleIds: uniqueRoleIds,
    },
  })

  return { memberId: activated.memberId }
}

export async function invitePlatformUserToOrg(
  actorUserId: string,
  input: { email: string; organizationId: string; roleId: string }
): Promise<{ invited: boolean; memberId?: string; invitationId?: string }> {
  const org = await requireActiveTargetOrganization(input.organizationId)
  const normalizedEmail = normalizeSeatEmail(input.email)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.")
  }

  const { uniqueRoleIds, maxTier } = await runInTenant(org.id, (tx) =>
    validateOrgRoles(tx, org.id, [input.roleId])
  )

  const [existingUser] = await db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = lower(${normalizedEmail})`)
    .limit(1)

  if (existingUser) {
    const added = await addPlatformUserToOrg(actorUserId, {
      userId: existingUser.id,
      organizationId: org.id,
      roleIds: uniqueRoleIds,
    })
    return { invited: false, memberId: added.memberId }
  }

  const reserved = await reserveInvitation({
    tenantId: org.id,
    email: normalizedEmail,
    roleId: uniqueRoleIds[0],
    tierLevel: maxTier,
    invitedByMemberId: null,
    actor: { userId: actorUserId, memberId: null },
  })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_invite",
    entityType: "pending_invite",
    entityId: reserved.invitationId,
    metadata: {
      email: normalizedEmail,
      organizationId: org.id,
      organizationName: org.name,
      roleId: uniqueRoleIds[0],
    },
  })

  return { invited: true, invitationId: reserved.invitationId }
}

export async function updatePlatformUserMembershipRoles(
  actorUserId: string,
  input: { organizationId: string; memberId: string; roleIds: string[] }
): Promise<void> {
  const org = await requireActiveTargetOrganization(input.organizationId)
  const [m] = await db
    .select({ id: member.id, userId: member.userId })
    .from(member)
    .where(and(eq(member.id, input.memberId), eq(member.organizationId, org.id)))
    .limit(1)
  if (!m) throw new Error("Member does not belong to this organization.")

  const { uniqueRoleIds, maxTier } = await runInTenant(org.id, async (tx) => {
    const validated = await validateOrgRoles(tx, org.id, input.roleIds)
    if (
      validated.ownerRoleId &&
      !validated.uniqueRoleIds.includes(validated.ownerRoleId) &&
      (await isLastActiveTenantOwner(tx, input.memberId))
    ) {
      throw new Error(
        "Cannot remove the Owner role from the last active Owner of this organization."
      )
    }

    await tx.delete(memberRoles).where(eq(memberRoles.memberId, input.memberId))
    await tx.insert(memberRoles).values(
      validated.uniqueRoleIds.map((roleId) => ({
        tenantId: org.id,
        memberId: input.memberId,
        roleId,
      }))
    )
    await tx
      .update(membershipProfiles)
      .set({
        roleId: validated.uniqueRoleIds[0],
        tierLevel: validated.maxTier,
        updatedAt: new Date(),
      })
      .where(eq(membershipProfiles.memberId, input.memberId))

    return validated
  })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_update_roles",
    entityType: "member",
    entityId: input.memberId,
    metadata: {
      targetUserId: m.userId,
      organizationId: org.id,
      organizationName: org.name,
      roleIds: uniqueRoleIds,
      tierLevel: maxTier,
    },
  })
}

export async function setPlatformUserMembershipStatus(
  actorUserId: string,
  input: { organizationId: string; memberId: string; status: "active" | "disabled" }
): Promise<void> {
  const org = await requireActiveTargetOrganization(input.organizationId)
  const [m] = await db
    .select({ id: member.id, userId: member.userId })
    .from(member)
    .where(and(eq(member.id, input.memberId), eq(member.organizationId, org.id)))
    .limit(1)
  if (!m) throw new Error("Member does not belong to this organization.")

  const [targetUser] = await db
    .select({ isSuperadmin: user.isSuperadmin })
    .from(user)
    .where(eq(user.id, m.userId))
    .limit(1)
  if (targetUser?.isSuperadmin) {
    throw new Error("Cannot modify membership status on a Platform Master user.")
  }

  const profile = await runInTenant(org.id, async (tx) => {
    const [row] = await tx
      .select({
        status: membershipProfiles.status,
        roleId: membershipProfiles.roleId,
        tierLevel: membershipProfiles.tierLevel,
      })
      .from(membershipProfiles)
      .where(eq(membershipProfiles.memberId, input.memberId))
      .limit(1)
    if (!row) throw new Error("Member profile not found.")
    if (
      input.status === "disabled" &&
      row.status === "active" &&
      (await isLastActiveTenantOwner(tx, input.memberId))
    ) {
      throw new Error("Cannot disable the last active Owner of this organization.")
    }
    return row
  })

  if (input.status === "active" && profile.status !== "active") {
    await activateMembership({
      tenantId: org.id,
      memberId: input.memberId,
      userId: m.userId,
      roleId: profile.roleId,
      tierLevel: profile.tierLevel,
      actor: { userId: actorUserId, memberId: null },
    })
  } else if (input.status === "disabled" && profile.status !== "disabled") {
    await disableOrRemoveMembership({
      tenantId: org.id,
      memberId: input.memberId,
      remove: false,
      actor: { userId: actorUserId, memberId: null },
    })
    await db
      .delete(session)
      .where(
        and(
          eq(session.userId, m.userId),
          eq(session.activeOrganizationId, org.id)
        )
      )
  }

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_membership_status",
    entityType: "member",
    entityId: input.memberId,
    metadata: {
      targetUserId: m.userId,
      organizationId: org.id,
      organizationName: org.name,
      status: input.status,
    },
  })
}

export async function removePlatformUserFromOrg(
  actorUserId: string,
  input: { organizationId: string; memberId: string }
): Promise<void> {
  const org = await requireActiveTargetOrganization(input.organizationId)
  const [m] = await db
    .select({ id: member.id, userId: member.userId })
    .from(member)
    .where(and(eq(member.id, input.memberId), eq(member.organizationId, org.id)))
    .limit(1)
  if (!m) throw new Error("Member does not belong to this organization.")

  await runInTenant(org.id, async (tx) => {
    if (await isLastActiveTenantOwner(tx, input.memberId)) {
      throw new Error("Cannot remove the last active Owner of this organization.")
    }
    const owned = await tx.execute<{ kind: string; n: number }>(sql`
      SELECT 'account' AS kind, count(*)::int AS n FROM accounts WHERE tenant_id = ${org.id} AND owner_member_id = ${input.memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'lead', count(*)::int FROM leads WHERE tenant_id = ${org.id} AND owner_member_id = ${input.memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'opportunity', count(*)::int FROM opportunities WHERE tenant_id = ${org.id} AND owner_member_id = ${input.memberId} AND deleted_at IS NULL
      UNION ALL SELECT 'funnel', count(*)::int FROM funnels WHERE tenant_id = ${org.id} AND owner_member_id = ${input.memberId} AND deleted_at IS NULL
    `)
    const holding = owned.filter((r) => Number(r.n) > 0)
    if (holding.length > 0) {
      const summary = holding
        .map((r) => `${r.n} ${r.kind}${Number(r.n) === 1 ? "" : "s"}`)
        .join(", ")
      throw new Error(
        `This member still owns active CRM records (${summary}). Reassign those records or disable the membership instead.`
      )
    }
  })

  try {
    await disableOrRemoveMembership({
      tenantId: org.id,
      memberId: input.memberId,
      remove: true,
      actor: { userId: actorUserId, memberId: null },
    })
  } catch (error) {
    const err = error as { code?: string; cause?: { code?: string } }
    if (err?.code === "23503" || err?.cause?.code === "23503") {
      throw new Error(
        "This member is still referenced by existing records or approvals. Disable their membership instead."
      )
    }
    throw error
  }

  await db
    .delete(session)
    .where(
      and(
        eq(session.userId, m.userId),
        eq(session.activeOrganizationId, org.id)
      )
    )

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_remove_membership",
    entityType: "member",
    entityId: input.memberId,
    metadata: {
      targetUserId: m.userId,
      organizationId: org.id,
      organizationName: org.name,
    },
  })
}

export async function updatePlatformUserProfile(
  actorUserId: string,
  input: { targetUserId: string; name: string; isBreakGlass?: boolean }
): Promise<void> {
  const displayName = input.name.trim().replace(/\s+/g, " ")
  if (!displayName || displayName.length > 100) {
    throw new Error("Name must be between 1 and 100 characters.")
  }

  const [target] = await db
    .select({
      id: user.id,
      email: user.email,
      isSuperadmin: user.isSuperadmin,
      isVendorSupport: user.isVendorSupport,
      isBreakGlass: user.isBreakGlass,
    })
    .from(user)
    .where(eq(user.id, input.targetUserId))
    .limit(1)
  if (!target) throw new Error("User not found.")

  if (
    input.isBreakGlass !== undefined &&
    input.isBreakGlass !== target.isBreakGlass &&
    (target.isSuperadmin || target.isVendorSupport)
  ) {
    throw new Error(
      "Cannot modify Break Glass status on Platform Master or Vendor Support accounts."
    )
  }

  const nextBreakGlass =
    input.isBreakGlass !== undefined ? input.isBreakGlass : target.isBreakGlass

  await db
    .update(user)
    .set({
      name: displayName,
      isBreakGlass: nextBreakGlass,
      updatedAt: new Date(),
    })
    .where(eq(user.id, target.id))

  if (target.isBreakGlass && !nextBreakGlass) {
    await db.delete(session).where(eq(session.userId, target.id))
  }

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_update_profile",
    entityType: "user",
    entityId: target.id,
    metadata: {
      targetEmail: target.email,
      name: displayName,
      isBreakGlass: nextBreakGlass,
    },
  })
}

export async function setPlatformUserPassword(
  actorUserId: string,
  input: { targetUserId: string; newPassword: string }
): Promise<{ clearedSessions: number }> {
  if (input.targetUserId === actorUserId) {
    throw new Error("Use your account recovery flow instead of resetting your own password here.")
  }
  if (input.newPassword.length < 12 || input.newPassword.length > 128) {
    throw new Error("Password must be between 12 and 128 characters.")
  }

  const [target] = await db
    .select({
      id: user.id,
      email: user.email,
      isSuperadmin: user.isSuperadmin,
    })
    .from(user)
    .where(eq(user.id, input.targetUserId))
    .limit(1)
  if (!target) throw new Error("User not found.")
  if (target.isSuperadmin) {
    throw new Error("Cannot reset the password of another Platform Master account from UI.")
  }

  const authCtx = await auth.$context
  const hashedPassword = await authCtx.password.hash(input.newPassword)

  const clearedSessions = await db.transaction(async (tx) => {
    const [credential] = await tx
      .select({ id: account.id })
      .from(account)
      .where(
        and(
          eq(account.userId, target.id),
          eq(account.providerId, "credential")
        )
      )
      .limit(1)
    if (credential) {
      await tx
        .update(account)
        .set({ password: hashedPassword, updatedAt: new Date() })
        .where(eq(account.id, credential.id))
    } else {
      await tx.insert(account).values({
        id: randomUUID(),
        accountId: target.id,
        providerId: "credential",
        userId: target.id,
        password: hashedPassword,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    }
    const deleted = await tx
      .delete(session)
      .where(eq(session.userId, target.id))
      .returning({ id: session.id })
    return deleted.length
  })

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.user_set_password",
    entityType: "user",
    entityId: target.id,
    metadata: {
      targetEmail: target.email,
      clearedSessions,
    },
  })

  return { clearedSessions }
}
