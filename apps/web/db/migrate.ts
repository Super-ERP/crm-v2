import "dotenv/config"
import { importLocationCatalogue } from "./import-location-catalogue"
import { readFileSync } from "node:fs"
import path from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import { ALL_PERMISSION_KEYS } from "@/lib/permissions"
import {
  publishAfterSuccessfulMigration,
  publishAppliedMigrationVersion,
  readActualAppliedMigrationVersion,
} from "@/db/migration-version"

/**
 * Runs as the privileged (superuser) role. Applies Drizzle migrations, then the
 * hand-authored RLS policies and report-only views. Idempotent.
 */
async function main() {
  const url =
    process.env.DATABASE_ADMIN_URL ??
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@localhost:5432/crm"

  const sql = postgres(url, { max: 1 })
  const db = drizzle(sql)
  const migrationsFolder = path.join(process.cwd(), "db/migrations")
  const journal = JSON.parse(
    readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")
  ) as unknown
  console.log("→ applying drizzle migrations…")
  await publishAfterSuccessfulMigration(
    async () => {
      await migrate(db, { migrationsFolder })
      console.log("→ importing pinned GeoNames catalogue…")
      await importLocationCatalogue(sql)
    },
    () => readActualAppliedMigrationVersion(sql, journal),
    (version) => publishAppliedMigrationVersion(sql, version),
  )


  // pg_trgm powers the fuzzy duplicate-account warnings (similarity()).
  // Requires superuser, which this job runs as; idempotent.
  console.log("→ ensuring pg_trgm extension…")
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`

  console.log("→ applying RLS policies…")
  await sql.unsafe(readFileSync(path.join(process.cwd(), "db/sql/rls.sql"), "utf8"))

  const configuredBootstrapOwner = process.env.BOOTSTRAP_OWNER_EMAIL?.trim().toLowerCase() || null
  if (configuredBootstrapOwner && (
    /[\s\x00-\x1f\x7f]/.test(configuredBootstrapOwner)
    || configuredBootstrapOwner.length < 3
    || configuredBootstrapOwner.length > 320
  )) {
    throw new Error("BOOTSTRAP_OWNER_EMAIL must be one canonical email address")
  }
  console.log("→ syncing configured bootstrap owner…")
  await sql`UPDATE deployment_bootstrap_state SET
    configured_owner_email = ${configuredBootstrapOwner}, updated_at = now()
    WHERE singleton = 1`

  console.log("→ applying report views…")
  await sql.unsafe(readFileSync(path.join(process.cwd(), "db/sql/views.sql"), "utf8"))

  // Permission sync. Roles materialize their permissions into role_permissions
  // rows at tenant-creation time, so a permission ADDED later (e.g. the Products
  // module) never reaches entities that were seeded before it existed. Reconcile
  // on every deploy: (1) ensure every code-defined permission exists in the
  // global catalog, (2) grant every catalogued permission to the full-access
  // system roles (Owner/Admin, which are "*") across all tenants. Idempotent.
  console.log("→ syncing permission catalog + full-access grants…")
  await sql`
    INSERT INTO permissions (key)
    SELECT unnest(${ALL_PERMISSION_KEYS}::text[])
    ON CONFLICT (key) DO NOTHING
  `
  await sql`
    INSERT INTO role_permissions (tenant_id, role_id, permission_id)
    SELECT r.tenant_id, r.id, p.id
    FROM roles r
    CROSS JOIN permissions p
    WHERE r.is_system = true AND r.name IN ('Owner', 'Admin')
    ON CONFLICT DO NOTHING
  `

  // Keep the crm_app role password in sync with the app's DATABASE_URL.
  const appPassword = process.env.CRM_APP_PASSWORD
  if (appPassword) {
    console.log("→ setting crm_app password…")
    await sql`ALTER ROLE crm_app WITH LOGIN PASSWORD ${sql.unsafe(`'${appPassword.replace(/'/g, "''")}'`)}`
  }

  await sql.end()
  console.log("✓ migrate complete")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
