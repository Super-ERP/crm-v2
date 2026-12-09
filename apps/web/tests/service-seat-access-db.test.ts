import { readFileSync } from "node:fs"
import path from "node:path"
import postgres, { type Sql } from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const url = process.env.TEST_DATABASE_ADMIN_URL ?? process.env.TEST_DATABASE_URL
const required = process.env.REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS === "1"
const integration = url ? describe : required ? describe : describe.skip

integration("deployment_seat_access PostgreSQL rule", () => {
  let sql: Sql
  const schema = "service_access_test_" + crypto.randomUUID().replaceAll("-", "")

  beforeAll(async () => {
    sql = postgres(url!, { max: 1, onnotice: () => {} })
    await sql.unsafe(`CREATE SCHEMA ${schema}`)
    await sql.unsafe(`CREATE TABLE ${schema}.deployment_settings (
      singleton smallint, service_mode text, seat_limit integer
    )`)
    const migration = path.resolve("db/migrations/0127_local_deployment_settings.sql")
    const source = readFileSync(migration, "utf8")
    const fnMatch = source.match(
      /CREATE OR REPLACE FUNCTION deployment_seat_access[\s\S]*?\$\$;/
    )
    if (!fnMatch) {
      throw new Error("Could not extract deployment_seat_access function from 0127 migration")
    }
    await sql.unsafe(
      fnMatch[0]
        .replaceAll("public.deployment_settings", `${schema}.deployment_settings`)
        .replace("FUNCTION deployment_seat_access(", `FUNCTION ${schema}.deployment_seat_access(`)
    )
  })

  afterAll(async () => {
    if (sql) {
      await sql.unsafe(`DROP SCHEMA ${schema} CASCADE`)
      await sql.end()
    }
  })

  it.each([
    ["active", 25, "active", true, 25],
    ["active", null, "active", true, null],
    ["read_only", 25, "read_only", false, 25],
    ["maintenance", 25, "maintenance", false, 25],
  ] as const)(
    "mode %s seat_limit %s gives access_mode=%s write_allowed=%s",
    async (mode, seatLimit, expectedMode, allowed, expectedSeats) => {
      await sql.unsafe(`DELETE FROM ${schema}.deployment_settings`)
      await sql.unsafe(
        `INSERT INTO ${schema}.deployment_settings VALUES (1, $1, $2)`,
        [mode, seatLimit]
      )
      const [result] = await sql.unsafe(
        `SELECT * FROM ${schema}.deployment_seat_access($1::timestamptz)`,
        ["2026-12-07T00:00:00Z"]
      )
      expect(result).toEqual({
        access_mode: expectedMode,
        write_allowed: allowed,
        seat_limit: expectedSeats,
      })
    }
  )
})
