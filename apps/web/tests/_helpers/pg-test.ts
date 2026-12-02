import { createHash, randomBytes } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { drizzle } from "drizzle-orm/postgres-js"
import { migrate } from "drizzle-orm/postgres-js/migrator"
import postgres, { type Sql } from "postgres"

const TEMPLATE_ADVISORY_LOCK_ID = 8842101

export function getAdminTestDatabaseUrl(override?: string): string {
  const url = override ?? process.env.TEST_DATABASE_ADMIN_URL ?? process.env.DATABASE_ADMIN_URL
  if (!url) throw new Error("TEST_DATABASE_ADMIN_URL required")
  return url
}

async function computeSchemaHash(migrationsFolder: string, includeRls: boolean): Promise<string> {
  const hash = createHash("sha256")
  hash.update(await readFile(resolve(migrationsFolder, "meta/_journal.json"), "utf8"))
  const entries = (await readdir(migrationsFolder)).filter((file) => file.endsWith(".sql")).sort()
  for (const file of entries) {
    hash.update(file)
    hash.update("\0")
    hash.update(await readFile(resolve(migrationsFolder, file), "utf8"))
    hash.update("\0")
  }
  if (includeRls) {
    hash.update(await readFile(resolve(process.cwd(), "db/sql/rls.sql"), "utf8"))
  }
  return hash.digest("hex").slice(0, 8)
}

export type IsolatedMigratedDb = {
  name: string
  url: string
  admin: Sql
  pg: Sql
  db: ReturnType<typeof drizzle>
  cleanup: () => Promise<void>
}

export async function createIsolatedMigratedDb(
  prefix: string,
  options: {
    adminUrl?: string
    rls?: boolean
    max?: number
    afterDrop?: (admin: Sql) => Promise<void>
  } = {},
): Promise<IsolatedMigratedDb> {
  const baseUrl = getAdminTestDatabaseUrl(options.adminUrl)
  const rls = options.rls ?? false
  const migrationsFolder = resolve(process.cwd(), "db/migrations")
  const digest = await computeSchemaHash(migrationsFolder, rls)
  const templateName = `crm_tpl_${digest}${rls ? "_rls" : ""}`
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 32)
  const name = `${safePrefix}_${randomBytes(5).toString("hex")}`.slice(0, 63)

  const adminUri = new URL(baseUrl)
  adminUri.pathname = "/postgres"
  const admin = postgres(adminUri.toString(), { max: 1, onnotice: () => {} })

  await admin`SELECT pg_advisory_lock(${TEMPLATE_ADVISORY_LOCK_ID})`
  try {
    const existing = await admin<{ present: number }[]>`
      SELECT 1 AS present FROM pg_database WHERE datname = ${templateName}
    `
    if (existing.length === 0) {
      await admin.unsafe(`CREATE DATABASE "${templateName}"`)
      const tmplUri = new URL(baseUrl)
      tmplUri.pathname = `/${templateName}`
      const tmplPg = postgres(tmplUri.toString(), { max: 1, onnotice: () => {} })
      try {
        await migrate(drizzle(tmplPg), { migrationsFolder })
        if (rls) {
          await tmplPg.unsafe(await readFile(resolve(process.cwd(), "db/sql/rls.sql"), "utf8"))
        }
      } catch (error) {
        await tmplPg.end().catch(() => {})
        await admin.unsafe(`DROP DATABASE IF EXISTS "${templateName}" WITH (FORCE)`).catch(() => {})
        throw error
      }
      await tmplPg.end()
    }
    await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${templateName}"`)
  } finally {
    await admin`SELECT pg_advisory_unlock(${TEMPLATE_ADVISORY_LOCK_ID})`.catch(() => {})
  }

  const dbUri = new URL(baseUrl)
  dbUri.pathname = `/${name}`
  const dbUrl = dbUri.toString()
  const pg = postgres(dbUrl, { max: options.max ?? 2, onnotice: () => {} })
  const db = drizzle(pg)

  return {
    name,
    url: dbUrl,
    admin,
    pg,
    db,
    cleanup: async () => {
      await pg.end()
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      if (options.afterDrop) {
        await options.afterDrop(admin)
      }
      await admin.end()
    },
  }
}
