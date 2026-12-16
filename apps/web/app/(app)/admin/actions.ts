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
  clearRateLimitEntries,
  drainEmailOutboxNow,
  flushNonAdminSessions,
  listRateLimitEntries,
  listUserSessions,
  loadPlatformAdminSnapshot,
  resetUserTwoFactor,
  retryAllFailedEmailOutboxes,
  retryPlatformEmailOutbox,
  revokePlatformApiKey,
  revokePlatformInvite,
  revokeSingleSession,
  revokeSingleUserSessions,
  toggleDemoWorkspaceStatus,
  type PlatformAdminSnapshot,
} from "@/server/services/platform-admin"
import {
  cancelDatabaseQuery,
  executeAdminSql,
  getDatabaseOverview,
  inspectDatabaseTable,
  listDatabaseTables,
  listPlatformAuditLog,
  writePlatformAudit,
} from "@/server/services/platform-admin-db"
import {
  BACKUP_FILENAME_RE,
  deleteBackupArchive,
  getBackupStatusSnapshot,
  triggerBackupNow,
  triggerBackupPrune,
  triggerRestoreTest,
  verifyBackupChecksum,
} from "@/server/services/platform-backups"
import type {
  AdminSqlExecutionResult,
  BackupStatusSnapshot,
  BackupVerifyResult,
  DatabaseOverview,
  DatabaseTableInspectResult,
  DatabaseTableSummary,
  PlatformAuditLogResult,
  PlatformRateLimitRow,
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
