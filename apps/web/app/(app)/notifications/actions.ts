"use server"

import { and, count, desc, eq, isNull } from "drizzle-orm"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { runInTenant } from "@/db"
import { member, notifications, user } from "@/db/schema"
import { requireContext } from "@/lib/server-context"
import { runAction, type ActionResult } from "@/lib/action-result"

export type NotificationItem = {
  id: string
  kind: string
  title: string
  body: string
  href: string
  entityType: string | null
  entityId: string | null
  actorName: string | null
  readAt: string | null
  createdAt: string
}

export type NotificationFeed = {
  unreadCount: number
  items: NotificationItem[]
}

export async function getNotificationFeed(limit = 20): Promise<NotificationFeed> {
  const ctx = await requireContext()
  if (!ctx.memberId) return { unreadCount: 0, items: [] }
  const memberId = ctx.memberId
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)))

  return runInTenant(ctx.tenantId, async (tx) => {
    const [unread] = await tx
      .select({ value: count() })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, ctx.tenantId),
          eq(notifications.recipientMemberId, memberId),
          isNull(notifications.readAt)
        )
      )

    const rows = await tx
      .select({
        id: notifications.id,
        kind: notifications.kind,
        title: notifications.title,
        body: notifications.body,
        href: notifications.href,
        entityType: notifications.entityType,
        entityId: notifications.entityId,
        actorName: user.name,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(
        member,
        and(
          eq(member.id, notifications.actorMemberId),
          eq(member.organizationId, notifications.tenantId)
        )
      )
      .leftJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(notifications.tenantId, ctx.tenantId),
          eq(notifications.recipientMemberId, memberId)
        )
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(safeLimit)

    return {
      unreadCount: Number(unread?.value ?? 0),
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        body: row.body,
        href: row.href,
        entityType: row.entityType,
        entityId: row.entityId,
        actorName: row.actorName ?? null,
        readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
    }
  })
}

export async function listNotificationsPage(
  filter: "all" | "unread" = "all",
  limit = 50
): Promise<NotificationFeed> {
  const ctx = await requireContext()
  if (!ctx.memberId) return { unreadCount: 0, items: [] }
  const memberId = ctx.memberId
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)))

  return runInTenant(ctx.tenantId, async (tx) => {
    const [unread] = await tx
      .select({ value: count() })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, ctx.tenantId),
          eq(notifications.recipientMemberId, memberId),
          isNull(notifications.readAt)
        )
      )

    const conditions = [
      eq(notifications.tenantId, ctx.tenantId),
      eq(notifications.recipientMemberId, memberId),
      ...(filter === "unread" ? [isNull(notifications.readAt)] : []),
    ]

    const rows = await tx
      .select({
        id: notifications.id,
        kind: notifications.kind,
        title: notifications.title,
        body: notifications.body,
        href: notifications.href,
        entityType: notifications.entityType,
        entityId: notifications.entityId,
        actorName: user.name,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(
        member,
        and(
          eq(member.id, notifications.actorMemberId),
          eq(member.organizationId, notifications.tenantId)
        )
      )
      .leftJoin(user, eq(user.id, member.userId))
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(safeLimit)

    return {
      unreadCount: Number(unread?.value ?? 0),
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        body: row.body,
        href: row.href,
        entityType: row.entityType,
        entityId: row.entityId,
        actorName: row.actorName ?? null,
        readAt: row.readAt ? new Date(row.readAt).toISOString() : null,
        createdAt: new Date(row.createdAt).toISOString(),
      })),
    }
  })
}

export async function markNotificationRead(id: string): Promise<ActionResult<void>> {
  return runAction(async () => {
    const notificationId = z.string().uuid().parse(id)
    const ctx = await requireContext()
    if (!ctx.memberId) return
    const memberId = ctx.memberId
    await runInTenant(ctx.tenantId, async (tx) => {
      await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.tenantId, ctx.tenantId),
            eq(notifications.recipientMemberId, memberId),
            isNull(notifications.readAt)
          )
        )
    })
    revalidatePath("/notifications")
  })
}

export async function markAllNotificationsRead(): Promise<ActionResult<void>> {
  return runAction(async () => {
    const ctx = await requireContext()
    if (!ctx.memberId) return
    const memberId = ctx.memberId
    await runInTenant(ctx.tenantId, async (tx) => {
      await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.tenantId, ctx.tenantId),
            eq(notifications.recipientMemberId, memberId),
            isNull(notifications.readAt)
          )
        )
    })
    revalidatePath("/notifications")
  })
}
