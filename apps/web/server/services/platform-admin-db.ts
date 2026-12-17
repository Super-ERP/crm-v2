import "server-only"

import postgres from "postgres"

import { env } from "@/lib/env"
import type {
  AdminSqlExecutionResult,
  DatabaseActiveQueryRow,
  DatabaseMaintenanceResult,
  DatabaseMaintenanceSnapshot,
  DatabaseMaintenanceTableRow,
  DatabaseMigrationRow,
  DatabaseOverview,
  DatabaseTableColumn,
  DatabaseTableIndex,
  DatabaseTableInspectResult,
  DatabaseTableSummary,
  DatabaseUnusedIndexRow,
  PlatformAuditLogResult,
  PlatformAuditLogRow,
} from "./platform-admin-types"

export type AdminSqlClient = ReturnType<typeof postgres>

const globalForAdminSql = globalThis as unknown as {
  __crmPlatformAdminSql?: AdminSqlClient
}

/**
 * Isolated superuser connection pool used ONLY by Platform Admin DB operations
 * (and deployment-level audit_log writes where `tenant_id IS NULL` is blocked by
 * FORCE RLS on the normal `crm_app` role).
 */
export function getPlatformAdminSql(): AdminSqlClient {
  if (!env.DATABASE_ADMIN_URL) {
    throw new Error("DATABASE_ADMIN_URL is not configured.")
  }
  if (!globalForAdminSql.__crmPlatformAdminSql) {
    globalForAdminSql.__crmPlatformAdminSql = postgres(env.DATABASE_ADMIN_URL, {
      max: 2,
      idle_timeout: 20,
      connect_timeout: 5,
      onnotice: () => {},
    })
  }
  return globalForAdminSql.__crmPlatformAdminSql
}

export const REDACTED_TABLE_COLUMNS = new Set([
  "account.password",
  "account.access_token",
  "account.refresh_token",
  "account.id_token",
  "session.token",
  "two_factor.secret",
  "two_factor.backup_codes",
  "api_keys.key_hash",
  "verification.value",
])

export function redactTableRow(
  tableName: string,
  row: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (REDACTED_TABLE_COLUMNS.has(`${tableName}.${key}`) && value != null) {
      out[key] = "[REDACTED]"
    } else {
      out[key] = serializeSqlValue(value)
    }
  }
  return out
}

export function serializeSqlValue(value: unknown): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `<bytea ${value.byteLength} bytes>`
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeSqlValue(item))
  }
  if (typeof value === "object") {
    const record: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      record[k] = serializeSqlValue(v)
    }
    return record
  }
  return value
}

export async function writePlatformAudit(
  entry: {
    actorUserId: string | null
    action: string
    entityType: string
    entityId: string
    outcome?: "success" | "denied" | "error"
    metadata?: Record<string, unknown>
  },
  options?: { sqlClient?: AdminSqlClient }
): Promise<void> {
  if (
    process.env.VITEST === "true" &&
    !process.env.TEST_DATABASE_ADMIN_URL &&
    !options?.sqlClient
  ) {
    return
  }
  try {
    const client = options?.sqlClient ?? getPlatformAdminSql()
    const metadataJson = entry.metadata ? JSON.stringify(entry.metadata) : null
    await client`
      INSERT INTO public.audit_log (
        tenant_id,
        actor_user_id,
        actor_member_id,
        action,
        entity_type,
        entity_id,
        outcome,
        source,
        metadata
      )
      VALUES (
        NULL,
        ${entry.actorUserId},
        NULL,
        ${entry.action},
        ${entry.entityType},
        ${entry.entityId},
        ${entry.outcome ?? "success"},
        'platform_admin',
        ${metadataJson}::jsonb
      )
    `
  } catch (error) {
    console.error("[platform-admin-audit]", error)
  }
}

const READ_ONLY_START_VERBS = new Set([
  "SELECT",
  "WITH",
  "EXPLAIN",
  "SHOW",
  "VALUES",
  "TABLE",
])

const WRITE_OR_DDL_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "GRANT",
  "REVOKE",
  "VACUUM",
  "ANALYZE",
  "CLUSTER",
  "REINDEX",
  "COPY",
  "CALL",
  "DO",
  "LOCK",
  "REFRESH",
])

const TRANSACTION_CONTROL_VERBS = new Set([
  "BEGIN",
  "START",
  "COMMIT",
  "END",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "PREPARE",
  "EXECUTE",
  "DEALLOCATE",
  "SET",
  "RESET",
  "DISCARD",
])

const FORBIDDEN_TARGET_NOUNS = new Set([
  "DATABASE",
  "SCHEMA",
  "ROLE",
  "USER",
  "GROUP",
  "EXTENSION",
  "SYSTEM",
  "POLICY",
  "EVENT",
])

export type ValidatedAdminSql =
  | { ok: true; sql: string; isWriteIntent: boolean }
  | { ok: false; error: string }

/**
 * Lexes and validates a single SQL statement before execution. Prevents
 * multi-statement splitting across strings/dollar-quotes/comments, blocks
 * transaction-escape verbs and cluster-wide DDL, and protects `audit_log`.
 */
export function validateAdminSql(
  rawSql: string,
  allowWrite: boolean
): ValidatedAdminSql {
  if (typeof rawSql !== "string") {
    return { ok: false, error: "SQL query must be a string." }
  }

  const tokens: string[] = []
  let statementTerminatorPos = -1
  let i = 0
  const len = rawSql.length

  while (i < len) {
    const ch = rawSql[i]

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    // Line comment --
    if (ch === "-" && rawSql[i + 1] === "-") {
      i += 2
      while (i < len && rawSql[i] !== "\n") i += 1
      continue
    }

    // Block comment /* ... */ (supports PostgreSQL nested comments)
    if (ch === "/" && rawSql[i + 1] === "*") {
      let depth = 1
      i += 2
      while (i < len && depth > 0) {
        if (rawSql[i] === "/" && rawSql[i + 1] === "*") {
          depth += 1
          i += 2
        } else if (rawSql[i] === "*" && rawSql[i + 1] === "/") {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
      if (depth > 0) {
        return { ok: false, error: "Unclosed /* block comment */ in SQL query." }
      }
      continue
    }

    // Anything non-comment after a semicolon means multiple statements.
    if (statementTerminatorPos !== -1) {
      return {
        ok: false,
        error: "Multiple SQL statements are not allowed. Run one statement at a time.",
      }
    }

    // Semicolon terminator
    if (ch === ";") {
      statementTerminatorPos = i
      i += 1
      continue
    }

    // Single-quoted string literal ('...' or E'...')
    const isEscapedString =
      (ch === "E" || ch === "e") && rawSql[i + 1] === "'"
    if (ch === "'" || isEscapedString) {
      i += isEscapedString ? 2 : 1
      let closed = false
      while (i < len) {
        if (isEscapedString && rawSql[i] === "\\" && i + 1 < len) {
          i += 2
          continue
        }
        if (rawSql[i] === "'") {
          if (rawSql[i + 1] === "'") {
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        i += 1
      }
      if (!closed) {
        return { ok: false, error: "Unclosed string literal in SQL query." }
      }
      tokens.push("__STR__")
      continue
    }

    // Double-quoted identifier
    if (ch === '"') {
      i += 1
      let ident = ""
      let closed = false
      while (i < len) {
        if (rawSql[i] === '"') {
          if (rawSql[i + 1] === '"') {
            ident += '"'
            i += 2
            continue
          }
          i += 1
          closed = true
          break
        }
        ident += rawSql[i]
        i += 1
      }
      if (!closed) {
        return { ok: false, error: "Unclosed quoted identifier in SQL query." }
      }
      tokens.push(ident.toUpperCase())
      continue
    }

    // Dollar-quoted string ($tag$...$tag$)
    if (ch === "$") {
      const rest = rawSql.slice(i)
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(rest)
      if (tagMatch) {
        const tag = tagMatch[0]
        const endIdx = rawSql.indexOf(tag, i + tag.length)
        if (endIdx === -1) {
          return { ok: false, error: `Unclosed dollar-quoted string (${tag}) in SQL query.` }
        }
        i = endIdx + tag.length
        tokens.push("__STR__")
        continue
      }
    }

    // Word / keyword / unquoted identifier
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1
      while (end < len && /[A-Za-z0-9_$]/.test(rawSql[end])) end += 1
      tokens.push(rawSql.slice(i, end).toUpperCase())
      i = end
      continue
    }

    // Numbers or punctuation
    if (/[0-9]/.test(ch)) {
      let end = i + 1
      while (end < len && /[0-9.]/.test(rawSql[end])) end += 1
      tokens.push("__NUM__")
      i = end
      continue
    }

    tokens.push(ch)
    i += 1
  }

  if (tokens.length === 0) {
    return { ok: false, error: "SQL query is empty." }
  }

  const trimmedSql = (
    statementTerminatorPos !== -1
      ? rawSql.slice(0, statementTerminatorPos)
      : rawSql
  ).trim()
  if (!trimmedSql) {
    return { ok: false, error: "SQL query is empty." }
  }

  const firstVerb = tokens[0]
  if (TRANSACTION_CONTROL_VERBS.has(firstVerb)) {
    return {
      ok: false,
      error: `Standalone ${firstVerb} statements are blocked because SQL execution runs inside a managed transaction.`,
    }
  }

  // Always block catastrophic cluster/role/security/COPY statements regardless of mode.
  if (firstVerb === "GRANT" || firstVerb === "REVOKE" || firstVerb === "COPY") {
    return {
      ok: false,
      error: `${firstVerb} statements are not permitted in Platform Admin SQL Console.`,
    }
  }
  if (firstVerb === "CREATE" || firstVerb === "ALTER" || firstVerb === "DROP") {
    const noun = tokens[1]
    const thirdNoun = tokens[2]
    if (
      FORBIDDEN_TARGET_NOUNS.has(noun) ||
      ((noun === "IF" || noun === "ROW") && FORBIDDEN_TARGET_NOUNS.has(thirdNoun))
    ) {
      return {
        ok: false,
        error: `${firstVerb} ${noun} is blocked in Platform Admin SQL Console.`,
      }
    }
  }

  const containsWriteKeyword = tokens.some((tok) => WRITE_OR_DDL_KEYWORDS.has(tok))
  const isReadStart = READ_ONLY_START_VERBS.has(firstVerb)
  const isWriteIntent = !isReadStart || containsWriteKeyword

  // Audit log is strictly append-only — forbid mutating or dropping it in all modes.
  if (isWriteIntent && tokens.some((tok) => tok === "AUDIT_LOG")) {
    return {
      ok: false,
      error: "Modifying or deleting rows in audit_log is strictly forbidden.",
    }
  }

  if (!allowWrite && isWriteIntent) {
    return {
      ok: false,
      error:
        "Read-only mode allows SELECT / WITH / SHOW / EXPLAIN / VALUES queries only. Enable Guarded Write Mode to run data modifications.",
    }
  }

  return { ok: true, sql: trimmedSql, isWriteIntent }
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`
}

export async function getDatabaseOverview(): Promise<DatabaseOverview> {
  const client = getPlatformAdminSql()
  const [
    versionRows,
    sizeRows,
    connRows,
    maxConnRows,
    hitRows,
    activeQueryRows,
    migrationRows,
  ] = await Promise.all([
    client<{ version: string; db_name: string }[]>`
      SELECT version() AS version, current_database() AS db_name
    `,
    client<{ size_bytes: string | number }[]>`
      SELECT pg_database_size(current_database())::bigint AS size_bytes
    `,
    client<{ state: string | null; count: number }[]>`
      SELECT COALESCE(state, 'background') AS state, count(*)::int AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
      GROUP BY 1
    `,
    client<{ max_connections: string }[]>`
      SELECT current_setting('max_connections') AS max_connections
    `,
    client<{ ratio: string | null }[]>`
      SELECT CASE
        WHEN (blks_hit + blks_read) > 0
          THEN ROUND((blks_hit::numeric * 100) / (blks_hit + blks_read), 2)::text
        ELSE NULL
      END AS ratio
      FROM pg_stat_database
      WHERE datname = current_database()
    `,
    client<
      {
        pid: number
        username: string | null
        database_name: string | null
        state: string | null
        wait_event_type: string | null
        wait_event: string | null
        duration_ms: number | null
        query: string | null
        application_name: string | null
      }[]
    >`
      SELECT
        pid,
        COALESCE(usename, '') AS username,
        COALESCE(datname, '') AS database_name,
        COALESCE(state, 'unknown') AS state,
        wait_event_type,
        wait_event,
        COALESCE(EXTRACT(EPOCH FROM (now() - COALESCE(query_start, backend_start))) * 1000, 0)::int AS duration_ms,
        LEFT(COALESCE(query, ''), 500) AS query,
        application_name
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND state IS NOT NULL
      ORDER BY CASE WHEN state = 'active' THEN 0 ELSE 1 END, query_start ASC NULLS LAST
      LIMIT 40
    `,
    client<{ id: number | string | bigint; hash: string; created_at: string | number | bigint | null }[]>`
      SELECT id, hash, created_at
      FROM drizzle.__drizzle_migrations
      ORDER BY id DESC
      LIMIT 30
    `.catch(() => []),
  ])

  let activeConnections = 0
  let idleConnections = 0
  let idleInTransactionConnections = 0
  let totalConnections = 0
  for (const row of connRows) {
    const count = Number(row.count ?? 0)
    totalConnections += count
    if (row.state === "active") activeConnections += count
    else if (row.state === "idle") idleConnections += count
    else if (row.state?.startsWith("idle in transaction")) {
      idleInTransactionConnections += count
    }
  }

  const activeQueries: DatabaseActiveQueryRow[] = activeQueryRows.map((row) => ({
    pid: Number(row.pid),
    username: row.username ?? "",
    databaseName: row.database_name ?? "",
    state: row.state ?? "unknown",
    waitEventType: row.wait_event_type ?? null,
    waitEvent: row.wait_event ?? null,
    durationMs: Number(row.duration_ms ?? 0),
    query: row.query ?? "",
    applicationName: row.application_name ?? null,
  }))

  const migrations: DatabaseMigrationRow[] = migrationRows.map((row) => {
    const createdMs = Number(row.created_at)
    return {
      id: typeof row.id === "bigint" ? row.id.toString() : row.id,
      hash: row.hash,
      createdAt: Number.isFinite(createdMs) && createdMs > 0
        ? new Date(createdMs).toISOString()
        : null,
    }
  })

  return {
    version: versionRows[0]?.version ?? "PostgreSQL",
    databaseName: versionRows[0]?.db_name ?? "crm",
    sizeBytes: Number(sizeRows[0]?.size_bytes ?? 0),
    maxConnections: Number(maxConnRows[0]?.max_connections ?? 100),
    activeConnections,
    idleConnections,
    idleInTransactionConnections,
    totalConnections,
    cacheHitRatio: hitRows[0]?.ratio != null ? Number(hitRows[0].ratio) : null,
    activeQueries,
    migrations,
  }
}

export async function cancelDatabaseQuery(
  actorUserId: string,
  pid: number
): Promise<{ cancelled: boolean }> {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("Invalid PostgreSQL backend PID.")
  }
  const client = getPlatformAdminSql()
  const [self] = await client<{ self_pid: number }[]>`SELECT pg_backend_pid() AS self_pid`
  if (self?.self_pid === pid) {
    throw new Error("Cannot cancel the active Platform Admin connection.")
  }
  const [res] = await client<{ cancelled: boolean }[]>`
    SELECT pg_cancel_backend(${pid}) AS cancelled
  `
  const cancelled = Boolean(res?.cancelled)
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.db_cancel_query",
    entityType: "database_backend",
    entityId: String(pid),
    outcome: "success",
    metadata: { pid, cancelled },
  })
  return { cancelled }
}

export async function listDatabaseTables(): Promise<DatabaseTableSummary[]> {
  const client = getPlatformAdminSql()
  const rows = await client<
    {
      table_name: string
      estimated_rows: string | number
      dead_tuples: string | number
      total_bytes: string | number
      table_bytes: string | number
      index_bytes: string | number
      rls_enabled: boolean
      rls_forced: boolean
      last_vacuum: Date | null
      last_analyze: Date | null
    }[]
  >`
    SELECT
      c.relname AS table_name,
      GREATEST(COALESCE(s.n_live_tup, c.reltuples::bigint), 0)::bigint AS estimated_rows,
      COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples,
      pg_total_relation_size(c.oid)::bigint AS total_bytes,
      pg_table_size(c.oid)::bigint AS table_bytes,
      pg_indexes_size(c.oid)::bigint AS index_bytes,
      c.relrowsecurity AS rls_enabled,
      c.relforcerowsecurity AS rls_forced,
      COALESCE(s.last_vacuum, s.last_autovacuum) AS last_vacuum,
      COALESCE(s.last_analyze, s.last_autoanalyze) AS last_analyze
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname ASC
  `
  return rows.map((r) => ({
    tableName: r.table_name,
    estimatedRows: Number(r.estimated_rows ?? 0),
    deadTuples: Number(r.dead_tuples ?? 0),
    totalBytes: Number(r.total_bytes ?? 0),
    tableBytes: Number(r.table_bytes ?? 0),
    indexBytes: Number(r.index_bytes ?? 0),
    rlsEnabled: Boolean(r.rls_enabled),
    rlsForced: Boolean(r.rls_forced),
    lastVacuum: r.last_vacuum ? new Date(r.last_vacuum).toISOString() : null,
    lastAnalyze: r.last_analyze ? new Date(r.last_analyze).toISOString() : null,
  }))
}

export async function inspectDatabaseTable(
  tableName: string,
  options?: {
    page?: number
    pageSize?: number
    search?: string | null
    sortColumn?: string | null
    sortDir?: "asc" | "desc"
  }
): Promise<DatabaseTableInspectResult> {
  const client = getPlatformAdminSql()
  const [tableExists] = await client<{ tablename: string }[]>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public' AND tablename = ${tableName}
    LIMIT 1
  `
  if (!tableExists) {
    throw new Error(`Table "${tableName}" does not exist in schema public.`)
  }

  const page = Math.max(1, Math.trunc(options?.page ?? 1))
  const pageSize = Math.min(100, Math.max(10, Math.trunc(options?.pageSize ?? 25)))
  const offset = (page - 1) * pageSize
  const search = options?.search?.trim() ?? ""

  const [colRows, idxRows, estRows] = await Promise.all([
    client<
      {
        column_name: string
        data_type: string
        is_nullable: string
        column_default: string | null
      }[]
    >`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${tableName}
      ORDER BY ordinal_position ASC
    `,
    client<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = ${tableName}
      ORDER BY indexname ASC
    `,
    client<{ est: string | number }[]>`
      SELECT GREATEST(c.reltuples::bigint, 0) AS est
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ${tableName}
      LIMIT 1
    `,
  ])

  const columns: DatabaseTableColumn[] = colRows.map((c) => ({
    columnName: c.column_name,
    dataType: c.data_type,
    isNullable: c.is_nullable === "YES",
    columnDefault: c.column_default,
    redacted: REDACTED_TABLE_COLUMNS.has(`${tableName}.${c.column_name}`),
  }))
  const indexes: DatabaseTableIndex[] = idxRows.map((idx) => ({
    indexName: idx.indexname,
    indexDef: idx.indexdef,
  }))

  const validColSet = new Set(columns.map((c) => c.columnName))
  const defaultOrderCol =
    ["created_at", "updated_at", "id"].find((name) => validColSet.has(name)) ??
    columns[0]?.columnName ??
    null
  const sortColumn =
    options?.sortColumn && validColSet.has(options.sortColumn)
      ? options.sortColumn
      : defaultOrderCol
  const sortDir = options?.sortDir === "asc" ? "ASC" : "DESC"
  const orderClause = sortColumn ? `ORDER BY ${quoteIdent(sortColumn)} ${sortDir} NULLS LAST` : ""

  const searchableCols = columns
    .filter((c) => !c.redacted)
    .slice(0, 12)
    .map((c) => c.columnName)

  const whereParts: string[] = []
  const params: string[] = []
  if (search && searchableCols.length > 0) {
    params.push(`%${search}%`)
    const orExpr = searchableCols
      .map((col) => `COALESCE(${quoteIdent(col)}::text, '') ILIKE $1`)
      .join(" OR ")
    whereParts.push(`(${orExpr})`)
  }
  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : ""
  const quotedTable = `"public".${quoteIdent(tableName)}`
  const estimatedCount = Number(estRows[0]?.est ?? 0)
  const useEstimateOnly = !search && estimatedCount > 100_000

  const result = await client.begin(async (tx) => {
    await tx.unsafe("SET TRANSACTION READ ONLY")
    await tx.unsafe("SET LOCAL statement_timeout = '8000'")

    let totalCount = estimatedCount
    let totalIsEstimate = true
    if (!useEstimateOnly) {
      const countRows = await tx.unsafe<{ cnt: number }[]>(
        `SELECT count(*)::int AS cnt FROM ${quotedTable} ${whereClause}`,
        params
      )
      totalCount = Number(countRows[0]?.cnt ?? 0)
      totalIsEstimate = false
    }

    const rowData = await tx.unsafe<Record<string, unknown>[]>(
      `SELECT * FROM ${quotedTable} ${whereClause} ${orderClause} LIMIT ${pageSize} OFFSET ${offset}`,
      params
    )
    return {
      totalCount,
      totalIsEstimate,
      rows: Array.from(rowData).map((r) => redactTableRow(tableName, r)),
    }
  })

  return {
    tableName,
    columns,
    indexes,
    totalCount: result.totalCount,
    totalIsEstimate: result.totalIsEstimate,
    page,
    pageSize,
    rows: result.rows,
  }
}

export async function executeAdminSql(
  actorUserId: string,
  input: {
    sqlText: string
    allowWrite?: boolean
    writeConfirmation?: string
  }
): Promise<AdminSqlExecutionResult> {
  const allowWrite = Boolean(input.allowWrite)
  const validated = validateAdminSql(input.sqlText, allowWrite)
  if (!validated.ok) {
    await writePlatformAudit({
      actorUserId,
      action: allowWrite ? "platform_admin.sql_write" : "platform_admin.sql_query",
      entityType: "database",
      entityId: "sql_console",
      outcome: "denied",
      metadata: {
        mode: allowWrite ? "guarded_write" : "read_only",
        error: validated.error,
        sqlPreview: String(input.sqlText ?? "").slice(0, 500),
      },
    })
    throw new Error(validated.error)
  }

  if (allowWrite && input.writeConfirmation?.trim() !== "EXECUTE WRITE") {
    throw new Error('Type "EXECUTE WRITE" to confirm running a write SQL statement.')
  }

  const client = getPlatformAdminSql()
  const startedAt = Date.now()
  const mode = allowWrite ? "guarded_write" : "read_only"

  try {
    const execResult = await client.begin(async (tx) => {
      if (!allowWrite) {
        await tx.unsafe("SET TRANSACTION READ ONLY")
      }
      await tx.unsafe("SET LOCAL statement_timeout = '10000'")
      const res = await tx.unsafe(validated.sql)
      const allRows = Array.from(res) as Array<Record<string, unknown>>
      const truncated = allRows.length > 500
      const sliced = truncated ? allRows.slice(0, 500) : allRows
      const serializedRows = sliced.map((r) => {
        const mapped: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(r)) {
          mapped[k] = serializeSqlValue(v)
        }
        return mapped
      })
      const columns =
        res.columns?.map((c) => c.name) ??
        (serializedRows[0] ? Object.keys(serializedRows[0]) : [])

      return {
        columns,
        rows: serializedRows,
        rowCount: serializedRows.length,
        affectedRows: typeof res.count === "number" ? res.count : null,
        truncated,
      }
    })

    const durationMs = Date.now() - startedAt
    await writePlatformAudit({
      actorUserId,
      action: allowWrite ? "platform_admin.sql_write" : "platform_admin.sql_query",
      entityType: "database",
      entityId: "sql_console",
      outcome: "success",
      metadata: {
        mode,
        durationMs,
        rowCount: execResult.rowCount,
        affectedRows: execResult.affectedRows,
        sqlText: validated.sql.slice(0, 1000),
      },
    })

    return {
      mode,
      ...execResult,
      durationMs,
    }
  } catch (error) {
    const durationMs = Date.now() - startedAt
    const message = error instanceof Error ? error.message : "SQL execution failed."
    await writePlatformAudit({
      actorUserId,
      action: allowWrite ? "platform_admin.sql_write" : "platform_admin.sql_query",
      entityType: "database",
      entityId: "sql_console",
      outcome: "error",
      metadata: {
        mode,
        durationMs,
        error: message.slice(0, 400),
        sqlText: validated.sql.slice(0, 1000),
      },
    })
    throw new Error(message)
  }
}

export async function listPlatformAuditLog(options?: {
  scope?: "all" | "global" | "tenant"
  tenantId?: string | null
  outcome?: "all" | "success" | "denied" | "error"
  search?: string | null
  limit?: number
  offset?: number
}): Promise<PlatformAuditLogResult> {
  const client = getPlatformAdminSql()
  const scope = options?.scope ?? "all"
  const tenantId = options?.tenantId?.trim() || null
  const outcome = options?.outcome && options.outcome !== "all" ? options.outcome : null
  const search = options?.search?.trim() || null
  const limit = Math.min(100, Math.max(10, Math.trunc(options?.limit ?? 40)))
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0))

  const conditions: string[] = []
  const params: Array<string | number> = []

  if (scope === "global") {
    conditions.push("a.tenant_id IS NULL")
  } else if (scope === "tenant") {
    if (tenantId) {
      params.push(tenantId)
      conditions.push(`a.tenant_id = $${params.length}`)
    } else {
      conditions.push("a.tenant_id IS NOT NULL")
    }
  } else if (tenantId) {
    params.push(tenantId)
    conditions.push(`a.tenant_id = $${params.length}`)
  }

  if (outcome) {
    params.push(outcome)
    conditions.push(`a.outcome = $${params.length}`)
  }

  if (search) {
    params.push(`%${search}%`)
    const idx = params.length
    conditions.push(
      `(a.action ILIKE $${idx} OR a.entity_type ILIKE $${idx} OR a.entity_id ILIKE $${idx} OR COALESCE(u.email, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx} OR COALESCE(a.source, '') ILIKE $${idx})`
    )
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""

  const [countRows, rows] = await Promise.all([
    client.unsafe<{ cnt: number }[]>(
      `SELECT count(*)::int AS cnt
       FROM public.audit_log a
       LEFT JOIN public.organization o ON o.id = a.tenant_id
       LEFT JOIN public."user" u ON u.id = a.actor_user_id
       ${whereClause}`,
      params
    ),
    client.unsafe<
      {
        id: string
        tenant_id: string | null
        tenant_name: string | null
        actor_user_id: string | null
        actor_email: string | null
        action: string
        entity_type: string
        entity_id: string
        outcome: "success" | "denied" | "error"
        source: string
        ip: string | null
        before: unknown
        after: unknown
        metadata: unknown
        created_at: Date
      }[]
    >(
      `SELECT
         a.id,
         a.tenant_id,
         o.name AS tenant_name,
         a.actor_user_id,
         u.email AS actor_email,
         a.action,
         a.entity_type,
         a.entity_id,
         a.outcome,
         a.source,
         a.ip,
         a.before,
         a.after,
         a.metadata,
         a.created_at
       FROM public.audit_log a
       LEFT JOIN public.organization o ON o.id = a.tenant_id
       LEFT JOIN public."user" u ON u.id = a.actor_user_id
       ${whereClause}
       ORDER BY a.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    ),
  ])

  const formatted: PlatformAuditLogRow[] = Array.from(rows).map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    outcome: row.outcome,
    source: row.source,
    ip: row.ip,
    before: serializeSqlValue(row.before),
    after: serializeSqlValue(row.after),
    metadata: serializeSqlValue(row.metadata),
    createdAt: new Date(row.created_at).toISOString(),
  }))

  return {
    rows: formatted,
    totalCount: Number(countRows[0]?.cnt ?? 0),
  }
}

export async function getDatabaseMaintenanceStats(
  sqlClient?: AdminSqlClient
): Promise<DatabaseMaintenanceSnapshot> {
  const client = sqlClient ?? getPlatformAdminSql()
  const [tableRows, unusedIndexRows] = await Promise.all([
    client<{
      table_name: string
      live_tuples: string | number
      dead_tuples: string | number
      dead_ratio_pct: string | number
      total_bytes: string | number
      table_bytes: string | number
      index_bytes: string | number
      seq_scans: string | number
      idx_scans: string | number
      last_vacuum: Date | null
      last_analyze: Date | null
    }[]>`
      SELECT
        c.relname AS table_name,
        GREATEST(COALESCE(s.n_live_tup, c.reltuples::bigint), 0)::bigint AS live_tuples,
        COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples,
        ROUND(
          (COALESCE(s.n_dead_tup, 0)::numeric * 100.0) /
          GREATEST(GREATEST(COALESCE(s.n_live_tup, c.reltuples::bigint), 0) + COALESCE(s.n_dead_tup, 0), 1),
          1
        )::text AS dead_ratio_pct,
        pg_total_relation_size(c.oid)::bigint AS total_bytes,
        pg_table_size(c.oid)::bigint AS table_bytes,
        pg_indexes_size(c.oid)::bigint AS index_bytes,
        COALESCE(s.seq_scan, 0)::bigint AS seq_scans,
        COALESCE(s.idx_scan, 0)::bigint AS idx_scans,
        COALESCE(s.last_vacuum, s.last_autovacuum) AS last_vacuum,
        COALESCE(s.last_analyze, s.last_autoanalyze) AS last_analyze
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY COALESCE(s.n_dead_tup, 0) DESC, pg_total_relation_size(c.oid) DESC
    `,
    client<{
      index_name: string
      table_name: string
      index_bytes: string | number
      idx_scans: string | number
    }[]>`
      SELECT
        s.indexrelname AS index_name,
        s.relname AS table_name,
        pg_relation_size(s.indexrelid)::bigint AS index_bytes,
        COALESCE(s.idx_scan, 0)::bigint AS idx_scans
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
      WHERE s.schemaname = 'public'
        AND NOT i.indisprimary
        AND NOT i.indisunique
        AND COALESCE(s.idx_scan, 0) = 0
      ORDER BY pg_relation_size(s.indexrelid) DESC, s.indexrelname ASC
      LIMIT 50
    `,
  ])

  const tables: DatabaseMaintenanceTableRow[] = Array.from(tableRows).map((row) => ({
    tableName: row.table_name,
    liveTuples: Number(row.live_tuples ?? 0),
    deadTuples: Number(row.dead_tuples ?? 0),
    deadRatioPct: Number(row.dead_ratio_pct ?? 0),
    totalBytes: Number(row.total_bytes ?? 0),
    tableBytes: Number(row.table_bytes ?? 0),
    indexBytes: Number(row.index_bytes ?? 0),
    seqScans: Number(row.seq_scans ?? 0),
    idxScans: Number(row.idx_scans ?? 0),
    lastVacuum: row.last_vacuum ? new Date(row.last_vacuum).toISOString() : null,
    lastAnalyze: row.last_analyze ? new Date(row.last_analyze).toISOString() : null,
  }))

  const unusedIndexes: DatabaseUnusedIndexRow[] = Array.from(unusedIndexRows).map(
    (row) => ({
      indexName: row.index_name,
      tableName: row.table_name,
      indexBytes: Number(row.index_bytes ?? 0),
      idxScans: Number(row.idx_scans ?? 0),
    })
  )

  return { tables, unusedIndexes }
}

export async function runDatabaseMaintenance(
  actorUserId: string,
  input: {
    action: "vacuum_analyze" | "analyze" | "reindex_table"
    tableName?: string | null
  },
  options?: { sqlClient?: AdminSqlClient }
): Promise<DatabaseMaintenanceResult> {
  const validActions = new Set(["vacuum_analyze", "analyze", "reindex_table"])
  if (!validActions.has(input.action)) {
    throw new Error(`Unsupported maintenance action "${input.action}".`)
  }
  const cleanTable = input.tableName?.trim() || null
  if (input.action === "reindex_table" && !cleanTable) {
    throw new Error("Select a specific table for concurrent reindexing.")
  }
  if (cleanTable && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanTable)) {
    throw new Error(`Invalid table name "${cleanTable}".`)
  }

  const client = options?.sqlClient ?? getPlatformAdminSql()
  if (cleanTable) {
    const [existsRow] = await client<{ tablename: string }[]>`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public' AND tablename = ${cleanTable}
      LIMIT 1
    `
    if (!existsRow) {
      throw new Error(`Table "${cleanTable}" does not exist in schema public.`)
    }
  }

  const quotedTarget = cleanTable ? `"public".${quoteIdent(cleanTable)}` : ""
  const sqlCommand =
    input.action === "vacuum_analyze"
      ? quotedTarget
        ? `VACUUM (ANALYZE) ${quotedTarget}`
        : "VACUUM (ANALYZE)"
      : input.action === "analyze"
        ? quotedTarget
          ? `ANALYZE ${quotedTarget}`
          : "ANALYZE"
        : `REINDEX TABLE CONCURRENTLY ${quotedTarget}`

  const startedAt = Date.now()
  try {
    // Must execute outside any BEGIN/COMMIT block (VACUUM / REINDEX CONCURRENTLY cannot run inside a transaction).
    await client.unsafe(sqlCommand)
    const durationMs = Date.now() - startedAt
    await writePlatformAudit({
      actorUserId,
      action: "platform_admin.db_maintenance",
      entityType: "database",
      entityId: cleanTable ?? "all_tables",
      outcome: "success",
      metadata: {
        maintenanceAction: input.action,
        tableName: cleanTable,
        durationMs,
      },
    })
    return {
      action: input.action,
      tableName: cleanTable,
      durationMs,
    }
  } catch (error) {
    const durationMs = Date.now() - startedAt
    const message =
      error instanceof Error ? error.message : "Database maintenance failed."
    await writePlatformAudit({
      actorUserId,
      action: "platform_admin.db_maintenance",
      entityType: "database",
      entityId: cleanTable ?? "all_tables",
      outcome: "error",
      metadata: {
        maintenanceAction: input.action,
        tableName: cleanTable,
        durationMs,
        error: message.slice(0, 400),
      },
    })
    throw new Error(message)
  }
}
