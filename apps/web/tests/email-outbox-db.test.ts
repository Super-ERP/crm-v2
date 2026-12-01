import { randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"

vi.mock("@/db", () => ({
  db: {},
  runInTenant: vi.fn(async () => {
    throw new Error("drainEmailOutbox must not call runInTenant")
  }),
}))

import { enqueueNotification } from "@/server/services/notifications"
import {
  drainDueEmailOutboxes,
  drainEmailOutbox,
  resolveEmailProvider,
  isEmailConfigured,
  type EmailConfig,
  type OutboundEmailMessage,
} from "@/server/services/mailer"

const url = process.env.TEST_DATABASE_ADMIN_URL

const baseDisabledConfig: EmailConfig = {
  enabled: false,
  providerSetting: "auto",
  resendApiKey: "",
  smtpHost: "",
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: "",
  smtpPass: "",
  from: "",
  appUrl: "https://crm.example.com",
}

describe.skipIf(!url)("JIE-20 email outbox, Resend/SMTP routing & RLS in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string

  const tenantA = randomUUID()
  const tenantB = randomUUID()

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_outbox_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), {
      migrationsFolder: resolve(process.cwd(), "db/migrations"),
    })
    await pg.unsafe(
      await readFile(resolve(process.cwd(), "db/sql/rls.sql"), "utf8")
    )

    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenantA}, 'Outbox A', ${tenantA}), (${tenantB}, 'Outbox B', ${tenantB})`
    await pg`INSERT INTO "user"(id, name, email) VALUES
      ('req-u', 'Requester', 'req@outbox.invalid'),
      ('mgr-u', 'Approver', 'approver@outbox.invalid'),
      ('inactive-u', 'Disabled', 'disabled@outbox.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES
      ('req', ${tenantA}, 'req-u'),
      ('mgr', ${tenantA}, 'mgr-u'),
      ('inactive', ${tenantA}, 'inactive-u')`
    await pg`INSERT INTO membership_profiles(tenant_id, member_id, status) VALUES
      (${tenantA}, 'req', 'active'),
      (${tenantA}, 'mgr', 'active'),
      (${tenantA}, 'inactive', 'disabled')`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("enqueues notifications + outbox, delivers via Resend HTTP / mock transport, handles skips & retries, and enforces RLS", async () => {
    const appDb = drizzle(pg)
    const approvalId = randomUUID()

    // 1) Self-notify and inactive recipient are suppressed
    const suppressed = await appDb.transaction(async (tx) => {
      const s1 = await enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "mgr",
        actorMemberId: "mgr",
        kind: "approval.requested",
        title: "Should suppress self",
        body: "Self",
        href: "/approvals",
        sendEmail: true,
      })
      const s2 = await enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "inactive",
        actorMemberId: "req",
        kind: "approval.requested",
        title: "Should suppress inactive",
        body: "Inactive",
        href: "/approvals",
        sendEmail: true,
      })
      return { s1, s2 }
    })
    expect(suppressed.s1).toEqual({ notificationId: null, outboxId: null })
    expect(suppressed.s2).toEqual({ notificationId: null, outboxId: null })

    // 2) Normal enqueue writes notifications + pending outbox atomically
    const created = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "mgr",
        actorMemberId: "req",
        kind: "approval.requested",
        title: "Quotation approval needed",
        body: "Requester submitted Q-2026-001.",
        href: `/approvals?tab=incoming&kind=quotation&id=${approvalId}`,
        entityType: "quotation",
        entityId: approvalId,
        sendEmail: true,
        emailDetails: [{ label: "Quotation", value: "Q-2026-001" }],
      })
    )
    expect(created.notificationId).toBeTruthy()
    expect(created.outboxId).toBeTruthy()

    // 3) Drain via Resend HTTP transport outside runInTenant
    const resendCfg: EmailConfig = {
      ...baseDisabledConfig,
      enabled: true,
      providerSetting: "auto",
      resendApiKey: "re_test_123",
      from: "CRM Alerts <alerts@example.com>",
    }
    expect(resolveEmailProvider(resendCfg)).toBe("resend")
    expect(isEmailConfigured(resendCfg)).toBe(true)

    const fetchCalls: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock: typeof fetch = async (input, init) => {
      fetchCalls.push({ url: String(input), init })
      return new Response(JSON.stringify({ id: "re_email_1" }), { status: 200 })
    }

    const resendResult = await drainEmailOutbox(tenantA, {
      db: appDb as unknown as Parameters<typeof drainEmailOutbox>[1] extends infer O ? O extends { db?: infer D } ? D : never : never,
      outboxIds: [created.outboxId!],
      config: resendCfg,
      fetchImpl: fetchMock,
    })
    expect(resendResult).toEqual({
      claimed: 1,
      sent: 1,
      skipped: 0,
      failed: 0,
      retried: 0,
    })
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0].url).toBe("https://api.resend.com/emails")
    expect(fetchCalls[0].init?.headers).toMatchObject({
      Authorization: "Bearer re_test_123",
      "Idempotency-Key": `outbox-${created.outboxId}`,
    })
    const sentPayload = JSON.parse(String(fetchCalls[0].init?.body)) as {
      from: string
      to: string[]
      subject: string
      html: string
      text: string
    }
    expect(sentPayload.from).toBe("CRM Alerts <alerts@example.com>")
    expect(sentPayload.to).toEqual(["approver@outbox.invalid"])
    expect(sentPayload.html).toContain(`/approvals?tab=incoming&amp;kind=quotation&amp;id=${approvalId}`)

    const [sentRow] = await pg`SELECT status, attempts, sent_at FROM email_outbox WHERE id = ${created.outboxId}`
    expect(sentRow.status).toBe("sent")
    expect(sentRow.attempts).toBe(1)
    expect(sentRow.sent_at).not.toBeNull()

    // 4) Unconfigured drain marks row skipped without throwing
    const unconfigured = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "req",
        actorMemberId: "mgr",
        kind: "approval.decided",
        title: "Approved",
        body: "Done",
        href: "/quotations/1",
        sendEmail: true,
      })
    )
    const skipRes = await drainEmailOutbox(tenantA, {
      db: appDb as unknown as Parameters<typeof drainEmailOutbox>[1] extends infer O ? O extends { db?: infer D } ? D : never : never,
      outboxIds: [unconfigured.outboxId!],
      config: baseDisabledConfig,
    })
    expect(skipRes).toEqual({
      claimed: 1,
      sent: 0,
      skipped: 1,
      failed: 0,
      retried: 0,
    })
    const [skippedRow] = await pg`SELECT status FROM email_outbox WHERE id = ${unconfigured.outboxId}`
    expect(skippedRow.status).toBe("skipped")

    // 5) Retry + permanent failure exhaustion
    const failing = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "req",
        actorMemberId: "mgr",
        kind: "approval.decided",
        title: "Rejected",
        body: "Fix total",
        href: "/quotations/2",
        sendEmail: true,
      })
    )
    const mockFail = async (_msg: OutboundEmailMessage) => {
      throw new Error("Transient transport failure")
    }
    const retryRes = await drainEmailOutbox(tenantA, {
      db: appDb as unknown as Parameters<typeof drainEmailOutbox>[1] extends infer O ? O extends { db?: infer D } ? D : never : never,
      outboxIds: [failing.outboxId!],
      sendMail: mockFail,
    })
    expect(retryRes).toEqual({
      claimed: 1,
      sent: 0,
      skipped: 0,
      failed: 0,
      retried: 1,
    })
    const [retriedRow] = await pg`SELECT status, attempts, last_error, next_attempt_at FROM email_outbox WHERE id = ${failing.outboxId}`
    expect(retriedRow.status).toBe("pending")
    expect(retriedRow.attempts).toBe(1)
    expect(retriedRow.last_error).toContain("Transient transport failure")
    expect(new Date(retriedRow.next_attempt_at).getTime()).toBeGreaterThan(Date.now() - 1000)

    // Simulate final attempt due now -> exhaustion transitions to failed
    await pg`UPDATE email_outbox SET max_attempts = 2, next_attempt_at = now() - interval '1 second' WHERE id = ${failing.outboxId}`
    const finalRes = await drainEmailOutbox(tenantA, {
      db: appDb as unknown as Parameters<typeof drainEmailOutbox>[1] extends infer O ? O extends { db?: infer D } ? D : never : never,
      outboxIds: [failing.outboxId!],
      sendMail: mockFail,
    })
    expect(finalRes).toEqual({
      claimed: 1,
      sent: 0,
      skipped: 0,
      failed: 1,
      retried: 0,
    })
    const [failedRow] = await pg`SELECT status, attempts FROM email_outbox WHERE id = ${failing.outboxId}`
    expect(failedRow.status).toBe("failed")
    expect(failedRow.attempts).toBe(2)

    // 6) Cross-tenant RLS isolation via crm_app
    const tenantBOutbox = await pg.begin(async (sqlTx) => {
      await sqlTx.unsafe("SET LOCAL ROLE crm_app")
      await sqlTx`SELECT set_config('app.current_tenant', ${tenantB}, true)`
      return (await sqlTx`SELECT id FROM email_outbox`).length
    })
    expect(tenantBOutbox).toBe(0)
  })

  it("sweeps overdue pending rows across tenants while skipping future-scheduled and disabled-service runs", async () => {
    const appDb = drizzle(pg)
    await pg`INSERT INTO "user"(id, name, email) VALUES ('b-req-u', 'B Requester', 'b-req@outbox.invalid') ON CONFLICT DO NOTHING`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('b-mgr', ${tenantB}, 'b-req-u') ON CONFLICT DO NOTHING`
    await pg`INSERT INTO membership_profiles(tenant_id, member_id, status) VALUES (${tenantB}, 'b-mgr', 'active') ON CONFLICT DO NOTHING`

    const dueTenantA = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "req",
        actorMemberId: "mgr",
        kind: "approval.requested",
        title: "Overdue A",
        body: "Retry me A",
        href: "/approvals",
        sendEmail: true,
      })
    )
    const futureTenantA = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantA,
        recipientMemberId: "req",
        actorMemberId: "mgr",
        kind: "approval.decided",
        title: "Future A",
        body: "Wait until backoff expires",
        href: "/approvals",
        sendEmail: true,
      })
    )
    const dueTenantB = await appDb.transaction(async (tx) =>
      enqueueNotification(tx as unknown as Tx, {
        tenantId: tenantB,
        recipientMemberId: "b-mgr",
        actorMemberId: "req",
        kind: "approval.requested",
        title: "Overdue B",
        body: "Retry me B",
        href: "/approvals",
        sendEmail: true,
      })
    )

    // Simulate dueTenantA having failed once earlier, now due again
    const typedDb = appDb as unknown as Parameters<typeof drainDueEmailOutboxes>[0] extends infer O
      ? O extends { db?: infer D }
        ? D
        : never
      : never
    const transientFail = await drainEmailOutbox(tenantA, {
      db: typedDb,
      outboxIds: [dueTenantA.outboxId!],
      sendMail: async () => {
        throw new Error("Temporary outage")
      },
    })
    expect(transientFail.retried).toBe(1)

    await pg`UPDATE email_outbox SET next_attempt_at = now() - interval '2 seconds' WHERE id = ${dueTenantA.outboxId}`
    await pg`UPDATE email_outbox SET next_attempt_at = now() + interval '10 minutes' WHERE id = ${futureTenantA.outboxId}`
    await pg`UPDATE email_outbox SET next_attempt_at = now() - interval '2 seconds' WHERE id = ${dueTenantB.outboxId}`

    const delivered: OutboundEmailMessage[] = []
    const disabledResult = await drainDueEmailOutboxes({
      db: typedDb,
      checkAccess: async () => ({ mode: "service_disabled" }),
      sendMail: async (msg) => {
        delivered.push(msg)
      },
    })
    expect(disabledResult).toEqual({
      tenantsScanned: 0,
      claimed: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      retried: 0,
    })
    expect(delivered).toHaveLength(0)

    const sweepResult = await drainDueEmailOutboxes({
      db: typedDb,
      checkAccess: async () => ({ mode: "active" }),
      sendMail: async (msg) => {
        delivered.push(msg)
      },
    })
    expect(sweepResult).toMatchObject({
      tenantsScanned: 2,
      claimed: 2,
      sent: 2,
      skipped: 0,
      failed: 0,
      retried: 0,
    })
    expect(delivered.map((m) => m.to).sort()).toEqual([
      "b-req@outbox.invalid",
      "req@outbox.invalid",
    ])

    const [futureRow] = await pg`SELECT status, attempts FROM email_outbox WHERE id = ${futureTenantA.outboxId}`
    expect(futureRow.status).toBe("pending")
    expect(futureRow.attempts).toBe(0)
  })
})
