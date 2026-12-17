import "server-only"

import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { constants as fsConstants } from "node:fs"
import * as fs from "node:fs/promises"
import * as path from "node:path"

import { getDeploymentSettings } from "@/lib/deployment-control"
import { env } from "@/lib/env"
import { writePlatformAudit } from "./platform-admin-db"
import type {
  BackupArchiveInspection,
  BackupArchiveRow,
  BackupOperationState,
  BackupStatusSnapshot,
  BackupVerifyResult,
} from "./platform-admin-types"

export const BACKUP_FILENAME_RE = /^crm-\d{8}T\d{6}Z\.tar$/

const VALID_OP_STATES = new Set<BackupOperationState>([
  "idle",
  "running_backup",
  "running_restore_test",
  "running_prune",
  "running_restore",
])

function resolveBackupRoot(overrideDir?: string): string | null {
  const configured = (overrideDir ?? env.BACKUP_DIR ?? "").trim()
  return configured ? path.resolve(configured) : null
}

function requireBackupRoot(overrideDir?: string): string {
  const root = resolveBackupRoot(overrideDir)
  if (!root) {
    throw new Error("BACKUP_DIR is not configured on this server instance.")
  }
  return root
}

export function parseKeyValueEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue
    const eqIndex = line.indexOf("=")
    if (eqIndex <= 0) continue
    const key = line.slice(0, eqIndex).trim()
    const value = line.slice(eqIndex + 1).trim()
    result[key] = value
  }
  return result
}

function epochToIso(raw?: string): string | null {
  if (!raw) return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0) return null
  return new Date(num * 1000).toISOString()
}

export function assertValidBackupFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim()
  if (
    !trimmed ||
    trimmed !== path.basename(trimmed) ||
    !BACKUP_FILENAME_RE.test(trimmed)
  ) {
    throw new Error(
      'Invalid backup filename. Expected format "crm-YYYYMMDDTHHMMSSZ.tar".'
    )
  }
  return trimmed
}

function resolveSafeArchivePaths(
  backupRoot: string,
  rawFilename: string
): {
  filename: string
  plaintextDir: string
  archivePath: string
  sha256Path: string
} {
  const filename = assertValidBackupFilename(rawFilename)
  const plaintextDir = path.resolve(backupRoot, "plaintext")
  const archivePath = path.resolve(plaintextDir, filename)
  const sha256Path = path.resolve(plaintextDir, `${filename}.sha256`)
  if (!archivePath.startsWith(`${plaintextDir}${path.sep}`)) {
    throw new Error("Invalid backup archive path.")
  }
  return { filename, plaintextDir, archivePath, sha256Path }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8")
  } catch {
    return null
  }
}

async function readExpectedSha256(sha256Path: string): Promise<string | null> {
  const raw = await readTextIfExists(sha256Path)
  if (!raw) return null
  const token = raw.trim().split(/\s+/)[0] ?? ""
  return /^[0-9a-f]{64}$/i.test(token) ? token.toLowerCase() : null
}

async function writeControlTrigger(
  backupRoot: string,
  triggerName: string,
  payload = ""
): Promise<void> {
  const controlDir = path.join(backupRoot, "control")
  await fs.mkdir(controlDir, { recursive: true, mode: 0o770 })
  await fs.chmod(controlDir, 0o2770).catch(() => {})

  const targetPath = path.join(controlDir, triggerName)
  const tmpPath = path.join(
    controlDir,
    `.${triggerName}.tmp.${process.pid}.${Date.now()}`
  )
  await fs.writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o660 })
  await fs.chmod(tmpPath, 0o660).catch(() => {})
  await fs.rename(tmpPath, targetPath)
}

async function assertNoRunningOperation(backupRoot: string): Promise<void> {
  const opText = await readTextIfExists(path.join(backupRoot, "operation.env"))
  if (opText) {
    const parsed = parseKeyValueEnv(opText)
    const state = (parsed.STATE ?? "idle") as BackupOperationState
    const updatedIso = epochToIso(parsed.UPDATED_AT_EPOCH)
    const ageMs = updatedIso ? Date.now() - Date.parse(updatedIso) : Number.POSITIVE_INFINITY
    if (state !== "idle" && ageMs < 30 * 60 * 1000) {
      throw new Error(
        `A backup operation (${parsed.MESSAGE || state}) is already running.`
      )
    }
  }
  for (const trigger of [
    "trigger-backup",
    "trigger-restore-test",
    "trigger-prune",
    "trigger-restore",
  ]) {
    const exists = await fs
      .access(path.join(backupRoot, "control", trigger))
      .then(() => true)
      .catch(() => false)
    if (exists) {
      throw new Error("A backup control request is already queued.")
    }
  }
}

export async function getBackupStatusSnapshot(
  overrideDir?: string
): Promise<BackupStatusSnapshot> {
  const backupRoot = resolveBackupRoot(overrideDir)
  const emptyOperation = {
    state: "idle" as BackupOperationState,
    startedAt: null,
    updatedAt: null,
    target: null,
    message: null,
  }

  if (!backupRoot) {
    return {
      backupDir: null,
      mounted: false,
      writable: false,
      health: "unmounted",
      result: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastRestoreTestAt: null,
      lastRestoreAt: null,
      lastRestoreArtifact: null,
      latestArtifact: null,
      latestSha256: null,
      failureReason: null,
      remoteVerified: false,
      operation: emptyOperation,
      diskFreeBytes: null,
      diskTotalBytes: null,
      totalArchiveBytes: 0,
      archives: [],
      errorMessage: "BACKUP_DIR is not configured.",
    }
  }

  let mounted = false
  let writable = false
  let errorMessage: string | null = null

  try {
    const stat = await fs.stat(backupRoot)
    mounted = stat.isDirectory()
    if (mounted) {
      writable = await fs
        .access(backupRoot, fsConstants.R_OK | fsConstants.W_OK)
        .then(() => true)
        .catch(() => false)
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : "Cannot access backup directory"
  }

  if (!mounted) {
    return {
      backupDir: backupRoot,
      mounted: false,
      writable: false,
      health: "unmounted",
      result: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastRestoreTestAt: null,
      lastRestoreAt: null,
      lastRestoreArtifact: null,
      latestArtifact: null,
      latestSha256: null,
      failureReason: null,
      remoteVerified: false,
      operation: emptyOperation,
      diskFreeBytes: null,
      diskTotalBytes: null,
      totalArchiveBytes: 0,
      archives: [],
      errorMessage: errorMessage ?? "Backup volume is not mounted.",
    }
  }

  const [statusRaw, opRaw, diskStats] = await Promise.all([
    readTextIfExists(path.join(backupRoot, "status.env")),
    readTextIfExists(path.join(backupRoot, "operation.env")),
    fs.statfs(backupRoot).catch(() => null),
  ])

  const statusEnv = statusRaw ? parseKeyValueEnv(statusRaw) : {}
  const opEnv = opRaw ? parseKeyValueEnv(opRaw) : {}

  const parsedState = VALID_OP_STATES.has(opEnv.STATE as BackupOperationState)
    ? (opEnv.STATE as BackupOperationState)
    : "idle"

  const plaintextDir = path.join(backupRoot, "plaintext")
  const archives: BackupArchiveRow[] = []
  let totalArchiveBytes = 0

  try {
    const entries = await fs.readdir(plaintextDir, { withFileTypes: true })
    const tarNames = entries
      .filter((entry) => entry.isFile() && BACKUP_FILENAME_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a))

    const rows = await Promise.all(
      tarNames.map(async (filename, index) => {
        const archivePath = path.join(plaintextDir, filename)
        const shaPath = path.join(plaintextDir, `${filename}.sha256`)
        const [stat, sha] = await Promise.all([
          fs.stat(archivePath),
          readExpectedSha256(shaPath),
        ])
        totalArchiveBytes += stat.size
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
          sha256Expected: sha,
          hasChecksumFile: sha !== null,
          isLatest: index === 0,
        } satisfies BackupArchiveRow
      })
    )
    archives.push(...rows)
  } catch {
    // Plaintext dir may not exist yet before the first backup completes
  }

  const maxAgeSec = Number(process.env.BACKUP_MAX_AGE_SECONDS || "93600")
  const maxAgeMs =
    Number.isFinite(maxAgeSec) && maxAgeSec > 0 ? maxAgeSec * 1000 : 93_600_000
  const result = statusEnv.RESULT || null
  const lastSuccessAt = epochToIso(statusEnv.LAST_SUCCESS_AT_EPOCH)

  let health: BackupStatusSnapshot["health"] = "pending"
  if (result === "error") {
    health = "error"
  } else if (result === "success" && lastSuccessAt) {
    const ageMs = Date.now() - Date.parse(lastSuccessAt)
    health = ageMs <= maxAgeMs ? "healthy" : "stale"
  }

  const latestArtifactBasename = statusEnv.ARTIFACT
    ? path.basename(statusEnv.ARTIFACT)
    : archives[0]?.filename ?? null

  return {
    backupDir: backupRoot,
    mounted: true,
    writable,
    health,
    result,
    lastAttemptAt: epochToIso(statusEnv.LAST_ATTEMPT_AT_EPOCH),
    lastSuccessAt,
    lastRestoreTestAt: epochToIso(statusEnv.LAST_RESTORE_TEST_AT_EPOCH),
    lastRestoreAt: epochToIso(statusEnv.LAST_RESTORE_AT_EPOCH),
    lastRestoreArtifact: statusEnv.LAST_RESTORE_ARTIFACT || null,
    latestArtifact: latestArtifactBasename,
    latestSha256: statusEnv.SHA256 || null,
    failureReason: statusEnv.FAILURE_REASON || null,
    remoteVerified: statusEnv.REMOTE_VERIFIED === "true",
    operation: {
      state: parsedState,
      startedAt: epochToIso(opEnv.STARTED_AT_EPOCH),
      updatedAt: epochToIso(opEnv.UPDATED_AT_EPOCH),
      target: opEnv.TARGET || null,
      message: opEnv.MESSAGE || null,
    },
    diskFreeBytes: diskStats ? Number(diskStats.bavail) * Number(diskStats.bsize) : null,
    diskTotalBytes: diskStats ? Number(diskStats.blocks) * Number(diskStats.bsize) : null,
    totalArchiveBytes,
    archives,
    errorMessage,
  }
}

export async function triggerBackupNow(
  actorUserId: string,
  overrideDir?: string
): Promise<{ queued: true }> {
  const backupRoot = requireBackupRoot(overrideDir)
  await assertNoRunningOperation(backupRoot)
  await writeControlTrigger(backupRoot, "trigger-backup", `${new Date().toISOString()}\n`)
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_trigger",
    entityType: "backup",
    entityId: "trigger-backup",
    outcome: "success",
  })
  return { queued: true }
}

export async function triggerRestoreTest(
  actorUserId: string,
  filename?: string | null,
  overrideDir?: string
): Promise<{ queued: true; target: string | null }> {
  const backupRoot = requireBackupRoot(overrideDir)
  await assertNoRunningOperation(backupRoot)

  let validTarget: string | null = null
  if (filename?.trim()) {
    const safe = resolveSafeArchivePaths(backupRoot, filename)
    await fs.access(safe.archivePath, fsConstants.R_OK).catch(() => {
      throw new Error(`Backup archive "${safe.filename}" was not found.`)
    })
    validTarget = safe.filename
  }

  await writeControlTrigger(
    backupRoot,
    "trigger-restore-test",
    validTarget ? `${validTarget}\n` : ""
  )
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_restore_test",
    entityType: "backup",
    entityId: validTarget ?? "latest",
    outcome: "success",
    metadata: { filename: validTarget },
  })
  return { queued: true, target: validTarget }
}

export async function triggerBackupPrune(
  actorUserId: string,
  retentionDays: number,
  overrideDir?: string
): Promise<{ queued: true; retentionDays: number }> {
  const backupRoot = requireBackupRoot(overrideDir)
  const days = Math.trunc(retentionDays)
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new Error("Retention days must be a whole number between 1 and 3650.")
  }
  await assertNoRunningOperation(backupRoot)
  await writeControlTrigger(backupRoot, "trigger-prune", `${days}\n`)
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_prune",
    entityType: "backup",
    entityId: "prune",
    outcome: "success",
    metadata: { retentionDays: days },
  })
  return { queued: true, retentionDays: days }
}

export async function verifyBackupChecksum(
  actorUserId: string,
  rawFilename: string,
  overrideDir?: string
): Promise<BackupVerifyResult> {
  const backupRoot = requireBackupRoot(overrideDir)
  const safe = resolveSafeArchivePaths(backupRoot, rawFilename)
  await fs.access(safe.archivePath, fsConstants.R_OK).catch(() => {
    throw new Error(`Backup archive "${safe.filename}" was not found.`)
  })

  const startedAt = Date.now()
  const expectedSha256 = await readExpectedSha256(safe.sha256Path)
  const actualSha256 = await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256")
    const stream = createReadStream(safe.archivePath)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("error", reject)
    stream.on("end", () => resolve(hash.digest("hex")))
  })
  const durationMs = Date.now() - startedAt
  const matched = expectedSha256 !== null && actualSha256 === expectedSha256

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_verify",
    entityType: "backup",
    entityId: safe.filename,
    outcome: "success",
    metadata: { matched, expectedSha256, actualSha256, durationMs },
  })

  return {
    filename: safe.filename,
    expectedSha256,
    actualSha256,
    matched,
    durationMs,
  }
}

export async function deleteBackupArchive(
  actorUserId: string,
  rawFilename: string,
  options?: { allowDeleteLast?: boolean },
  overrideDir?: string
): Promise<{ deleted: string }> {
  const backupRoot = requireBackupRoot(overrideDir)
  const safe = resolveSafeArchivePaths(backupRoot, rawFilename)
  await fs.access(safe.archivePath, fsConstants.F_OK).catch(() => {
    throw new Error(`Backup archive "${safe.filename}" was not found.`)
  })

  const entries = await fs.readdir(safe.plaintextDir, { withFileTypes: true })
  const tarFiles = entries.filter(
    (entry) => entry.isFile() && BACKUP_FILENAME_RE.test(entry.name)
  )
  if (tarFiles.length <= 1 && !options?.allowDeleteLast) {
    throw new Error(
      "Cannot delete the only remaining backup archive without explicit confirmation."
    )
  }

  await fs.unlink(safe.archivePath)
  await fs.unlink(safe.sha256Path).catch(() => {})

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_delete",
    entityType: "backup",
    entityId: safe.filename,
    outcome: "success",
    metadata: { allowDeleteLast: Boolean(options?.allowDeleteLast) },
  })

  return { deleted: safe.filename }
}

export async function resolveBackupDownloadPath(
  rawFilename: string,
  overrideDir?: string
): Promise<{ filename: string; fullPath: string; sizeBytes: number }> {
  const backupRoot = requireBackupRoot(overrideDir)
  const safe = resolveSafeArchivePaths(backupRoot, rawFilename)
  const stat = await fs.stat(safe.archivePath).catch(() => null)
  if (!stat?.isFile()) {
    throw new Error(`Backup archive "${safe.filename}" was not found.`)
  }
  return {
    filename: safe.filename,
    fullPath: safe.archivePath,
    sizeBytes: stat.size,
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256")
    const stream = createReadStream(filePath)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("error", reject)
    stream.on("end", () => resolve(hash.digest("hex")))
  })
}

function parseTarHeaderString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len)
  const nul = slice.indexOf(0)
  return slice.subarray(0, nul >= 0 ? nul : slice.length).toString("utf8")
}

function parseTarHeaderSize(buf: Buffer, start: number, len: number): number {
  const first = buf[start] ?? 0
  // GNU base-256 size encoding when high bit is set
  if ((first & 0x80) !== 0) {
    let size = BigInt(first & 0x7f)
    for (let i = 1; i < len; i++) {
      size = (size << BigInt(8)) | BigInt(buf[start + i] ?? 0)
    }
    return Number(size)
  }
  const raw = parseTarHeaderString(buf, start, len).trim()
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

export async function readTarEntries(
  archivePath: string
): Promise<Array<{ name: string; sizeBytes: number }>> {
  const handle = await fs.open(archivePath, "r")
  try {
    const header = Buffer.alloc(512)
    let offset = 0
    const entries: Array<{ name: string; sizeBytes: number }> = []
    let nextLongName: string | null = null

    for (let i = 0; i < 200; i++) {
      const { bytesRead } = await handle.read(header, 0, 512, offset)
      if (bytesRead < 512) break
      if (header.every((b) => b === 0)) break

      const rawName = parseTarHeaderString(header, 0, 100)
      const prefix = parseTarHeaderString(header, 345, 155)
      const sizeBytes = parseTarHeaderSize(header, 124, 12)
      const typeFlag = String.fromCharCode(header[156] ?? 0)
      offset += 512

      if (typeFlag === "L" && sizeBytes > 0 && sizeBytes <= 4096) {
        const longBuf = Buffer.alloc(sizeBytes)
        await handle.read(longBuf, 0, sizeBytes, offset)
        nextLongName = parseTarHeaderString(longBuf, 0, sizeBytes)
      } else {
        const resolvedName =
          nextLongName ?? (prefix ? `${prefix}/${rawName}` : rawName)
        nextLongName = null
        if (typeFlag !== "5" && resolvedName) {
          entries.push({ name: resolvedName, sizeBytes })
        }
      }

      const paddedData = Math.ceil(sizeBytes / 512) * 512
      offset += paddedData
    }

    return entries
  } finally {
    await handle.close()
  }
}

export async function inspectBackupArchive(
  rawFilename: string,
  options?: { overrideDir?: string; serviceMode?: string }
): Promise<BackupArchiveInspection> {
  const backupRoot = requireBackupRoot(options?.overrideDir)
  const safe = resolveSafeArchivePaths(backupRoot, rawFilename)
  const stat = await fs.stat(safe.archivePath).catch(() => null)
  if (!stat?.isFile()) {
    throw new Error(`Backup archive "${safe.filename}" was not found.`)
  }

  const [expectedSha, actualSha, entries, deploymentSettings] = await Promise.all([
    readExpectedSha256(safe.sha256Path),
    computeFileSha256(safe.archivePath),
    readTarEntries(safe.archivePath),
    options?.serviceMode !== undefined
      ? Promise.resolve(null)
      : getDeploymentSettings().catch(() => null),
  ])

  const entryNames = new Set(entries.map((e) => e.name.replace(/^\.\//, "")))

  return {
    filename: safe.filename,
    sizeBytes: stat.size,
    sha256Expected: expectedSha,
    sha256Actual: actualSha,
    sha256Matched: expectedSha !== null && expectedSha === actualSha,
    entries,
    hasDatabaseDump: entryNames.has("database.dump"),
    hasUploadsTar: entryNames.has("uploads.tar.gz"),
    serviceMode: options?.serviceMode ?? deploymentSettings?.serviceMode ?? "active",
  }
}

export async function triggerLiveBackupRestore(
  actorUserId: string,
  input: {
    filename: string
    mode: "db_only" | "db_and_uploads"
    takeSafetyBackup: boolean
    confirmation: string
  },
  options?: { overrideDir?: string; serviceMode?: string }
): Promise<{
  queued: true
  filename: string
  mode: "db_only" | "db_and_uploads"
  takeSafetyBackup: boolean
}> {
  const backupRoot = requireBackupRoot(options?.overrideDir)
  const safe = resolveSafeArchivePaths(backupRoot, input.filename)
  const expectedPhrase = `RESTORE ${safe.filename}`
  if (input.confirmation.trim() !== expectedPhrase) {
    throw new Error(`Type "${expectedPhrase}" to confirm a live restore.`)
  }

  const currentMode =
    options?.serviceMode ??
    (await getDeploymentSettings().catch(() => null))?.serviceMode ??
    "active"
  if (currentMode !== "maintenance") {
    throw new Error(
      "Switch Service Mode to Maintenance before running a live restore so active user writes do not conflict."
    )
  }

  await assertNoRunningOperation(backupRoot)
  const inspection = await inspectBackupArchive(safe.filename, {
    overrideDir: backupRoot,
    serviceMode: currentMode,
  })
  if (!inspection.sha256Matched) {
    throw new Error(
      `SHA-256 verification failed for ${safe.filename}. Refusing to restore an unverified archive.`
    )
  }
  if (!inspection.hasDatabaseDump) {
    throw new Error(
      `Archive ${safe.filename} does not contain database.dump.`
    )
  }
  if (input.mode === "db_and_uploads" && !inspection.hasUploadsTar) {
    throw new Error(
      `Archive ${safe.filename} does not contain uploads.tar.gz.`
    )
  }

  const payload = [
    `FILENAME=${safe.filename}`,
    `MODE=${input.mode}`,
    `SAFETY=${input.takeSafetyBackup ? "true" : "false"}`,
    "",
  ].join("\n")

  await writeControlTrigger(backupRoot, "trigger-restore", payload)
  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.backup_live_restore",
    entityType: "backup",
    entityId: safe.filename,
    outcome: "success",
    metadata: {
      mode: input.mode,
      takeSafetyBackup: input.takeSafetyBackup,
      sha256: inspection.sha256Actual,
    },
  })

  return {
    queued: true,
    filename: safe.filename,
    mode: input.mode,
    takeSafetyBackup: input.takeSafetyBackup,
  }
}
