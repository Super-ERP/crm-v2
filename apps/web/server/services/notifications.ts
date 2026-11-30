import "server-only"

import { and, eq, isNull, or } from "drizzle-orm"
import type { Tx } from "@/db"
import {
  emailOutbox,
  member,
  membershipProfiles,
  notifications,
  user,
} from "@/db/schema"
import {
  renderNotificationEmail,
  type NotificationEmailDetail,
} from "@/lib/email-templates"

export type EnqueueNotificationInput = {
  tenantId: string
  recipientMemberId: string
  actorMemberId?: string | null
  kind: string
  title: string
  body: string
  href: string
  entityType?: string | null
  entityId?: string | null
  sendEmail?: boolean
  emailSubject?: string
  emailHeading?: string
  emailBody?: string
  emailCtaLabel?: string
  emailDetails?: NotificationEmailDetail[]
}

export async function lookupMemberName(
  tx: Tx,
  tenantId: string,
  memberId: string | null | undefined
): Promise<string> {
  if (!memberId) return "A team member"
  const [row] = await tx
    .select({ name: user.name })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.id, memberId), eq(member.organizationId, tenantId)))
    .limit(1)
  return row?.name?.trim() || "A team member"
}

export async function enqueueNotification(
  tx: Tx,
  input: EnqueueNotificationInput
): Promise<{ notificationId: string | null; outboxId: string | null }> {
  if (input.actorMemberId && input.recipientMemberId === input.actorMemberId) {
    return { notificationId: null, outboxId: null }
  }

  const [recipient] = await tx
    .select({
      memberId: member.id,
      name: user.name,
      email: user.email,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .leftJoin(
      membershipProfiles,
      and(
        eq(membershipProfiles.memberId, member.id),
        eq(membershipProfiles.tenantId, member.organizationId)
      )
    )
    .where(
      and(
        eq(member.id, input.recipientMemberId),
        eq(member.organizationId, input.tenantId),
        or(
          isNull(membershipProfiles.status),
          eq(membershipProfiles.status, "active")
        )
      )
    )
    .limit(1)

  if (!recipient) {
    return { notificationId: null, outboxId: null }
  }

  const [created] = await tx
    .insert(notifications)
    .values({
      tenantId: input.tenantId,
      recipientMemberId: recipient.memberId,
      actorMemberId: input.actorMemberId ?? null,
      kind: input.kind,
      title: input.title,
      body: input.body,
      href: input.href,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
    })
    .returning({ id: notifications.id })

  let outboxId: string | null = null
  const recipientEmail = recipient.email?.trim()
  if (input.sendEmail && recipientEmail) {
    const rendered = renderNotificationEmail({
      recipientName: recipient.name,
      subject: input.emailSubject ?? input.title,
      heading: input.emailHeading ?? input.title,
      body: input.emailBody ?? input.body,
      ctaLabel: input.emailCtaLabel ?? "Review in CRM",
      href: input.href,
      details: input.emailDetails,
    })
    const [outbox] = await tx
      .insert(emailOutbox)
      .values({
        tenantId: input.tenantId,
        notificationId: created.id,
        recipientMemberId: recipient.memberId,
        recipientEmail,
        subject: rendered.subject,
        htmlBody: rendered.htmlBody,
        textBody: rendered.textBody,
      })
      .returning({ id: emailOutbox.id })
    outboxId = outbox.id
  }

  return { notificationId: created.id, outboxId }
}

export async function enqueueNotificationsForMembers(
  tx: Tx,
  recipientMemberIds: string[],
  input: Omit<EnqueueNotificationInput, "recipientMemberId">
): Promise<{ notificationIds: string[]; outboxIds: string[] }> {
  const uniqueIds = [...new Set(recipientMemberIds.filter(Boolean))]
  const notificationIds: string[] = []
  const outboxIds: string[] = []

  for (const recipientMemberId of uniqueIds) {
    const res = await enqueueNotification(tx, {
      ...input,
      recipientMemberId,
    })
    if (res.notificationId) notificationIds.push(res.notificationId)
    if (res.outboxId) outboxIds.push(res.outboxId)
  }

  return { notificationIds, outboxIds }
}
