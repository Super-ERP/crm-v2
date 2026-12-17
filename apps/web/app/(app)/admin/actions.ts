"use server"

import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import { z } from "zod"

import type { ActionResult } from "@/lib/action-result"
import { auth } from "@/lib/auth"
import {
  clearDeploymentAccessCache,
  updateDeploymentSettings,
  type DeploymentSettings,
} from "@/lib/deployment-control"
import { reconcileExpiredReservationsAsPlatformAdmin } from "@/lib/deployment-seats"
import { MODULE_IDS } from "@/lib/module-registry"
import { getServerContext, type ServerContext } from "@/lib/server-context"
import { clearServerLogBuffer } from "@/lib/server-log-buffer"
import { assertWriteAllowed } from "@/lib/write-access"
import { sendTestEmail, type OutboxSweepResult } from "@/server/services/mailer"
import {
  addPlatformUserToOrg,
  clearRateLimitEntries,
  drainEmailOutboxNow,
  flushNonAdminSessions,
  invitePlatformUserToOrg,
  listRateLimitEntries,
  listUserSessions,
  loadPlatformAdminSnapshot,
  removePlatformUserFromOrg,
  resetUserTwoFactor,
  retryAllFailedEmailOutboxes,
  retryPlatformEmailOutbox,
  revokePlatformApiKey,
  revokePlatformInvite,
  revokeSingleSession,
  revokeSingleUserSessions,
  setPlatformUserMembershipStatus,
  setPlatformUserPassword,
  toggleDemoWorkspaceStatus,
  updatePlatformUserMembershipRoles,
  updatePlatformUserProfile,
  type PlatformAdminSnapshot,
} from "@/server/services/platform-admin"
import {
  cancelDatabaseQuery,
  executeAdminSql,
  getDatabaseMaintenanceStats,
  getDatabaseOverview,
  inspectDatabaseTable,
  listDatabaseTables,
  listPlatformAuditLog,
  runDatabaseMaintenance,
  writePlatformAudit,
} from "@/server/services/platform-admin-db"
import {
  BACKUP_FILENAME_RE,
  deleteBackupArchive,
  getBackupStatusSnapshot,
  inspectBackupArchive,
  triggerBackupNow,
  triggerBackupPrune,
  triggerLiveBackupRestore,
  triggerRestoreTest,
  verifyBackupChecksum,
} from "@/server/services/platform-backups"
import {
  controlContainer,
  getContainerLogTail,
  getContainersSnapshot,
} from "@/server/services/platform-containers"
import {
  deleteOrphanStorageFiles,
  getStorageSnapshot,
  pruneMissingAttachmentRows,
} from "@/server/services/platform-storage"
import type {
  AdminSqlExecutionResult,
  BackupArchiveInspection,
  BackupStatusSnapshot,
  BackupVerifyResult,
  ContainerLogLine,
  ContainerServiceName,
  ContainersSnapshot,
  DatabaseMaintenanceResult,
  DatabaseMaintenanceSnapshot,
  DatabaseOverview,
  DatabaseTableInspectResult,
  DatabaseTableSummary,
  PlatformAuditLogResult,
  PlatformRateLimitRow,
  PlatformStorageSnapshot,
  PlatformUserSessionRow,
} from "@/server/services/platform-admin-types"

async function requirePlatformMasterAction(): Promise<ServerContext> {
  await assertWriteAllowed({ operation: "platform_admin" })
  const ctx = await getServerContext()
  if (!ctx) throw new Error("UNAUTHENTICATED")
  if (!ctx.isSuperadmin) {
    throw new Error("Only the platform master can access Platform Admin.")
  }
  return ctx
}

async function runAdminAction<T>(
  work: (ctx: ServerContext) => Promise<T>
): Promise<ActionResult<T>> {
  try {
    const ctx = await requirePlatformMasterAction()
    const data = await work(ctx)
    return { ok: true, data }
  } catch (error) {
    console.error("[platform-admin-action]", error)
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Action failed.",
    }
  }
}

function safeRevalidateLayout(): void {
  try {
    revalidatePath("/", "layout")
  } catch {
    // Non-fatal in unit test environments without Next request cache
  }
}

export async function getPlatformAdminData(): Promise<PlatformAdminSnapshot> {
  const ctx = await requirePlatformMasterAction()
  return loadPlatformAdminSnapshot(ctx.userId)
}

const SaveSettingsSchema = z.object({
  serviceMode: z.enum(["active", "read_only", "maintenance"]),
  maintenanceMessage: z.string().max(500).nullable(),
  seatLimit: z.number().int().min(1).max(100_000).nullable(),
  moduleIds: z.array(z.enum(MODULE_IDS)),
  expectedRevision: z.number().int().min(1),
})

export async function savePlatformSettings(
  input: z.infer<typeof SaveSettingsSchema>
): Promise<ActionResult<DeploymentSettings>> {
  return runAdminAction(async (ctx) => {
    const parsed = SaveSettingsSchema.parse(input)
    const updated = await updateDeploymentSettings({
      actorUserId: ctx.userId,
      serviceMode: parsed.serviceMode,
      maintenanceMessage: parsed.maintenanceMessage,
      seatLimit: parsed.seatLimit,
      moduleIds: parsed.moduleIds,
      expectedRevision: parsed.expectedRevision,
    })
    safeRevalidateLayout()
    return updated
  })
}

export async function revalidateAppCacheAction(): Promise<
  ActionResult<{ revalidatedAt: string }>
> {
  return runAdminAction(async (ctx) => {
    clearDeploymentAccessCache()
    safeRevalidateLayout()
    await writePlatformAudit({
      actorUserId: ctx.userId,
      action: "platform_admin.revalidate_cache",
      entityType: "runtime",
      entityId: "app_cache",
    })
    return { revalidatedAt: new Date().toISOString() }
  })
}

export async function reconcilePlatformInvitations(): Promise<
  ActionResult<{
    expiredCount: number
    occupiedUsers: number
    reservedInvitations: number
  }>
> {
  return runAdminAction(async () => {
    const result = await reconcileExpiredReservationsAsPlatformAdmin()
    safeRevalidateLayout()
    return result
  })
}

export async function flushAllNonAdminSessions(): Promise<
  ActionResult<{ deletedCount: number }>
> {
  return runAdminAction(async (ctx) => {
    return flushNonAdminSessions(ctx.userId)
  })
}

export async function revokePlatformUserSessions(
  targetUserId: string
): Promise<ActionResult<{ deletedCount: number }>> {
  return runAdminAction(async (ctx) => {
    const id = z.string().min(1).parse(targetUserId)
    return revokeSingleUserSessions(ctx.userId, id)
  })
}

export async function getUserSessionsAction(
  targetUserId: string
): Promise<ActionResult<PlatformUserSessionRow[]>> {
  return runAdminAction(async () => {
    const id = z.string().min(1).parse(targetUserId)
    return listUserSessions(id)
  })
}

export async function revokeSingleSessionAction(
  sessionId: string
): Promise<ActionResult<{ deletedCount: number }>> {
  return runAdminAction(async (ctx) => {
    const id = z.string().min(1).parse(sessionId)
    const current = await auth.api.getSession({ headers: await headers() })
    const currentSessionId = current?.session?.id ?? null
    return revokeSingleSession(ctx.userId, currentSessionId, id)
  })
}

export async function resetUserTwoFactorAction(
  targetUserId: string
): Promise<ActionResult<{ clearedSessions: number }>> {
  return runAdminAction(async (ctx) => {
    const id = z.string().min(1).parse(targetUserId)
    return resetUserTwoFactor(ctx.userId, id)
  })
}

export async function listRateLimitsAction(): Promise<
  ActionResult<PlatformRateLimitRow[]>
> {
  return runAdminAction(async () => {
    return listRateLimitEntries()
  })
}

export async function clearRateLimitsAction(
  id?: string
): Promise<ActionResult<{ deletedCount: number }>> {
  return runAdminAction(async (ctx) => {
    const parsedId = id ? z.string().min(1).parse(id) : undefined
    return clearRateLimitEntries(ctx.userId, parsedId)
  })
}

export async function revokePlatformInvitationAction(
  tenantId: string,
  invitationId: string
): Promise<ActionResult<undefined>> {
  return runAdminAction(async (ctx) => {
    const parsedTenantId = z.string().min(1).parse(tenantId)
    const parsedInvitationId = z.string().uuid().parse(invitationId)
    await revokePlatformInvite(ctx.userId, parsedTenantId, parsedInvitationId)
    safeRevalidateLayout()
    return undefined
  })
}

export async function revokePlatformApiKeyAction(
  tenantId: string,
  keyId: string
): Promise<ActionResult<undefined>> {
  return runAdminAction(async () => {
    const parsedTenantId = z.string().min(1).parse(tenantId)
    const parsedKeyId = z.string().uuid().parse(keyId)
    await revokePlatformApiKey(parsedTenantId, parsedKeyId)
    return undefined
  })
}

export async function retryFailedEmailsAction(
  tenantId: string,
  outboxId?: string
): Promise<ActionResult<{ retriedCount: number; sent: number; failed: number }>> {
  return runAdminAction(async () => {
    const parsedTenantId = z.string().min(1).parse(tenantId)
    const parsedOutboxId = outboxId ? z.string().uuid().parse(outboxId) : undefined
    return retryPlatformEmailOutbox(parsedTenantId, parsedOutboxId)
  })
}

export async function retryAllFailedEmailsAction(): Promise<
  ActionResult<{ retriedCount: number; sent: number; failed: number }>
> {
  return runAdminAction(async (ctx) => {
    return retryAllFailedEmailOutboxes(ctx.userId)
  })
}

export async function drainEmailOutboxNowAction(): Promise<
  ActionResult<OutboxSweepResult>
> {
  return runAdminAction(async (ctx) => {
    return drainEmailOutboxNow(ctx.userId)
  })
}

export async function sendPlatformTestEmailAction(
  toEmail: string
): Promise<ActionResult<{ sentTo: string }>> {
  return runAdminAction(async (ctx) => {
    const recipient = z
      .string()
      .trim()
      .email("Enter a valid recipient email address")
      .parse(toEmail)
    await sendTestEmail(recipient, ctx.userName)
    return { sentTo: recipient }
  })
}

export async function toggleDemoWorkspaceAction(
  active: boolean
): Promise<ActionResult<undefined>> {
  return runAdminAction(async () => {
    await toggleDemoWorkspaceStatus(z.boolean().parse(active))
    safeRevalidateLayout()
    return undefined
  })
}

// ─── Backup Operations ───────────────────────────────────────────────────────

const BackupFilenameSchema = z
  .string()
  .regex(BACKUP_FILENAME_RE, "Invalid backup archive filename.")

export async function getBackupSnapshotAction(): Promise<
  ActionResult<BackupStatusSnapshot>
> {
  return runAdminAction(async () => {
    return getBackupStatusSnapshot()
  })
}

export async function triggerBackupNowAction(): Promise<
  ActionResult<{ queued: true }>
> {
  return runAdminAction(async (ctx) => {
    return triggerBackupNow(ctx.userId)
  })
}

export async function triggerRestoreTestAction(
  filename?: string | null
): Promise<ActionResult<{ queued: true; target: string | null }>> {
  return runAdminAction(async (ctx) => {
    const target = filename ? BackupFilenameSchema.parse(filename) : null
    return triggerRestoreTest(ctx.userId, target)
  })
}

export async function verifyBackupChecksumAction(
  filename: string
): Promise<ActionResult<BackupVerifyResult>> {
  return runAdminAction(async (ctx) => {
    const parsed = BackupFilenameSchema.parse(filename)
    return verifyBackupChecksum(ctx.userId, parsed)
  })
}

export async function deleteBackupArchiveAction(
  filename: string,
  allowDeleteLast = false
): Promise<ActionResult<{ deleted: string }>> {
  return runAdminAction(async (ctx) => {
    const parsed = BackupFilenameSchema.parse(filename)
    return deleteBackupArchive(ctx.userId, parsed, {
      allowDeleteLast: z.boolean().parse(allowDeleteLast),
    })
  })
}

export async function triggerBackupPruneAction(
  retentionDays: number
): Promise<ActionResult<{ queued: true; retentionDays: number }>> {
  return runAdminAction(async (ctx) => {
    const days = z.number().int().min(1).max(3650).parse(retentionDays)
    return triggerBackupPrune(ctx.userId, days)
  })
}

// ─── Database Explorer, Activity Monitor & Audited SQL Console ───────────────

export async function getDatabaseOverviewAction(): Promise<
  ActionResult<DatabaseOverview>
> {
  return runAdminAction(async () => {
    return getDatabaseOverview()
  })
}

export async function cancelDatabaseQueryAction(
  pid: number
): Promise<ActionResult<{ cancelled: boolean }>> {
  return runAdminAction(async (ctx) => {
    const parsedPid = z.number().int().positive().parse(pid)
    return cancelDatabaseQuery(ctx.userId, parsedPid)
  })
}

export async function listDatabaseTablesAction(): Promise<
  ActionResult<DatabaseTableSummary[]>
> {
  return runAdminAction(async () => {
    return listDatabaseTables()
  })
}

const InspectTableSchema = z.object({
  tableName: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Invalid table name"),
  page: z.number().int().min(1).max(10_000).optional(),
  pageSize: z.number().int().min(10).max(100).optional(),
  search: z.string().max(200).nullable().optional(),
  sortColumn: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .nullable()
    .optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
})

export async function inspectDatabaseTableAction(
  input: z.infer<typeof InspectTableSchema>
): Promise<ActionResult<DatabaseTableInspectResult>> {
  return runAdminAction(async () => {
    const parsed = InspectTableSchema.parse(input)
    return inspectDatabaseTable(parsed.tableName, parsed)
  })
}

const ExecuteSqlSchema = z.object({
  sqlText: z.string().min(1).max(20_000),
  allowWrite: z.boolean().optional(),
  writeConfirmation: z.string().max(64).optional(),
})

export async function executeAdminSqlAction(
  input: z.infer<typeof ExecuteSqlSchema>
): Promise<ActionResult<AdminSqlExecutionResult>> {
  return runAdminAction(async (ctx) => {
    const parsed = ExecuteSqlSchema.parse(input)
    return executeAdminSql(ctx.userId, parsed)
  })
}

// ─── Cross-Org Audit Log & Live Log Buffer ───────────────────────────────────

const AuditLogQuerySchema = z
  .object({
    scope: z.enum(["all", "global", "tenant"]).optional(),
    tenantId: z.string().max(120).nullable().optional(),
    outcome: z.enum(["all", "success", "denied", "error"]).optional(),
    search: z.string().max(200).nullable().optional(),
    limit: z.number().int().min(10).max(100).optional(),
    offset: z.number().int().min(0).max(100_000).optional(),
  })
  .optional()

export async function listPlatformAuditLogAction(
  input?: z.infer<typeof AuditLogQuerySchema>
): Promise<ActionResult<PlatformAuditLogResult>> {
  return runAdminAction(async () => {
    const parsed = AuditLogQuerySchema.parse(input)
    return listPlatformAuditLog(parsed)
  })
}

export async function clearServerLogsAction(): Promise<
  ActionResult<{ clearedCount: number }>
> {
  return runAdminAction(async () => {
    return clearServerLogBuffer()
  })
}

// ─── Cross-Org User & Membership Administration ─────────────────────────────

const InvitePlatformUserSchema = z.object({
  email: z.string().trim().email("Enter a valid email address").max(320),
  organizationId: z.string().min(1),
  roleId: z.string().uuid(),
})

export async function invitePlatformUserAction(
  input: z.infer<typeof InvitePlatformUserSchema>
): Promise<ActionResult<{ invited: boolean; memberId?: string; invitationId?: string }>> {
  return runAdminAction(async (ctx) => {
    const parsed = InvitePlatformUserSchema.parse(input)
    const res = await invitePlatformUserToOrg(ctx.userId, parsed)
    safeRevalidateLayout()
    return res
  })
}

const AddPlatformUserToOrgSchema = z.object({
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  roleIds: z.array(z.string().uuid()).min(1, "Select at least one role"),
})

export async function addPlatformUserToOrgAction(
  input: z.infer<typeof AddPlatformUserToOrgSchema>
): Promise<ActionResult<{ memberId: string }>> {
  return runAdminAction(async (ctx) => {
    const parsed = AddPlatformUserToOrgSchema.parse(input)
    const res = await addPlatformUserToOrg(ctx.userId, parsed)
    safeRevalidateLayout()
    return res
  })
}

const UpdatePlatformUserRolesSchema = z.object({
  organizationId: z.string().min(1),
  memberId: z.string().min(1),
  roleIds: z.array(z.string().uuid()).min(1, "Select at least one role"),
})

export async function updatePlatformUserRolesAction(
  input: z.infer<typeof UpdatePlatformUserRolesSchema>
): Promise<ActionResult<undefined>> {
  return runAdminAction(async (ctx) => {
    const parsed = UpdatePlatformUserRolesSchema.parse(input)
    await updatePlatformUserMembershipRoles(ctx.userId, parsed)
    safeRevalidateLayout()
    return undefined
  })
}

const SetMembershipStatusSchema = z.object({
  organizationId: z.string().min(1),
  memberId: z.string().min(1),
  status: z.enum(["active", "disabled"]),
})

export async function setPlatformUserMembershipStatusAction(
  input: z.infer<typeof SetMembershipStatusSchema>
): Promise<ActionResult<undefined>> {
  return runAdminAction(async (ctx) => {
    const parsed = SetMembershipStatusSchema.parse(input)
    await setPlatformUserMembershipStatus(ctx.userId, parsed)
    safeRevalidateLayout()
    return undefined
  })
}

const RemoveMembershipSchema = z.object({
  organizationId: z.string().min(1),
  memberId: z.string().min(1),
})

export async function removePlatformUserFromOrgAction(
  input: z.infer<typeof RemoveMembershipSchema>
): Promise<ActionResult<undefined>> {
  return runAdminAction(async (ctx) => {
    const parsed = RemoveMembershipSchema.parse(input)
    await removePlatformUserFromOrg(ctx.userId, parsed)
    safeRevalidateLayout()
    return undefined
  })
}

const UpdateUserProfileSchema = z.object({
  targetUserId: z.string().min(1),
  name: z.string().trim().min(1, "Name is required").max(100),
  isBreakGlass: z.boolean().optional(),
})

export async function updatePlatformUserProfileAction(
  input: z.infer<typeof UpdateUserProfileSchema>
): Promise<ActionResult<undefined>> {
  return runAdminAction(async (ctx) => {
    const parsed = UpdateUserProfileSchema.parse(input)
    await updatePlatformUserProfile(ctx.userId, parsed)
    safeRevalidateLayout()
    return undefined
  })
}

const SetUserPasswordSchema = z.object({
  targetUserId: z.string().min(1),
  newPassword: z
    .string()
    .min(12, "Password must be at least 12 characters.")
    .max(128, "Password must be at most 128 characters."),
})

export async function setPlatformUserPasswordAction(
  input: z.infer<typeof SetUserPasswordSchema>
): Promise<ActionResult<{ clearedSessions: number }>> {
  return runAdminAction(async (ctx) => {
    const parsed = SetUserPasswordSchema.parse(input)
    return setPlatformUserPassword(ctx.userId, parsed)
  })
}

// ─── Uploaded Storage Inspector & Orphan Cleanup ─────────────────────────────

const StorageSnapshotQuerySchema = z
  .object({
    search: z.string().max(200).nullable().optional(),
    tenantId: z.string().max(120).nullable().optional(),
  })
  .optional()

export async function getStorageSnapshotAction(
  input?: z.infer<typeof StorageSnapshotQuerySchema>
): Promise<ActionResult<PlatformStorageSnapshot>> {
  return runAdminAction(async () => {
    const parsed = StorageSnapshotQuerySchema.parse(input)
    return getStorageSnapshot(parsed)
  })
}

export async function deleteOrphanStorageFilesAction(
  keys: string[]
): Promise<
  ActionResult<{
    deletedKeys: string[]
    skippedKeys: string[]
    reclaimedBytes: number
  }>
> {
  return runAdminAction(async (ctx) => {
    const parsed = z.array(z.string().min(1).max(512)).min(1).max(500).parse(keys)
    return deleteOrphanStorageFiles(ctx.userId, parsed)
  })
}

export async function pruneMissingAttachmentRowsAction(
  attachmentIds: string[]
): Promise<ActionResult<{ deletedCount: number }>> {
  return runAdminAction(async (ctx) => {
    const parsed = z.array(z.string().uuid()).min(1).max(500).parse(attachmentIds)
    return pruneMissingAttachmentRows(ctx.userId, parsed)
  })
}

// ─── Sibling Containers & Direct Control ─────────────────────────────────────

export async function getContainersSnapshotAction(): Promise<
  ActionResult<ContainersSnapshot>
> {
  return runAdminAction(async () => {
    return getContainersSnapshot()
  })
}

export async function getContainerLogTailAction(
  service: string,
  tail = 200
): Promise<ActionResult<ContainerLogLine[]>> {
  return runAdminAction(async () => {
    const validService = z
      .enum(["web", "db", "gateway", "gotenberg", "backup", "docker-proxy"])
      .parse(service)
    const clampedTail = z.number().int().min(10).max(1000).parse(tail)
    return getContainerLogTail(validService, { tail: clampedTail })
  })
}

const ControlContainerSchema = z.object({
  service: z.enum(["web", "db", "gateway", "gotenberg", "backup", "docker-proxy"]),
  action: z.enum(["restart", "start"]),
  confirmation: z.string().max(64).nullable().optional(),
})

export async function controlContainerAction(
  input: z.infer<typeof ControlContainerSchema>
): Promise<
  ActionResult<{
    service: ContainerServiceName
    action: "restart" | "start"
    containerId: string
    containerName: string
    selfRestartScheduled: boolean
  }>
> {
  return runAdminAction(async (ctx) => {
    const parsed = ControlContainerSchema.parse(input)
    return controlContainer(
      ctx.userId,
      parsed.service,
      parsed.action,
      parsed.confirmation
    )
  })
}

// ─── Database Maintenance & Guided Backup Restore ────────────────────────────

export async function getDatabaseMaintenanceAction(): Promise<
  ActionResult<DatabaseMaintenanceSnapshot>
> {
  return runAdminAction(async () => {
    return getDatabaseMaintenanceStats()
  })
}

const RunDbMaintenanceSchema = z.object({
  action: z.enum(["vacuum_analyze", "analyze", "reindex_table"]),
  tableName: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Invalid table name")
    .nullable()
    .optional(),
})

export async function runDatabaseMaintenanceAction(
  input: z.infer<typeof RunDbMaintenanceSchema>
): Promise<ActionResult<DatabaseMaintenanceResult>> {
  return runAdminAction(async (ctx) => {
    const parsed = RunDbMaintenanceSchema.parse(input)
    return runDatabaseMaintenance(ctx.userId, parsed)
  })
}

export async function inspectBackupArchiveAction(
  filename: string
): Promise<ActionResult<BackupArchiveInspection>> {
  return runAdminAction(async () => {
    const parsed = BackupFilenameSchema.parse(filename)
    return inspectBackupArchive(parsed)
  })
}

const LiveBackupRestoreSchema = z.object({
  filename: BackupFilenameSchema,
  mode: z.enum(["db_only", "db_and_uploads"]),
  takeSafetyBackup: z.boolean(),
  confirmation: z.string().min(1).max(200),
})

export async function triggerLiveBackupRestoreAction(
  input: z.infer<typeof LiveBackupRestoreSchema>
): Promise<
  ActionResult<{
    queued: true
    filename: string
    mode: "db_only" | "db_and_uploads"
    takeSafetyBackup: boolean
  }>
> {
  return runAdminAction(async (ctx) => {
    const parsed = LiveBackupRestoreSchema.parse(input)
    return triggerLiveBackupRestore(ctx.userId, parsed)
  })
}
