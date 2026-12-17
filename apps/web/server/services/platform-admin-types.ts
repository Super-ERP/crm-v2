// Pure shared types for Platform Admin panels — safe to import in client & server modules.

import type { AlertSeverity, OperatorAlertRow } from "./operator-alerts-types"

export type BackupOperationState =
  | "idle"
  | "running_backup"
  | "running_restore_test"
  | "running_prune"
  | "running_restore"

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
  lastRestoreAt: string | null
  lastRestoreArtifact: string | null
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

export type BackupArchiveInspection = {
  filename: string
  sizeBytes: number
  sha256Expected: string | null
  sha256Actual: string
  sha256Matched: boolean
  entries: Array<{ name: string; sizeBytes: number }>
  hasDatabaseDump: boolean
  hasUploadsTar: boolean
  serviceMode: string
}

export type PlatformOrgRoleOption = {
  id: string
  name: string
  isSystem: boolean
  tierLevel: number
}

export type PlatformStorageOrgRow = {
  tenantId: string
  tenantName: string
  trackedFiles: number
  trackedBytes: number
  missingFiles: number
}

export type PlatformStorageOrphanRow = {
  storageKey: string
  sizeBytes: number
  modifiedAt: string
  inGraceWindow: boolean
}

export type PlatformStorageMissingBlobRow = {
  attachmentId: string
  tenantId: string
  tenantName: string
  attachableType: string
  attachableId: string
  fileName: string
  storageKey: string
  byteSize: number
  createdAt: string
}

export type PlatformStorageTrackedRow = {
  source: "attachment" | "tenant_logo"
  id: string
  tenantId: string
  tenantName: string
  attachableType: string | null
  fileName: string
  contentType: string | null
  storageKey: string
  dbByteSize: number | null
  diskByteSize: number | null
  existsOnDisk: boolean
  createdAt: string | null
}

export type PlatformStorageSnapshot = {
  storageDir: string
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  totalDiskFiles: number
  totalDiskBytes: number
  referencedFiles: number
  referencedBytes: number
  orphanFilesCount: number
  orphanBytes: number
  recentGraceSkippedCount: number
  missingBlobsCount: number
  byOrganization: PlatformStorageOrgRow[]
  orphans: PlatformStorageOrphanRow[]
  missingBlobs: PlatformStorageMissingBlobRow[]
  trackedFiles: PlatformStorageTrackedRow[]
  trackedTotalCount: number
}

export type DatabaseMaintenanceTableRow = {
  tableName: string
  liveTuples: number
  deadTuples: number
  deadRatioPct: number
  totalBytes: number
  tableBytes: number
  indexBytes: number
  seqScans: number
  idxScans: number
  lastVacuum: string | null
  lastAnalyze: string | null
}

export type DatabaseUnusedIndexRow = {
  indexName: string
  tableName: string
  indexBytes: number
  idxScans: number
}

export type DatabaseMaintenanceSnapshot = {
  tables: DatabaseMaintenanceTableRow[]
  unusedIndexes: DatabaseUnusedIndexRow[]
}

export type DatabaseMaintenanceResult = {
  action: "vacuum_analyze" | "analyze" | "reindex_table"
  tableName: string | null
  durationMs: number
}

export type ContainerServiceName =
  | "web"
  | "db"
  | "gateway"
  | "gotenberg"
  | "backup"
  | "docker-proxy"

export type ContainerInfoRow = {
  service: ContainerServiceName
  id: string | null
  name: string
  image: string
  state: string
  statusText: string
  healthStatus: string | null
  startedAt: string | null
  restartCount: number
  cpuPercent: number | null
  memoryUsageBytes: number | null
  memoryLimitBytes: number | null
  pids: number | null
  restartable: boolean
  critical: boolean
}

export type ContainerLogLine = {
  stream: "stdout" | "stderr" | "system"
  timestamp: string | null
  message: string
}

export type ContainersSnapshot = {
  configured: boolean
  reachable: boolean
  projectName: string | null
  error: string | null
  containers: ContainerInfoRow[]
}
