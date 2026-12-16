import "server-only"

import {
  and,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm"

import { db } from "@/db"
import { operatorAlerts, organization, user } from "@/db/schema"
import { pushServerLog } from "@/lib/server-log-buffer"
import type { ServerContext } from "@/lib/server-context"
import { getServerContext } from "@/lib/server-context"
import { writePlatformAudit } from "./platform-admin-db"
import type { AlertSeverity, OperatorAlertRow } from "./operator-alerts-types"
import type {
  OperatorAlertFilterInput,
  OperatorAlertQueryResult,
} from "./platform-admin-types"

export type { AlertSeverity, OperatorAlertRow } from "./operator-alerts-types"

async function requireSuperadminContext(): Promise<ServerContext> {
  const ctx = await getServerContext()
  if (!ctx) throw new Error("UNAUTHENTICATED")
  if (!ctx.isSuperadmin) {
    throw new Error("Only the platform master can access operator alerts.")
  }
  return ctx
}

/**
 * Write a platform-level operator alert. Safe to call from any server context —
 * even when no tenant/user context exists (e.g. an unhandled exception before auth).
 */
export async function writeOperatorAlert(input: {
  severity?: AlertSeverity
  summary: string
  detail?: string
  source?: string
  ctx?: ServerContext | null
  error?: unknown
}): Promise<void> {
  const severity = input.severity ?? "error"
  const source = input.source ?? "server"

  let stackSummary: string | null = null
  if (input.error instanceof Error) {
    stackSummary = input.error.stack?.split("\n")[0] ?? input.error.message
  }

  const errorDigest =
    input.error && typeof input.error === "object" && "digest" in input.error
      ? String((input.error as { digest?: unknown }).digest ?? null)
      : null

  let tenantId: string | null = null
  let tenantName: string | null = null
  let userId: string | null = null
  let userEmail: string | null = null

  if (input.ctx?.tenantId) {
    tenantId = input.ctx.tenantId
    try {
      const [row] = await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, tenantId))
        .limit(1)
      tenantName = row?.name ?? null
    } catch {
      // ignore — non-fatal
    }
    userId = input.ctx.userId
    userEmail = input.ctx.userEmail
  }

  const detail =
    input.detail ??
    (input.error instanceof Error
      ? (input.error.stack ?? input.error.message)
      : input.error != null
        ? String(input.error)
        : "")

  await db.insert(operatorAlerts).values({
    severity,
    summary: input.summary,
    detail,
    source,
    tenantId,
    tenantName,
    userId,
    userEmail,
    stackSummary,
    errorDigest,
  })

  try {
    pushServerLog({
      level:
        severity === "info" ? "info" : severity === "warning" ? "warn" : "error",
      source: "alert",
      message: `[alert:${source}] ${input.summary}`,
      meta: {
        severity,
        tenantName,
        userEmail,
        errorDigest,
      },
    })
  } catch {
    // Non-fatal
  }

  console.error(
    JSON.stringify({
      ALERT: true,
      severity,
      source,
      summary: input.summary,
      tenantId,
      userEmail,
      errorDigest,
      stackSummary,
      detail: detail.slice(0, 500),
    })
  )
}

export function buildOperatorAlertConditions(
  options?: OperatorAlertFilterInput & { unresolvedOnly?: boolean }
): SQL<unknown>[] {
  const conditions: SQL<unknown>[] = []
  if (options?.unresolvedOnly) {
    conditions.push(isNull(operatorAlerts.resolvedAt))
  }
  if (options?.severity) {
    conditions.push(eq(operatorAlerts.severity, options.severity))
  }
  if (options?.source?.trim()) {
    conditions.push(eq(operatorAlerts.source, options.source.trim()))
  }
  if (options?.tenantId?.trim()) {
    conditions.push(eq(operatorAlerts.tenantId, options.tenantId.trim()))
  }
  const search = options?.search?.trim()
  if (search) {
    const pattern = `%${search}%`
    const searchPredicate = or(
      ilike(operatorAlerts.summary, pattern),
      ilike(operatorAlerts.detail, pattern),
      ilike(operatorAlerts.source, pattern),
      ilike(operatorAlerts.tenantName, pattern),
      ilike(operatorAlerts.userEmail, pattern),
      ilike(operatorAlerts.errorDigest, pattern)
    )
    if (searchPredicate) conditions.push(searchPredicate)
  }
  return conditions
}

async function hydrateResolvedByEmails(
  rows: OperatorAlertRow[]
): Promise<OperatorAlertRow[]> {
  const unresolvedUserIds = Array.from(
    new Set(
      rows
        .map((r) => r.resolvedBy)
        .filter((val): val is string => Boolean(val) && !val!.includes("@"))
    )
  )
  if (unresolvedUserIds.length === 0) return rows

  const users = await db
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(inArray(user.id, unresolvedUserIds))
  if (users.length === 0) return rows

  const emailMap = new Map(users.map((u) => [u.id, u.email]))
  return rows.map((row) =>
    row.resolvedBy && emailMap.has(row.resolvedBy)
      ? { ...row, resolvedBy: emailMap.get(row.resolvedBy) ?? row.resolvedBy }
      : row
  )
}

/** Query operator alerts with search, source, severity, status filters & pagination. */
export async function queryOperatorAlerts(
  options?: OperatorAlertFilterInput & {
    unresolvedOnly?: boolean
    limit?: number
    offset?: number
  }
): Promise<OperatorAlertQueryResult> {
  await requireSuperadminContext()

  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 100)))
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0))
  const conditions = buildOperatorAlertConditions(options)
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined

  const [rows, countRows, unresolvedRows, sourceRows] = await Promise.all([
    db
      .select()
      .from(operatorAlerts)
      .where(whereClause)
      .orderBy(desc(operatorAlerts.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(operatorAlerts)
      .where(whereClause),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(operatorAlerts)
      .where(isNull(operatorAlerts.resolvedAt)),
    db
      .selectDistinct({ source: operatorAlerts.source })
      .from(operatorAlerts)
      .orderBy(operatorAlerts.source),
  ])

  const hydrated = await hydrateResolvedByEmails(rows as OperatorAlertRow[])
  return {
    rows: hydrated,
    totalCount: Number(countRows[0]?.count ?? 0),
    unresolvedCount: Number(unresolvedRows[0]?.count ?? 0),
    sources: sourceRows.map((s) => s.source).filter(Boolean),
  }
}

/** List operator alerts for the superadmin view. */
export async function listOperatorAlerts(options?: {
  severity?: AlertSeverity | null
  unresolvedOnly?: boolean
  limit?: number
}): Promise<OperatorAlertRow[]> {
  const result = await queryOperatorAlerts(options)
  return result.rows
}

/** Mark one or more alerts as resolved (stores readable operator email). */
export async function resolveOperatorAlerts(
  ids: string[]
): Promise<{ resolvedCount: number }> {
  const ctx = await requireSuperadminContext()
  if (ids.length === 0) return { resolvedCount: 0 }

  const resolvedBy = ctx.userEmail || ctx.userId
  const updated = await db
    .update(operatorAlerts)
    .set({ resolvedAt: new Date(), resolvedBy })
    .where(and(inArray(operatorAlerts.id, ids), isNull(operatorAlerts.resolvedAt)))
    .returning({ id: operatorAlerts.id })

  await writePlatformAudit({
    actorUserId: ctx.userId,
    action: "platform_admin.alerts_resolve",
    entityType: "operator_alert",
    entityId: updated.length === 1 ? updated[0]!.id : "bulk",
    metadata: { requestedCount: ids.length, resolvedCount: updated.length },
  })

  return { resolvedCount: updated.length }
}

/** Resolve all unresolved alerts matching the supplied filters. */
export async function resolveMatchingOperatorAlerts(
  filter: OperatorAlertFilterInput
): Promise<{ resolvedCount: number }> {
  const ctx = await requireSuperadminContext()
  const conditions = buildOperatorAlertConditions({
    ...filter,
    unresolvedOnly: true,
  })
  const resolvedBy = ctx.userEmail || ctx.userId

  const updated = await db
    .update(operatorAlerts)
    .set({ resolvedAt: new Date(), resolvedBy })
    .where(and(...conditions))
    .returning({ id: operatorAlerts.id })

  await writePlatformAudit({
    actorUserId: ctx.userId,
    action: "platform_admin.alerts_resolve_matching",
    entityType: "operator_alert",
    entityId: "bulk_matching",
    metadata: { filter, resolvedCount: updated.length },
  })

  return { resolvedCount: updated.length }
}

/** Reopen resolved alerts so they return to the active unresolved queue. */
export async function reopenOperatorAlerts(
  ids: string[]
): Promise<{ reopenedCount: number }> {
  const ctx = await requireSuperadminContext()
  if (ids.length === 0) return { reopenedCount: 0 }

  const updated = await db
    .update(operatorAlerts)
    .set({ resolvedAt: null, resolvedBy: null })
    .where(and(inArray(operatorAlerts.id, ids), isNotNull(operatorAlerts.resolvedAt)))
    .returning({ id: operatorAlerts.id })

  await writePlatformAudit({
    actorUserId: ctx.userId,
    action: "platform_admin.alerts_reopen",
    entityType: "operator_alert",
    entityId: updated.length === 1 ? updated[0]!.id : "bulk",
    metadata: { requestedCount: ids.length, reopenedCount: updated.length },
  })

  return { reopenedCount: updated.length }
}

/** Delete resolved alerts older than `olderThanDays` (0 deletes all resolved). */
export async function purgeResolvedOperatorAlerts(
  olderThanDays: number
): Promise<{ deletedCount: number }> {
  const ctx = await requireSuperadminContext()
  const days = Math.max(0, Math.min(3650, Math.trunc(olderThanDays)))

  const conditions: SQL<unknown>[] = [isNotNull(operatorAlerts.resolvedAt)]
  if (days > 0) {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    conditions.push(lt(operatorAlerts.resolvedAt, cutoff))
  }

  const deleted = await db
    .delete(operatorAlerts)
    .where(and(...conditions))
    .returning({ id: operatorAlerts.id })

  await writePlatformAudit({
    actorUserId: ctx.userId,
    action: "platform_admin.alerts_purge",
    entityType: "operator_alert",
    entityId: "purge",
    metadata: { olderThanDays: days, deletedCount: deleted.length },
  })

  return { deletedCount: deleted.length }
}
