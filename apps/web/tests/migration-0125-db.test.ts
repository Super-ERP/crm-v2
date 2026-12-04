import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("0125 full month names", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_m0125_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 1 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Months', ${tenant})`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("expands abbreviated months and leaves full names and blanks alone", async () => {
    const months = ["Mar", "Sep", "May", "March", null]
    for (const [i, m] of months.entries()) {
      await pg`INSERT INTO payment_milestones(tenant_id, title, amount, expected_invoice_month, expected_invoice_year, sort_order)
        VALUES (${tenant}, ${"m" + i}, 1, ${m}, 2026, ${i})`
    }
    const [voided] = await pg`INSERT INTO payment_milestones(tenant_id, title, amount, expected_invoice_month, expected_invoice_year, sort_order)
      VALUES (${tenant}, 'voided', 1, 'Jan', 2026, 99) RETURNING id`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('m-user', 'M', 'm@months.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('m', ${tenant}, 'm-user')`
    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, status, reason, impact, requester_member_id)
      VALUES (${tenant}, 'payment_milestone', ${voided.id}, 'approved', 'test', '{}'::jsonb, 'm')`
    const sqlText = readFileSync(resolve(process.cwd(), "db/migrations/0125_full_month_names.sql"), "utf8")
    for (const statement of sqlText.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean)) {
      await pg.unsafe(statement)
    }
    const rows = await pg`SELECT expected_invoice_month FROM payment_milestones WHERE tenant_id = ${tenant} ORDER BY sort_order`
    expect(rows.map(r => r.expected_invoice_month)).toEqual(["March", "September", "May", "March", null, "Jan"])
  })
})
