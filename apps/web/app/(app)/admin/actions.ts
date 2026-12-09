"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import type { ActionResult } from "@/lib/action-result"
import {
  updateDeploymentSettings,
  type DeploymentSettings,
} from "@/lib/deployment-control"
import { reconcileExpiredReservationsAsPlatformAdmin } from "@/lib/deployment-seats"
import { MODULE_IDS } from "@/lib/module-registry"
import { getServerContext, type ServerContext } from "@/lib/server-context"
import { assertWriteAllowed } from "@/lib/write-access"
import { sendTestEmail } from "@/server/services/mailer"
import {
  flushNonAdminSessions,
  loadPlatformAdminSnapshot,
  retryPlatformEmailOutbox,
  revokePlatformApiKey,
  revokePlatformInvite,
  revokeSingleUserSessions,
  toggleDemoWorkspaceStatus,
  type PlatformAdminSnapshot,
} from "@/server/services/platform-admin"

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
