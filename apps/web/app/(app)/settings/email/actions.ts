"use server"

import { z } from "zod"
import { assertCan, requireContext } from "@/lib/server-context"
import { runAction, type ActionResult } from "@/lib/action-result"
import { PERMISSIONS } from "@/lib/permissions"
import {
  getEmailStatusSummary,
  sendTestEmail,
  type EmailStatusSummary,
} from "@/server/services/mailer"

export type EmailSettingsData = {
  status: EmailStatusSummary
  defaultTestRecipient: string
}

export async function getEmailSettingsData(): Promise<EmailSettingsData> {
  const ctx = await requireContext()
  assertCan(ctx, PERMISSIONS.TENANT_SETTINGS)
  return {
    status: getEmailStatusSummary(),
    defaultTestRecipient: ctx.userEmail ?? "",
  }
}

export async function sendTestEmailAction(
  toEmail: string
): Promise<ActionResult<{ sentTo: string }>> {
  return runAction(async () => {
    const ctx = await requireContext()
    assertCan(ctx, PERMISSIONS.TENANT_SETTINGS)
    const recipient = z
      .string()
      .trim()
      .email("Enter a valid recipient email address")
      .parse(toEmail)
    await sendTestEmail(recipient, ctx.userName)
    return { sentTo: recipient }
  })
}
