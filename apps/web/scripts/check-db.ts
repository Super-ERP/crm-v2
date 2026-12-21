import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import postgres from "postgres"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const CANDIDATE_URLS = [
  "postgres://postgres:postgres@127.0.0.1:5492/postgres",
  "postgres://postgres:postgres@127.0.0.1:5432/postgres",
]
const CRM_APP_PASSWORD = "crm_app_test"
const BETTER_AUTH_SECRET = "ci-test-secret-32-bytes-minimum-value"

function withDbName(baseUrl: string, dbName: string, creds?: { username: string; password: string }): string {
  const uri = new URL(baseUrl)
  uri.pathname = `/${dbName}`
  if (creds) {
    uri.username = creds.username
    uri.password = creds.password
  }
  return uri.toString()
}

async function resolveAdminUrl(): Promise<string> {
  const explicit = process.env.TEST_DATABASE_ADMIN_URL || process.env.DATABASE_ADMIN_URL
  if (explicit) {
    const adminUrl = withDbName(explicit, "postgres")
    const client = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => {} })
    try {
      await client`SELECT 1`
      return adminUrl
    } finally {
      await client.end().catch(() => {})
    }
  }

  for (const candidate of CANDIDATE_URLS) {
    const client = postgres(candidate, { max: 1, connect_timeout: 2, onnotice: () => {} })
    try {
      await client`SELECT 1`
      return candidate
    } catch {
      // Try next local candidate port.
    } finally {
      await client.end().catch(() => {})
    }
  }

  throw new Error(
    "No reachable PostgreSQL admin database found (tried TEST_DATABASE_ADMIN_URL, 127.0.0.1:5492, and 127.0.0.1:5432). " +
      "Start the local test container (e.g., crm-p1-test-db) or set TEST_DATABASE_ADMIN_URL.",
  )
}

function runCommand(command: string, args: string[], env: Record<string, string | undefined>): number {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: "inherit",
  })
  if (result.error) {
    console.error(result.error)
    return 1
  }
  return result.status ?? 1
}

async function main(): Promise<void> {
  const startedAt = Date.now()
  const adminBaseUrl = await resolveAdminUrl()
  const dbName = `crm_check_${randomBytes(4).toString("hex")}`
  const targetAdminUrl = withDbName(adminBaseUrl, dbName)
  const targetAppUrl = withDbName(adminBaseUrl, dbName, {
    username: "crm_app",
    password: CRM_APP_PASSWORD,
  })

  const admin = postgres(adminBaseUrl, { max: 1, onnotice: () => {} })
  let exitCode = 1

  try {
    console.log(`→ creating disposable database ${dbName}…`)
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)

    console.log("→ running db:migrate…")
    const migrateStatus = runCommand("pnpm", ["--filter", "web", "run", "db:migrate"], {
      DATABASE_ADMIN_URL: targetAdminUrl,
      DATABASE_URL: targetAdminUrl,
      CRM_APP_PASSWORD,
      BETTER_AUTH_SECRET,
    })
    if (migrateStatus !== 0) {
      exitCode = migrateStatus
      return
    }

    console.log("→ running pnpm run test:db (REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS=1)…")
    exitCode = runCommand("pnpm", ["run", "test:db"], {
      REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS: "1",
      TEST_DATABASE_ADMIN_URL: targetAdminUrl,
      TEST_DATABASE_URL: targetAppUrl,
    })
  } finally {
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    } catch (error) {
      console.error(`Failed to drop disposable database ${dbName}:`, error)
    }
    await admin.end().catch(() => {})
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
    console.log(`${exitCode === 0 ? "✓" : "✗"} check:db finished in ${elapsed}s (disposable DB cleaned up)`)
  }

  process.exit(exitCode)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
