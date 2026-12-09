import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const url = process.env.TEST_DATABASE_ADMIN_URL

// JIE-113: quotation status "accepted" becomes "won". intercompany_response
// keeps its own accepted/declined values.
describe.skipIf(!url)("0122 quotation won rename migration in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_won_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 1 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Won Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('won-user', 'Rep', 'rep@won.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('won-rep', ${tenant}, 'won-user')`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("renames quotation_status accepted to won and keeps the rows", async () => {
    const [{ r }] = await pg<{ r: string }[]>`select enum_range(null::quotation_status)::text as r`
    expect(r).toContain("won")
    expect(r).not.toContain("accepted")
    const idx = await pg<{ indexname: string }[]>`select indexname from pg_indexes where indexname in ('quotations_primary_uq','quotations_won_uq','quotations_accepted_uq') order by indexname`
    // Migration 0122 replaced accepted->won; migration 0128 later dropped quotations_won_uq to support multiple Realised quotations.
    expect(idx.map((i) => i.indexname)).toEqual(["quotations_primary_uq"])
    const [{ s }] = await pg<{ s: string }[]>`select enum_range(null::stage_change_source)::text as s`
    expect(s).toContain("quote_won")
    expect(s).not.toContain("quote_accept")
    const [{ i }] = await pg<{ i: string }[]>`select enum_range(null::intercompany_response)::text as i`
    expect(i).toBe("{accepted,declined}")
  })

  it("rewrites saved views that filter on accepted quotations only", async () => {
    // Rewind is not needed: replaying the saved-view statement is idempotent on new data.
    const legacy = JSON.stringify({ global: "", columns: { status: ["sent", "accepted"] } })
    const tree = JSON.stringify({ version: 2, layout: {}, filterTree: { kind: "group", id: "root", logic: "and", children: [
      { kind: "condition", id: "c1", fieldId: "status", operator: "any-of", value: ["sent", "accepted"] },
    ] } })
    const ic = JSON.stringify({ global: "", columns: { response: ["accepted"] } })
    const ins = (key: string, name: string, filters: string, state: string | null) => pg`
      INSERT INTO saved_views(organization_id, member_id, list_key, name, filters, sorting, visibility, page_size, table_state)
      VALUES (${tenant}, 'won-rep', ${key}, ${name}, ${filters}::jsonb, '[]'::jsonb, '{}'::jsonb, 25, ${state}::jsonb)`
    await ins("quotations", "q-legacy", legacy, tree)
    await ins("intercompany", "ic", ic, null)

    const sqlText = readFileSync(resolve(process.cwd(), "db/migrations/0122_quotation_won.sql"), "utf8")
    const stmt = sqlText.split("--> statement-breakpoint").map((s) => s.trim()).find((s) => /UPDATE\s+saved_views/i.test(s))!
    await pg.unsafe(stmt)

    const [q] = await pg<{ filters: unknown; table_state: unknown }[]>`select filters, table_state from saved_views where name = 'q-legacy'`
    expect(q.filters).toEqual({ global: "", columns: { status: ["sent", "won"] } })
    expect(JSON.stringify(q.table_state)).toContain('"value":["sent","won"]')
    const [c] = await pg<{ filters: unknown }[]>`select filters from saved_views where name = 'ic'`
    expect(c.filters).toEqual({ global: "", columns: { response: ["accepted"] } })
  })

  it("drops quotation.record_acceptance from permissions and roles", async () => {
    const rows = await pg`select id from permissions where key = 'quotation.record_acceptance'`
    expect(rows).toHaveLength(0)
  })
})
