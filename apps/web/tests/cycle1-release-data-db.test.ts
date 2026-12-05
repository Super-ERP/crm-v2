import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Tx } from "@/db"
import { backfillWonCloseDates, removeTestAccounts } from "@/server/services/cycle1-release-data"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("Cycle 1 release data steps in PostgreSQL", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  const tenant = randomUUID()
  const accountId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const stageId = randomUUID()

  const inTx = <T,>(work: (tx: Tx) => Promise<T>) => drizzle(pg).transaction(tx => work(tx as unknown as Tx))

  async function funnel(input: { status: string; award?: string | null; actual?: string | null; deleted?: boolean }) {
    const id = randomUUID()
    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, status,
        award_date, actual_close_date, closed_at, deleted_at)
      VALUES (${id}, ${tenant}, ${oppId}, ${"Deal " + id.slice(0, 6)}, ${accountId}, ${pipelineId}, ${stageId}, 'rep', 'MYR', ${input.status},
        ${input.award ?? null}, ${input.actual ?? null}, ${input.actual ? `${input.actual}T10:00:00+08:00` : null}, ${input.deleted ? new Date().toISOString() : null})`
    return id
  }
  async function account(name: string, parent: string | null = null, endUser: string | null = null) {
    const id = randomUUID()
    await pg`INSERT INTO accounts(id, tenant_id, name, owner_member_id, currency, is_customer, parent_account_id, end_user_account_id)
      VALUES (${id}, ${tenant}, ${name}, 'rep', 'MYR', true, ${parent}, ${endUser})`
    return id
  }
  async function contact(accountId: string) {
    const id = randomUUID()
    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, last_name) VALUES (${id}, ${tenant}, ${accountId}, 'Test', 'Contact')`
    return id
  }

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1 })
    dbName = "crm_c1_release_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2 })
    await migrate(drizzle(pg), { migrationsFolder: resolve(process.cwd(), "db/migrations") })
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Release Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES ('rep-user', 'Rep', 'rep@release.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES ('rep', ${tenant}, 'rep-user')`
    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency, is_customer) VALUES (${accountId}, ${tenant}, 'Client', 'CLI', 'rep', 'MYR', true)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
      VALUES (${oppId}, ${tenant}, ${accountId}, 'rep', 2026, 1, 'OPP-REL', 'MYR', 'Release')`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order) VALUES (${stageId}, ${tenant}, ${pipelineId}, 'Closed Won', 'won', 'WON', 9)`
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  describe("backfillWonCloseDates", () => {
    it("copies the award date into the close date of Won deals that have none, and reports the rest", async () => {
      const fill = await funnel({ status: "won", award: "2025-03-14" })
      const noAward = await funnel({ status: "won" })
      const hasClose = await funnel({ status: "won", award: "2025-01-01", actual: "2025-02-02" })
      const open = await funnel({ status: "open", award: "2025-04-04" })
      const deleted = await funnel({ status: "won", award: "2025-05-05", deleted: true })

      const rows = await inTx(tx => backfillWonCloseDates(tx, tenant))

      expect(rows.find(r => r.funnelId === fill)).toMatchObject({ action: "close date set", closeDate: "2025-03-14" })
      expect(rows.find(r => r.funnelId === noAward)).toMatchObject({ action: "owner fills close date", closeDate: "" })
      expect(rows.map(r => r.funnelId)).not.toContain(hasClose)
      expect(rows.map(r => r.funnelId)).not.toContain(open)
      expect(rows.map(r => r.funnelId)).not.toContain(deleted)

      const [row] = await pg`SELECT actual_close_date::text AS d, to_char(closed_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS ts FROM funnels WHERE id = ${fill}`
      expect(row).toEqual({ d: "2025-03-14", ts: "2025-03-14 00:00" })
      const [kept] = await pg`SELECT actual_close_date::text AS d FROM funnels WHERE id = ${hasClose}`
      expect(kept.d).toBe("2025-02-02")
      const [untouched] = await pg`SELECT actual_close_date FROM funnels WHERE id = ${open}`
      expect(untouched.actual_close_date).toBeNull()
      const audit = await pg`SELECT metadata FROM audit_log WHERE entity_id = ${fill} AND action = 'funnel.close_date_backfilled'`
      expect(audit).toHaveLength(1)
      expect(audit[0].metadata).toMatchObject({ actualCloseDate: "2025-03-14", source: "award_date" })
    })

    it("changes nothing on a second run", async () => {
      await inTx(tx => backfillWonCloseDates(tx, tenant))
      const again = await inTx(tx => backfillWonCloseDates(tx, tenant))
      expect(again.filter(r => r.action === "close date set")).toEqual([])
    })
  })

  describe("removeTestAccounts", () => {
    it("detaches child accounts, removes the contacts, then removes the accounts", async () => {
      const cyberdyne = await account("Cyberdyne Systems")
      const hooli = await account("Hooli Ventures")
      const acme = await account("Acme Corporation", cyberdyne)
      const reseller = await account("Stark Reseller Partners", null, acme)
      const miles = await contact(cyberdyne)
      const gavin = await contact(hooli)

      const rows = await inTx(tx => removeTestAccounts(tx, tenant, ["Cyberdyne Systems", "Hooli Ventures"]))

      expect(rows.map(r => [r.account, r.action])).toEqual([
        ["Acme Corporation", "parent removed"],
        ["Cyberdyne Systems", "contact removed"],
        ["Cyberdyne Systems", "account removed"],
        ["Hooli Ventures", "contact removed"],
        ["Hooli Ventures", "account removed"],
      ])
      const accounts = await pg`SELECT id, deleted_at IS NOT NULL AS gone, parent_account_id, end_user_account_id FROM accounts WHERE id IN (${cyberdyne}, ${hooli}, ${acme}, ${reseller})`
      const byId = new Map(accounts.map(a => [a.id, a]))
      expect(byId.get(cyberdyne)!.gone).toBe(true)
      expect(byId.get(hooli)!.gone).toBe(true)
      expect(byId.get(acme)).toMatchObject({ gone: false, parent_account_id: null })
      expect(byId.get(reseller)).toMatchObject({ gone: false, end_user_account_id: acme })
      const people = await pg`SELECT deleted_at IS NOT NULL AS gone FROM persons WHERE id IN (${miles}, ${gavin})`
      expect(people.every(p => p.gone)).toBe(true)
      const audit = await pg`SELECT action FROM audit_log WHERE entity_id IN (${cyberdyne}, ${hooli}, ${acme}) ORDER BY action`
      expect(audit.map(a => a.action)).toEqual(["account.parent_removed", "account.test_data_removed", "account.test_data_removed"])
    })

    it("reports names it can't find, so a second run is harmless", async () => {
      const rows = await inTx(tx => removeTestAccounts(tx, tenant, ["Cyberdyne Systems"]))
      expect(rows).toEqual([{ accountId: "", account: "Cyberdyne Systems", action: "not found", detail: "no live account with this name" }])
    })

    it("refuses an account that still has deals and changes nothing", async () => {
      const busy = await account("Busy Test Account")
      const child = await account("Busy Child", busy)
      await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, currency, name)
        VALUES (${randomUUID()}, ${tenant}, ${busy}, 'rep', 2026, 2, 'OPP-BUSY', 'MYR', 'Busy')`

      await expect(inTx(tx => removeTestAccounts(tx, tenant, ["Busy Test Account"])))
        .rejects.toThrow("Busy Test Account still has 1 opportunities")
      const [row] = await pg`SELECT parent_account_id FROM accounts WHERE id = ${child}`
      expect(row.parent_account_id).toBe(busy)
    })
  })
})
