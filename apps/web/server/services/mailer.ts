import "server-only"

import { eq, sql } from "drizzle-orm"
import { after } from "next/server"
import nodemailer from "nodemailer"
import { db, type AppDB, type Tx } from "@/db"
import { emailOutbox, organization } from "@/db/schema"
import { getDeploymentAccess } from "@/lib/deployment-control"
import { renderNotificationEmail } from "@/lib/email-templates"

export type EmailProviderSetting = "auto" | "resend" | "smtp"
export type EmailProvider = "resend" | "smtp" | "none"

export type EmailConfig = {
  enabled: boolean
  providerSetting: EmailProviderSetting
  resendApiKey: string
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  smtpUser: string
  smtpPass: string
  from: string
  appUrl: string
}

export type EmailStatusSummary = {
  enabled: boolean
  configured: boolean
  provider: EmailProvider
  providerSetting: EmailProviderSetting
  from: string
  resendConfigured: boolean
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  smtpHasAuth: boolean
}

export type OutboundEmailMessage = {
  from: string
  to: string
  subject: string
  html: string
  text: string
  idempotencyKey?: string
}

export type OutboxDrainResult = {
  claimed: number
  sent: number
  skipped: number
  failed: number
  retried: number
}

export type OutboxSweepResult = OutboxDrainResult & {
  tenantsScanned: number
}

function normalizeProviderSetting(raw: string | undefined): EmailProviderSetting {
  const value = (raw ?? "auto").trim().toLowerCase()
  if (value === "resend" || value === "smtp") return value
  return "auto"
}

export function getEmailConfig(): EmailConfig {
  const parsedPort = Number(process.env.SMTP_PORT || "587")
  return {
    enabled: (process.env.EMAIL_ENABLED ?? "false").trim().toLowerCase() === "true",
    providerSetting: normalizeProviderSetting(process.env.EMAIL_PROVIDER),
    resendApiKey: (process.env.RESEND_API_KEY ?? "").trim(),
    smtpHost: (process.env.SMTP_HOST ?? "").trim(),
    smtpPort: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 587,
    smtpSecure: (process.env.SMTP_SECURE ?? "false").trim().toLowerCase() === "true",
    smtpUser: (process.env.SMTP_USER ?? "").trim(),
    smtpPass: process.env.SMTP_PASS ?? "",
    from: (process.env.EMAIL_FROM ?? "").trim(),
    appUrl: (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000").trim(),
  }
}

export function resolveEmailProvider(cfg: EmailConfig = getEmailConfig()): EmailProvider {
  if (cfg.providerSetting === "resend") return "resend"
  if (cfg.providerSetting === "smtp") return "smtp"
  if (cfg.resendApiKey) return "resend"
  if (cfg.smtpHost) return "smtp"
  return "none"
}

export function isEmailConfigured(cfg: EmailConfig = getEmailConfig()): boolean {
  if (!cfg.enabled || !cfg.from.trim()) return false
  const provider = resolveEmailProvider(cfg)
  if (provider === "resend") return Boolean(cfg.resendApiKey.trim())
  if (provider === "smtp") return Boolean(cfg.smtpHost.trim())
  return false
}

export function getEmailStatusSummary(cfg: EmailConfig = getEmailConfig()): EmailStatusSummary {
  return {
    enabled: cfg.enabled,
    configured: isEmailConfigured(cfg),
    provider: resolveEmailProvider(cfg),
    providerSetting: cfg.providerSetting,
    from: cfg.from,
    resendConfigured: Boolean(cfg.resendApiKey),
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    smtpSecure: cfg.smtpSecure,
    smtpHasAuth: Boolean(cfg.smtpUser),
  }
}

export async function sendViaResend(
  cfg: EmailConfig,
  msg: OutboundEmailMessage,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  if (!cfg.resendApiKey) {
    throw new Error("Resend API key (RESEND_API_KEY) is not configured")
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.resendApiKey}`,
    "Content-Type": "application/json",
  }
  if (msg.idempotencyKey) {
    headers["Idempotency-Key"] = msg.idempotencyKey
  }
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: msg.from,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    let detail = res.statusText || "Request failed"
    try {
      const text = await res.text()
      if (text) {
        try {
          const parsed = JSON.parse(text) as { message?: string; error?: string }
          detail = parsed.message || parsed.error || text
        } catch {
          detail = text
        }
      }
    } catch {
      // ignore body read failures
    }
    throw new Error(`Resend API error (${res.status}): ${detail}`)
  }
}

export async function sendViaSmtp(
  cfg: EmailConfig,
  msg: OutboundEmailMessage
): Promise<void> {
  if (!cfg.smtpHost) {
    throw new Error("SMTP host (SMTP_HOST) is not configured")
  }
  const transport = nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    auth: cfg.smtpUser ? { user: cfg.smtpUser, pass: cfg.smtpPass } : undefined,
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  })
  await transport.sendMail({
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
  })
}

export async function sendEmailMessage(
  cfg: EmailConfig,
  msg: OutboundEmailMessage,
  deps?: { fetchImpl?: typeof fetch }
): Promise<void> {
  const provider = resolveEmailProvider(cfg)
  if (provider === "resend") {
    await sendViaResend(cfg, msg, deps?.fetchImpl)
    return
  }
  if (provider === "smtp") {
    await sendViaSmtp(cfg, msg)
    return
  }
  throw new Error("No email transport is configured (set RESEND_API_KEY or SMTP_HOST)")
}

/**
 * Sets only transaction-local RLS GUC without taking the tenant lifecycle
 * advisory lock (`runInTenant`), so background email draining never contends
 * with commercial mutations.
 */
async function withTenantRls<T>(
  targetDb: AppDB,
  tenantId: string,
  fn: (tx: Tx) => Promise<T>
): Promise<T> {
  return targetDb.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.current_tenant', ${tenantId}, true)`
    )
    return fn(tx)
  })
}

type ClaimedOutboxRow = {
  id: string
  recipientEmail: string
  subject: string
  htmlBody: string
  textBody: string
  attempts: number
  maxAttempts: number
}

export async function drainEmailOutbox(
  tenantId: string,
  options?: {
    outboxIds?: string[]
    limit?: number
    db?: AppDB
    sendMail?: (msg: OutboundEmailMessage) => Promise<void>
    config?: EmailConfig
    fetchImpl?: typeof fetch
  }
): Promise<OutboxDrainResult> {
  const targetDb = options?.db ?? db
  const cfg = options?.config ?? getEmailConfig()
  const limit = Math.max(1, Math.min(100, options?.limit ?? 25))
  const outboxIds = options?.outboxIds?.filter(Boolean)

  if (options?.outboxIds && (!outboxIds || outboxIds.length === 0)) {
    return { claimed: 0, sent: 0, skipped: 0, failed: 0, retried: 0 }
  }

  const claimed = await withTenantRls(targetDb, tenantId, async (tx) => {
    const idFilter =
      outboxIds && outboxIds.length > 0
        ? sql`AND id = ANY(ARRAY[${sql.join(
            outboxIds.map((id) => sql`${id}`),
            sql`, `
          )}]::uuid[])`
        : sql``
    const rows = await tx.execute<ClaimedOutboxRow>(sql`
      WITH next_batch AS (
        SELECT id
        FROM email_outbox
        WHERE tenant_id = ${tenantId}
          AND status = 'pending'
          AND next_attempt_at <= now()
          ${idFilter}
        ORDER BY created_at ASC, id ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE email_outbox o
      SET status = 'sending',
          attempts = o.attempts + 1,
          updated_at = now()
      FROM next_batch
      WHERE o.id = next_batch.id
      RETURNING
        o.id,
        o.recipient_email AS "recipientEmail",
        o.subject,
        o.html_body AS "htmlBody",
        o.text_body AS "textBody",
        o.attempts,
        o.max_attempts AS "maxAttempts"
    `)
    return Array.from(rows)
  })

  if (claimed.length === 0) {
    return { claimed: 0, sent: 0, skipped: 0, failed: 0, retried: 0 }
  }

  const shouldSkip = options?.sendMail
    ? options.config?.enabled === false
    : !isEmailConfigured(cfg)

  let sent = 0
  let skipped = 0
  let failed = 0
  let retried = 0

  for (const row of claimed) {
    if (shouldSkip) {
      await withTenantRls(targetDb, tenantId, async (tx) => {
        await tx
          .update(emailOutbox)
          .set({
            status: "skipped",
            lastError: "Email delivery is disabled or no provider (Resend/SMTP) is configured",
            updatedAt: new Date(),
          })
          .where(eq(emailOutbox.id, row.id))
      })
      skipped += 1
      continue
    }

    const message: OutboundEmailMessage = {
      from: cfg.from || "no-reply@crm.local",
      to: row.recipientEmail,
      subject: row.subject,
      html: row.htmlBody,
      text: row.textBody,
      idempotencyKey: `outbox-${row.id}`,
    }

    try {
      if (options?.sendMail) {
        await options.sendMail(message)
      } else {
        await sendEmailMessage(cfg, message, { fetchImpl: options?.fetchImpl })
      }
      await withTenantRls(targetDb, tenantId, async (tx) => {
        await tx
          .update(emailOutbox)
          .set({
            status: "sent",
            sentAt: new Date(),
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(emailOutbox.id, row.id))
      })
      sent += 1
    } catch (error) {
      const errorMessage = (error instanceof Error ? error.message : String(error)).slice(0, 500)
      const exhausted = row.attempts >= row.maxAttempts
      const backoffSeconds = Math.min(3600, 30 * Math.pow(2, Math.max(0, row.attempts - 1)))
      const nextAttemptAt = new Date(Date.now() + backoffSeconds * 1000)

      await withTenantRls(targetDb, tenantId, async (tx) => {
        await tx
          .update(emailOutbox)
          .set({
            status: exhausted ? "failed" : "pending",
            nextAttemptAt: exhausted ? new Date() : nextAttemptAt,
            lastError: errorMessage,
            updatedAt: new Date(),
          })
          .where(eq(emailOutbox.id, row.id))
      })
      if (exhausted) failed += 1
      else retried += 1
    }
  }

  return { claimed: claimed.length, sent, skipped, failed, retried }
}

/**
 * Schedules background email delivery after a request commits via Next.js `after()`.
 * Safely no-ops outside a Next.js request context (e.g. direct service tests).
 */
export function scheduleOutboxDrain(tenantId: string, outboxIds: string[]): void {
  if (outboxIds.length === 0) return
  try {
    after(() =>
      drainEmailOutbox(tenantId, { outboxIds }).catch((err) => {
        console.error("[mailer] outbox drain failed", err)
      })
    )
  } catch {
    // Expected when invoked outside a Next.js request/action context (such as tests).
  }
}

export async function sendTestEmail(
  toEmail: string,
  recipientName?: string | null
): Promise<void> {
  const cfg = getEmailConfig()
  if (!isEmailConfigured(cfg)) {
    throw new Error(
      "Email delivery is not configured. Enable EMAIL_ENABLED=true, set EMAIL_FROM, and configure RESEND_API_KEY (or SMTP_HOST)."
    )
  }
  const rendered = renderNotificationEmail({
    recipientName,
    subject: "CRM Email Configuration Test",
    heading: "CRM Email Configuration Verified",
    body: "This is a test email from your CRM installation confirming transactional email delivery is working.",
    ctaLabel: "Open Email Settings",
    href: "/settings/email",
    details: [
      { label: "Provider", value: resolveEmailProvider(cfg).toUpperCase() },
      { label: "From", value: cfg.from },
    ],
    appUrl: cfg.appUrl,
  })
  await sendEmailMessage(cfg, {
    from: cfg.from,
    to: toEmail.trim(),
    subject: rendered.subject,
    html: rendered.htmlBody,
    text: rendered.textBody,
  })
}

const globalForOutboxSweeper = globalThis as unknown as {
  __crmEmailOutboxSweeper?: ReturnType<typeof setInterval>
}

function resolveOutboxSweepIntervalMs(override?: number): number {
  if (override !== undefined) {
    return Number.isFinite(override) && override >= 1 ? Math.trunc(override) : 60_000
  }
  const parsed = Number(process.env.EMAIL_OUTBOX_SWEEP_INTERVAL_MS || "60000")
  if (!Number.isFinite(parsed)) return 60_000
  return Math.max(10_000, Math.min(3_600_000, Math.trunc(parsed)))
}

/**
 * Sweeps overdue pending `email_outbox` rows (`next_attempt_at <= now()`)
 * across all organizations so transient transport errors recover cleanly.
 */
export async function drainDueEmailOutboxes(options?: {
  limitPerTenant?: number
  db?: AppDB
  sendMail?: (msg: OutboundEmailMessage) => Promise<void>
  config?: EmailConfig
  fetchImpl?: typeof fetch
  checkAccess?: () => Promise<{ mode: string }>
}): Promise<OutboxSweepResult> {
  const cfg = options?.config ?? getEmailConfig()
  const empty: OutboxSweepResult = {
    tenantsScanned: 0,
    claimed: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    retried: 0,
  }
  if (!options?.sendMail && !isEmailConfigured(cfg)) {
    return empty
  }
  const access = await (options?.checkAccess ?? (() => getDeploymentAccess()))()
  if (access.mode === "service_disabled") {
    return empty
  }

  const targetDb = options?.db ?? db
  const orgs = await targetDb.select({ id: organization.id }).from(organization)
  const limit = options?.limitPerTenant ?? 25

  const totals: OutboxSweepResult = { ...empty }
  for (const org of orgs) {
    totals.tenantsScanned += 1
    try {
      const res = await drainEmailOutbox(org.id, {
        limit,
        db: targetDb,
        sendMail: options?.sendMail,
        config: options?.config,
        fetchImpl: options?.fetchImpl,
      })
      totals.claimed += res.claimed
      totals.sent += res.sent
      totals.skipped += res.skipped
      totals.failed += res.failed
      totals.retried += res.retried
    } catch (err) {
      console.error("[mailer] outbox sweep failed for tenant", org.id, err)
    }
  }
  return totals
}

/**
 * Starts a periodic non-overlapping interval timer that drains due outbox rows.
 */
export function startEmailOutboxSweeper(options?: {
  intervalMs?: number
  sweep?: () => Promise<unknown>
}): { stop: () => void } {
  const useSingleton = !options?.sweep
  if (useSingleton && globalForOutboxSweeper.__crmEmailOutboxSweeper) {
    const existing = globalForOutboxSweeper.__crmEmailOutboxSweeper
    return {
      stop: () => {
        clearInterval(existing)
        if (globalForOutboxSweeper.__crmEmailOutboxSweeper === existing) {
          globalForOutboxSweeper.__crmEmailOutboxSweeper = undefined
        }
      },
    }
  }

  const sweep = options?.sweep ?? (() => drainDueEmailOutboxes())
  const intervalMs = resolveOutboxSweepIntervalMs(options?.intervalMs)
  let running = false

  const timer = setInterval(() => {
    if (running) return
    running = true
    Promise.resolve()
      .then(() => sweep())
      .catch((err) => {
        console.error("[mailer] outbox sweep tick failed", err)
      })
      .finally(() => {
        running = false
      })
  }, intervalMs)
  timer.unref()

  if (useSingleton) {
    globalForOutboxSweeper.__crmEmailOutboxSweeper = timer
  }

  return {
    stop: () => {
      clearInterval(timer)
      if (useSingleton && globalForOutboxSweeper.__crmEmailOutboxSweeper === timer) {
        globalForOutboxSweeper.__crmEmailOutboxSweeper = undefined
      }
    },
  }
}
