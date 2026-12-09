import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { accountKindLabel } from "@/lib/account-kind"

const url = process.env.TEST_DATABASE_ADMIN_URL

// JIE-116: before 0120, is_customer was NOT NULL DEFAULT false, so every
// reseller carried false without anyone choosing "Prospect". Production had
// 46 such resellers on 2026-12-03; they must stay plain "Reseller".
describe.skipIf(!url)("0120 account reseller customer status migration in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_acct_kind_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 1 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Kind Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('kind-user', 'Rep', 'rep@kind.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('kind-rep', ${tenant}, 'kind-user')`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("keeps default-false resellers plain Reseller, keeps Reseller + Client, and turns legacy prospect-type rows into Prospect", async () => {
    // Rewind to the pre-0120 shape, then replay the migration.
    await pg`ALTER TABLE accounts DROP CONSTRAINT accounts_end_user_customer_status`
    const ids = {
      resellerDefault: randomUUID(),
      resellerCustomer: randomUUID(),
      legacyProspect: randomUUID(),
      deletedLegacyProspect: randomUUID(),
      client: randomUUID(),
      prospect: randomUUID(),
    }
    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency, account_type, is_customer, deleted_at) VALUES
      (${ids.resellerDefault}, ${tenant}, 'Default Reseller', 'RS1', 'kind-rep', 'MYR', 'reseller', false, NULL),
      (${ids.resellerCustomer}, ${tenant}, 'Buying Reseller', 'RS2', 'kind-rep', 'MYR', 'reseller', true, NULL),
      (${ids.legacyProspect}, ${tenant}, 'Legacy Prospect', 'LP1', 'kind-rep', 'MYR', 'prospect', false, NULL),
      (${ids.deletedLegacyProspect}, ${tenant}, 'Deleted Prospect', 'LP2', 'kind-rep', 'MYR', 'prospect', false, now()),
      (${ids.client}, ${tenant}, 'Client', 'CL1', 'kind-rep', 'MYR', 'client', true, NULL),
      (${ids.prospect}, ${tenant}, 'Prospect', 'PR1', 'kind-rep', 'MYR', 'client', false, NULL)`

    const sqlText = readFileSync(resolve(process.cwd(), "db/migrations/0120_account_reseller_customer_status.sql"), "utf8")
    for (const stmt of sqlText.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
      await pg.unsafe(stmt)
    }

    const rows = await pg<{ id: string; account_type: string; is_customer: boolean | null }[]>`
      SELECT id, account_type, is_customer FROM accounts WHERE tenant_id = ${tenant}`
    const label = (id: string) => {
      const row = rows.find((r) => r.id === id)!
      return accountKindLabel({ accountType: row.account_type, isCustomer: row.is_customer })
    }
    expect(label(ids.resellerDefault)).toBe("Reseller")
    expect(label(ids.resellerCustomer)).toBe("Reseller + Client")
    expect(label(ids.legacyProspect)).toBe("Prospect")
    expect(rows.find((r) => r.id === ids.legacyProspect)).toMatchObject({ account_type: "client", is_customer: false })
    expect(rows.find((r) => r.id === ids.deletedLegacyProspect)).toMatchObject({ account_type: "prospect", is_customer: false })
    expect(label(ids.client)).toBe("Client")
    expect(label(ids.prospect)).toBe("Prospect")
  })
})
