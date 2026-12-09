import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { getTableConfig } from "drizzle-orm/pg-core"
import { sql as drizzleSql } from "drizzle-orm"
import { describe, expect, it, vi } from "vitest"
import * as schema from "@/db/schema"
import type { ServerContext } from "@/lib/server-context"
const mocks = vi.hoisted(() => ({ runInTenant: vi.fn(), audit: vi.fn() }))
vi.mock("@/db", () => ({ runInTenant: mocks.runInTenant }))
vi.mock("@/lib/modules.server", () => ({ requireEntitledModule: vi.fn() }))
vi.mock("@/server/services/opportunity-container", () => ({}))
vi.mock("@/server/audit", () => ({ writeAudit: mocks.audit }))
vi.mock("@/server/services/notifications", () => ({
  enqueueNotification: vi.fn(async () => ({ notificationId: null, outboxId: null })),
  enqueueNotificationsForMembers: vi.fn(async () => ({ notificationIds: [], outboxIds: [] })),
  lookupMemberName: vi.fn(async () => "Member"),
}))
vi.mock("@/server/services/mailer", () => ({ scheduleOutboxDrain: vi.fn() }))
vi.mock("@/server/services/tenant-currency", () => ({ tenantConfiguredCurrency: async () => "MYR", tenantCurrencyForRecord: async () => "MYR" }))
import { convertLead, decideLeadConversion } from "@/server/services/conversion"
const databaseUrl = process.env.TEST_DATABASE_ADMIN_URL

// Match every selected/returned production column while keeping these fixtures isolated.
function fixtureTable(table: typeof schema.leads | typeof schema.accounts | typeof schema.persons) {
  const config = getTableConfig(table)
  const columns = config.columns.map(c => {
    let type = c.getSQLType()
    if ("enumValues" in c && c.enumValues?.length) type = "text"
    const fallback = c.name === "id" ? " DEFAULT gen_random_uuid() PRIMARY KEY" : ["created_at", "updated_at"].includes(c.name) ? " DEFAULT now()" : ""
    return `"${c.name}" ${type}${fallback}`
  })
  return `CREATE TABLE "${config.name}" (${columns.join(",")})`
}

describe.skipIf(!databaseUrl)("lead conversion PostgreSQL approval boundary", () => {
  it("executes the real migration, preserves snapshots, prevents duplicate requests, and rolls conversion back atomically", async () => {
    const client = postgres(databaseUrl!, { max: 1 })
    const namespace = `lead_approval_${randomUUID().replaceAll("-", "")}`
    const role = `${namespace}_app`
    const leadId = randomUUID()
    try {
      await client.unsafe(`CREATE SCHEMA "${namespace}"; SET search_path TO "${namespace}"; CREATE ROLE "${role}"`)
      await client.unsafe(`
        CREATE TYPE approval_status AS ENUM ('pending','approved','rejected','cancelled');
        CREATE TABLE organization (id text PRIMARY KEY);
        CREATE TABLE member (id text PRIMARY KEY, organization_id text, user_id text);
        CREATE TABLE membership_profiles (tenant_id text, member_id text PRIMARY KEY, manager_member_id text, status text, role_id text);
        CREATE TABLE member_roles (tenant_id text, member_id text, role_id text);
        CREATE TABLE roles (id text PRIMARY KEY, tenant_id text, name text,is_system boolean DEFAULT true);
        CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE, description text);
        CREATE TABLE role_permissions (tenant_id text, role_id text, permission_id uuid, UNIQUE(role_id,permission_id));
        CREATE TABLE pipelines (id uuid, tenant_id text, name text, is_default boolean);
        INSERT INTO organization VALUES ('tenant'), ('other');
        INSERT INTO member VALUES ('boss','tenant','boss-user'), ('rep','tenant','rep-user'), ('manager','tenant','manager-user');
        INSERT INTO membership_profiles VALUES ('tenant','boss',null,'active','boss-role'), ('tenant','rep','boss','active','rep-role'), ('tenant','manager',null,'active','manager-role');
        INSERT INTO roles VALUES ('boss-role','tenant','Manager'), ('rep-role','tenant','Sales Rep'), ('manager-role','tenant','Sales Admin');
        INSERT INTO permissions(key) VALUES ('lead.convert'), ('lead.view'), ('records.view_team');
        INSERT INTO role_permissions SELECT 'tenant','rep-role',id FROM permissions WHERE key IN ('lead.convert','lead.view');
        INSERT INTO role_permissions SELECT 'tenant','manager-role',id FROM permissions;
      `)
      for (const table of [schema.leads, schema.accounts, schema.persons]) await client.unsafe(fixtureTable(table))
      const migration = await readFile(new URL("../db/migrations/0098_lead_conversion_approval.sql", import.meta.url), "utf8")
      for (const statement of migration.split("--> statement-breakpoint")) await client.unsafe(statement)
      const controlsMigration = await readFile(new URL("../db/migrations/0105_account_review_controls.sql", import.meta.url), "utf8")
      for (const statement of controlsMigration.split("--> statement-breakpoint")) await client.unsafe(statement)
      const managerMigration = await readFile(new URL("../db/migrations/0113_lead_conversion_manager_review.sql", import.meta.url), "utf8")
      for (const statement of managerMigration.split("--> statement-breakpoint")) await client.unsafe(statement)
      await client.unsafe(`GRANT USAGE ON SCHEMA "${namespace}" TO "${role}"; GRANT ALL ON ALL TABLES IN SCHEMA "${namespace}" TO "${role}"`)
      await client`INSERT INTO leads (id,tenant_id,name,email,status,owner_member_id) VALUES (${leadId},'tenant','Alice','alice@example.com','qualified','rep')`
      const db = drizzle(client, { schema })
      mocks.runInTenant.mockImplementation(async (tenant, work) => db.transaction(async tx => {
        await tx.execute(drizzleSql.raw(`SET LOCAL ROLE "${role}"`))
        await tx.execute(drizzleSql`SELECT set_config('app.current_tenant', ${tenant}, true)`)
        return work(tx)
      }))
      mocks.audit.mockResolvedValue(undefined)
      const rep = { tenantId: "tenant", memberId: "rep", userId: "rep-user", isSuperadmin: false, can: (p: string) => ["lead.convert", "lead.view"].includes(p) } as ServerContext
      const manager = { ...rep, memberId: "manager", userId: "manager-user", can: () => true } as ServerContext
      const input = { leadId, newAccount: { registrationNumber: "2026-123 (A)" }, createOpportunity: false }
      const review = { accountCode: "ACME", registrationChecked: true, independentAccountConfirmed: true }
      const request = await convertLead(rep, input)
      expect(request.pending).toBe(true)
      if (!request.pending) throw new Error("Expected queued request")
      expect(await client`SELECT id FROM accounts`).toHaveLength(0)
      expect((await client`SELECT status FROM leads WHERE id=${leadId}`)[0].status).toBe("qualified")
      await expect(convertLead(rep, input)).rejects.toThrow("already pending")
      await expect(client`INSERT INTO lead_conversion_approval_requests (tenant_id,lead_id,requester_member_id,input_snapshot,lead_snapshot) VALUES ('tenant',${leadId},'rep','{}','{}')`).rejects.toMatchObject({ code: "23505" })
      // RLS on the newly migrated table fails closed across tenant contexts.
      const hidden = await mocks.runInTenant("other", (tx: { execute: (q: unknown) => unknown }) => tx.execute(drizzleSql`SELECT id FROM lead_conversion_approval_requests`))
      expect(hidden).toHaveLength(0)
      await client`UPDATE leads SET name='Edited' WHERE id=${leadId}`
      await expect(decideLeadConversion(manager, request.requestId, "confirmed", undefined, review)).rejects.toThrow("changed")
      expect(await client`SELECT id FROM accounts`).toHaveLength(0)
      await decideLeadConversion(rep, request.requestId, "cancelled")
      const second = await convertLead(rep, input)
      if (!second.pending) throw new Error("Expected queued request")
      // A company added after submission must be detected again at approval.
      const collisionId = randomUUID()
      await client`INSERT INTO accounts (id,tenant_id,name,code,registration_number,owner_member_id) VALUES (${collisionId},'tenant','Other company','OTHER','2026123a','rep')`
      await expect(decideLeadConversion(manager, second.requestId, "confirmed", undefined, review)).rejects.toThrow("SSM registration number already exists")
      expect((await client`SELECT status FROM lead_conversion_approval_requests WHERE id=${second.requestId}`)[0].status).toBe("pending")
      await client`DELETE FROM accounts WHERE id=${collisionId}`
      // The code must be checked against current accounts at approval, not only the review checkboxes.
      await client`INSERT INTO accounts (id,tenant_id,name,code,registration_number,owner_member_id) VALUES (${collisionId},'tenant','Code already assigned',' acme ','DIFFERENT-SSM','rep')`
      await expect(decideLeadConversion(manager, second.requestId, "confirmed", undefined, review)).rejects.toThrow("Account Code already used by another account")
      expect((await client`SELECT status FROM lead_conversion_approval_requests WHERE id=${second.requestId}`)[0].status).toBe("pending")
      expect((await client`SELECT status FROM leads WHERE id=${leadId}`)[0].status).toBe("qualified")
      expect(await client`SELECT id FROM persons`).toHaveLength(0)
      await client`DELETE FROM accounts WHERE id=${collisionId}`
      await expect(decideLeadConversion(manager, second.requestId, "approved")).rejects.toThrow("confirm the account first")
      await decideLeadConversion(manager, second.requestId, "confirmed", undefined, review)
      expect(await client`SELECT id FROM accounts`).toHaveLength(0)
      await expect(decideLeadConversion(manager, second.requestId, "approved")).rejects.toThrow("reporting Sales Manager")
      const boss = { ...manager, memberId: "boss", userId: "boss-user" }
      // Failure after actual records have been inserted must roll back both records and decision.
      mocks.audit.mockRejectedValueOnce(new Error("audit write failed"))
      await expect(decideLeadConversion(boss, second.requestId, "approved")).rejects.toThrow("audit write failed")
      expect(await client`SELECT id FROM accounts`).toHaveLength(0)
      expect(await client`SELECT id FROM persons`).toHaveLength(0)
      expect((await client`SELECT status FROM lead_conversion_approval_requests WHERE id=${second.requestId}`)[0].status).toBe("pending")
      await decideLeadConversion(boss, second.requestId, "approved")
      expect(await client`SELECT id FROM accounts`).toHaveLength(1)
      await expect(client`INSERT INTO accounts (id,tenant_id,name,code) VALUES (${randomUUID()},'tenant','Code conflict',' acme ')`).rejects.toMatchObject({ code: "23505" })
      expect(await client`SELECT id FROM persons`).toHaveLength(1)
      expect((await client`SELECT status FROM leads WHERE id=${leadId}`)[0].status).toBe("converted")
      expect((await client`SELECT status FROM lead_conversion_approval_requests WHERE id=${second.requestId}`)[0].status).toBe("approved")
      const anotherLeadId = randomUUID()
      await client`INSERT INTO leads (id,tenant_id,name,email,status,owner_member_id) VALUES (${anotherLeadId},'tenant','Bob','bob@example.com','qualified','rep')`
      const accountId = (await client`SELECT id FROM accounts`)[0].id
      const existingRequest = await convertLead(rep, { leadId: anotherLeadId, existingAccountId: accountId })
      if (!existingRequest.pending) throw new Error("Expected queued request")
      await client`UPDATE accounts SET owner_member_id='outsider' WHERE id=${accountId}`
      await expect(decideLeadConversion(manager, existingRequest.requestId, "confirmed", undefined, review)).rejects.toThrow("not permitted on this account")
      expect(await client`SELECT id FROM persons`).toHaveLength(1)
      await decideLeadConversion(rep, existingRequest.requestId, "cancelled")
      // Registration normalization prevents another account for the same SSM entity.
      await expect(convertLead(rep, { leadId: anotherLeadId, newAccount: { registrationNumber: "2026123a" } })).rejects.toThrow("SSM registration number already exists")
      // Without a reporting manager there is nobody to give final approval, so conversion is refused.
      await client`UPDATE membership_profiles SET manager_member_id=null WHERE member_id='rep'`
      await expect(convertLead(rep, { leadId: anotherLeadId, newAccount: { registrationNumber: "BOB-123" } })).rejects.toThrow("no reporting Sales Manager")
      await client`UPDATE membership_profiles SET manager_member_id='boss' WHERE member_id='rep'`
      const third = await convertLead(rep, { leadId: anotherLeadId, newAccount: { registrationNumber: "BOB-123" } })
      expect(third.pending).toBe(true)
      if (!third.pending) throw new Error("Expected pooled review")
      await expect(decideLeadConversion({ ...rep, can: () => true }, third.requestId, "approved", undefined, review)).rejects.toThrow("own request")
      await client`UPDATE membership_profiles SET status='disabled' WHERE member_id='manager'`
      await expect(decideLeadConversion(manager, third.requestId, "approved", undefined, review)).rejects.toThrow("active Sales Admin")
    } finally {
      await client.unsafe(`RESET ROLE; SET search_path TO public; DROP SCHEMA IF EXISTS "${namespace}" CASCADE; DROP ROLE IF EXISTS "${role}"`)
      await client.end()
    }
  })
})
