"use server"

import { z } from "zod"

import { getServerContext } from "@/lib/server-context"
import {
  listOperatorAlerts as listAlerts,
  purgeResolvedOperatorAlerts as purgeAlerts,
  queryOperatorAlerts as queryAlerts,
  reopenOperatorAlerts as reopenAlerts,
  resolveMatchingOperatorAlerts as resolveMatchingAlerts,
  resolveOperatorAlerts as resolveAlerts,
  writeOperatorAlert,
} from "@/server/services/operator-alerts"
import type {
  AlertSeverity,
  OperatorAlertRow,
} from "@/server/services/operator-alerts-types"
import type { OperatorAlertQueryResult } from "@/server/services/platform-admin-types"

// ─── reportIncident ───────────────────────────────────────────────────────────

type IncidentInput = {
  severity?: AlertSeverity
  summary: string
  detail?: string
  source?: string
  errorMessage?: string
  errorDigest?: string
}

/**
 * Server action that reports an incident to the operator alert log.
 * Designed to be called from the React error boundary — it NEVER throws so
 * the boundary's render is never itself broken by a reporting failure.
 */
export async function reportIncident(input: IncidentInput): Promise<void> {
  const ctx = await getServerContext()
  if (!ctx) throw new Error("Authentication required")
  const summary = input.summary.trim().slice(0, 200)
  if (!summary) throw new Error("Incident summary is required")

  try {
    const error =
      input.errorMessage != null
        ? Object.assign(new Error(input.errorMessage), {
            digest: input.errorDigest,
          })
        : undefined
    await writeOperatorAlert({
      severity: input.severity,
      summary,
      detail: input.detail?.slice(0, 8_000),
      source: (input.source ?? "app_error_boundary").slice(0, 100),
      ctx,
      error,
    })
  } catch {
    console.error("incident_persistence_failed")
  }
}

// ─── Operator alerts read/list/bulk actions ──────────────────────────────────

const SeveritySchema = z.enum(["info", "warning", "error", "critical"])

const QueryAlertsSchema = z
  .object({
    severity: SeveritySchema.nullable().optional(),
    unresolvedOnly: z.boolean().optional(),
    source: z.string().max(120).nullable().optional(),
    tenantId: z.string().max(120).nullable().optional(),
    search: z.string().max(200).nullable().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).max(50_000).optional(),
  })
  .optional()

export async function queryOperatorAlertsAction(
  options?: z.infer<typeof QueryAlertsSchema>
): Promise<OperatorAlertQueryResult> {
  const parsed = QueryAlertsSchema.parse(options)
  return queryAlerts(parsed)
}

export async function listOperatorAlerts(options?: {
  severity?: AlertSeverity | null
  unresolvedOnly?: boolean
  limit?: number
}): Promise<OperatorAlertRow[]> {
  return listAlerts(options)
}

const UuidListSchema = z.array(z.string().uuid()).min(1).max(500)

export async function resolveOperatorAlerts(
  ids: string[]
): Promise<{ resolvedCount: number }> {
  const parsed = UuidListSchema.parse(ids)
  return resolveAlerts(parsed)
}

const ResolveMatchingSchema = z.object({
  severity: SeveritySchema.nullable().optional(),
  source: z.string().max(120).nullable().optional(),
  tenantId: z.string().max(120).nullable().optional(),
  search: z.string().max(200).nullable().optional(),
})

export async function resolveMatchingOperatorAlertsAction(
  filter: z.infer<typeof ResolveMatchingSchema>
): Promise<{ resolvedCount: number }> {
  const parsed = ResolveMatchingSchema.parse(filter)
  return resolveMatchingAlerts(parsed)
}

export async function reopenOperatorAlertsAction(
  ids: string[]
): Promise<{ reopenedCount: number }> {
  const parsed = UuidListSchema.parse(ids)
  return reopenAlerts(parsed)
}

export async function purgeResolvedOperatorAlertsAction(
  olderThanDays: number
): Promise<{ deletedCount: number }> {
  const days = z.number().int().min(0).max(3650).parse(olderThanDays)
  return purgeAlerts(days)
}
