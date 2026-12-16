// Pure shared types for Platform Admin panels — safe to import in client & server modules.

import type { AlertSeverity, OperatorAlertRow } from "./operator-alerts-types"

export type BackupOperationState =
  | "idle"
  | "running_backup"
  | "running_restore_test"
  | "running_prune"

export type BackupArchiveRow = {
  filename: string
  sizeBytes: number
  createdAt: string
  sha256Expected: string | null
  hasChecksumFile: boolean
  isLatest: boolean
}

export type BackupStatusSnapshot = {
  backupDir: string | null
  mounted: boolean
  writable: boolean
  health: "healthy" | "stale" | "error" | "unmounted" | "pending"
  result: string | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastRestoreTestAt: string | null
  latestArtifact: string | null
  latestSha256: string | null
  failureReason: string | null
  remoteVerified: boolean
  operation: {
    state: BackupOperationState
    startedAt: string | null
    updatedAt: string | null
    target: string | null
    message: string | null
  }
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  totalArchiveBytes: number
  archives: BackupArchiveRow[]
  errorMessage: string | null
}

export type BackupVerifyResult = {
  filename: string
  expectedSha256: string | null
  actualSha256: string
  matched: boolean
  durationMs: number
}

export type OperatorAlertQueryResult = {
  rows: OperatorAlertRow[]
  totalCount: number
  unresolvedCount: number
  sources: string[]
}

export type OperatorAlertFilterInput = {
  severity?: AlertSeverity | null
  source?: string | null
  tenantId?: string | null
  search?: string | null
}

export type DatabaseActiveQueryRow = {
  pid: number
  username: string
  databaseName: string
  state: string
  waitEventType: string | null
  waitEvent: string | null
  durationMs: number
  query: string
  applicationName: string | null
}

export type DatabaseMigrationRow = {
  id: number | string
  hash: string
  createdAt: string | null
}

export type DatabaseOverview = {
  version: string
  databaseName: string
  sizeBytes: number
  maxConnections: number
  activeConnections: number
  idleConnections: number
  idleInTransactionConnections: number
  totalConnections: number
  cacheHitRatio: number | null
  activeQueries: DatabaseActiveQueryRow[]
  migrations: DatabaseMigrationRow[]
}

export type DatabaseTableSummary = {
  tableName: string
  estimatedRows: number
  deadTuples: number
  totalBytes: number
  tableBytes: number
  indexBytes: number
  rlsEnabled: boolean
  rlsForced: boolean
  lastVacuum: string | null
  lastAnalyze: string | null
}

export type DatabaseTableColumn = {
  columnName: string
  dataType: string
  isNullable: boolean
  columnDefault: string | null
  redacted: boolean
}

export type DatabaseTableIndex = {
  indexName: string
  indexDef: string
}

export type DatabaseTableInspectResult = {
  tableName: string
  columns: DatabaseTableColumn[]
  indexes: DatabaseTableIndex[]
  totalCount: number
  totalIsEstimate: boolean
  page: number
  pageSize: number
  rows: Array<Record<string, unknown>>
}

export type AdminSqlExecutionResult = {
  mode: "read_only" | "guarded_write"
  columns: string[]
  rows: Array<Record<string, unknown>>
  rowCount: number
  affectedRows: number | null
  truncated: boolean
  durationMs: number
}

export type PlatformAuditLogRow = {
  id: string
  tenantId: string | null
  tenantName: string | null
  actorUserId: string | null
  actorEmail: string | null
  action: string
  entityType: string
  entityId: string
  outcome: "success" | "denied" | "error"
  source: string
  ip: string | null
  before: unknown
  after: unknown
  metadata: unknown
  createdAt: string
}

export type PlatformAuditLogResult = {
  rows: PlatformAuditLogRow[]
  totalCount: number
}

export type PlatformUserSessionRow = {
  id: string
  ipAddress: string | null
  userAgent: string | null
  activeOrganizationId: string | null
  activeOrganizationName: string | null
  createdAt: string
  expiresAt: string
}

export type PlatformRateLimitRow = {
  id: string
  key: string
  count: number
  lastRequestAt: string
}
