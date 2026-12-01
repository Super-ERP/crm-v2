import { randomUUID } from "node:crypto"
import postgres, { type Sql } from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL
const appUrl = process.env.TEST_DATABASE_URL
const databaseTestsRequired = process.env.REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS === "1"
const integration =
  adminUrl && appUrl ? describe : databaseTestsRequired ? describe : describe.skip

/**
 * Tables intentionally excluded from PostgreSQL RLS. Adding a new table to
 * `public` without RLS will fail CI unless it is deliberately allowlisted here
 * or given an RLS policy in `db/sql/rls.sql`.
 */
const NON_RLS_ALLOWLIST = new Set([
  // Better Auth global / cross-tenant lookup tables
  "account",
  "invitation",
  "member",
  "organization",
  "rate_limit",
  "session",
  "two_factor",
  "user",
  "verification",
  // Global catalog & platform-level tables
  "permissions",
  "location_catalogue",
  "location_catalogue_imports",
  "operator_alerts",
])

/**
 * Global control/seat tables with FORCE RLS and zero policies, accessible to
 * `crm_app` exclusively via SECURITY DEFINER functions (never direct DML).
 */
const SECURITY_DEFINER_ONLY_TABLES = new Set([
  "deployment_bootstrap_state",
  "deployment_control_state",
  "deployment_entitlement_history",
  "deployment_runtime_metadata",
  "deployment_seat_reservations",
  "deployment_seat_state",
])

type CatalogRow = {
  table_name: string
  rls_on: boolean
  rls_forced: boolean
  policy_count: number
}

integration("PostgreSQL RLS catalog guard", () => {
  let admin: Sql
  let app: Sql

  beforeAll(() => {
    if (!adminUrl || !appUrl) {
      throw new Error("RLS catalog guard requires TEST_DATABASE_ADMIN_URL and TEST_DATABASE_URL")
    }
    admin = postgres(adminUrl, { max: 1, onnotice: () => {} })
    app = postgres(appUrl, { max: 1, onnotice: () => {} })
  })

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
  })

  it("enforces FORCE RLS and policies on every tenant table and locks down SECURITY DEFINER tables", async () => {
    const [role] = await admin<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'crm_app'
    `
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false })

    const tables = await admin<CatalogRow[]>`
      SELECT
        c.relname AS table_name,
        c.relrowsecurity AS rls_on,
        c.relforcerowsecurity AS rls_forced,
        (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy_count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname ASC
    `

    const tableMap = new Map(tables.map((t) => [t.table_name, t]))
    for (const allowed of NON_RLS_ALLOWLIST) {
      expect(tableMap.has(allowed), `Allowlisted table missing from public schema: ${allowed}`).toBe(true)
    }
    for (const definerOnly of SECURITY_DEFINER_ONLY_TABLES) {
      const row = tableMap.get(definerOnly)
      expect(row, `SECURITY DEFINER table missing: ${definerOnly}`).toBeDefined()
      expect(row?.rls_on, `${definerOnly} must enable RLS`).toBe(true)
      expect(row?.rls_forced, `${definerOnly} must FORCE RLS`).toBe(true)
      expect(row?.policy_count, `${definerOnly} must have 0 direct policies`).toBe(0)

      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"] as const) {
        const [grant] = await admin<{ allowed: boolean }[]>`
          SELECT has_table_privilege('crm_app', ${`public.${definerOnly}`}, ${priv}) AS allowed
        `
        expect(grant?.allowed, `crm_app must not have ${priv} on ${definerOnly}`).toBe(false)
      }
    }

    const uncovered = tables.filter(
      (t) =>
        !NON_RLS_ALLOWLIST.has(t.table_name) &&
        !SECURITY_DEFINER_ONLY_TABLES.has(t.table_name) &&
        (!t.rls_on || !t.rls_forced || t.policy_count < 1)
    )
    expect(uncovered, "All non-allowlisted public tables must enable+force RLS with >=1 policy").toEqual([])

    for (const required of [
      "quotation_templates",
      "intercompany_deal_parties",
      "funnel_creation_requests",
      "funnel_void_requests",
      "record_void_requests",
    ]) {
      expect(tableMap.get(required)).toMatchObject({
        rls_on: true,
        rls_forced: true,
      })
      expect((tableMap.get(required)?.policy_count ?? 0) >= 1).toBe(true)
    }
  })

  it("fails closed for crm_app on quotation_templates and intercompany_deal_parties without app.current_tenant", async () => {
    const [appRole] = await app<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT current_user, r.rolsuper, r.rolbypassrls
      FROM pg_roles r
      WHERE r.rolname = current_user
    `
    expect(appRole?.rolsuper).toBe(false)
    expect(appRole?.rolbypassrls).toBe(false)

    const tenantA = `rls-guard-${randomUUID()}`
    const tenantB = `rls-guard-${randomUUID()}`
    const templateCode = `guard-${randomUUID().slice(0, 8)}`

    await admin`INSERT INTO organization(id, name, slug) VALUES (${tenantA}, 'Guard A', ${tenantA}), (${tenantB}, 'Guard B', ${tenantB})`
    try {
      await admin`
        INSERT INTO quotation_templates (organization_id, code, label, legacy_template_code, render_mode)
        VALUES (${tenantA}, ${templateCode}, 'Guard Template', 'default', 'builtin')
      `

      const [withoutTenantTemplates] = await app<{ count: number }[]>`
        SELECT count(*)::int AS count FROM quotation_templates
      `
      const [withoutTenantParties] = await app<{ count: number }[]>`
        SELECT count(*)::int AS count FROM intercompany_deal_parties
      `
      expect(withoutTenantTemplates?.count).toBe(0)
      expect(withoutTenantParties?.count).toBe(0)

      const ownTenantCount = await app.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant', ${tenantA}, true)`
        const [row] = await tx<{ count: number }[]>`
          SELECT count(*)::int AS count FROM quotation_templates WHERE code = ${templateCode}
        `
        return row?.count
      })
      const otherTenantCount = await app.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant', ${tenantB}, true)`
        const [row] = await tx<{ count: number }[]>`
          SELECT count(*)::int AS count FROM quotation_templates WHERE code = ${templateCode}
        `
        return row?.count
      })
      expect(ownTenantCount).toBe(1)
      expect(otherTenantCount).toBe(0)
    } finally {
      await admin`DELETE FROM organization WHERE id IN (${tenantA}, ${tenantB})`
    }
  })
})
