import "server-only"

import * as fs from "node:fs/promises"
import * as path from "node:path"

import { env } from "@/lib/env"
import {
  getPlatformAdminSql,
  writePlatformAudit,
  type AdminSqlClient,
} from "./platform-admin-db"
import type {
  PlatformStorageMissingBlobRow,
  PlatformStorageOrgRow,
  PlatformStorageOrphanRow,
  PlatformStorageSnapshot,
  PlatformStorageTrackedRow,
} from "./platform-admin-types"

export const ORPHAN_GRACE_MS = 10 * 60 * 1000
const MAX_SCAN_FILES = 50_000
const MAX_TRACKED_ROWS = 150

function resolveStorageRoot(overrideDir?: string): string {
  const raw = (overrideDir ?? env.STORAGE_LOCAL_DIR ?? "./var/uploads").trim()
  return path.resolve(raw || "./var/uploads")
}

export function assertSafeStorageKey(
  rawKey: string,
  storageRoot: string
): { key: string; fullPath: string } {
  const trimmed = rawKey.trim().replaceAll("\\", "/")
  if (
    !trimmed ||
    trimmed.includes("\0") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\")
  ) {
    throw new Error("Invalid storage key.")
  }
  const segments = trimmed.split("/")
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error("Invalid storage key.")
  }
  const rootResolved = path.resolve(storageRoot)
  const fullPath = path.resolve(rootResolved, ...segments)
  const rootPrefix = rootResolved.endsWith(path.sep)
    ? rootResolved
    : `${rootResolved}${path.sep}`
  if (!fullPath.startsWith(rootPrefix)) {
    throw new Error("Storage key escapes upload root.")
  }
  return { key: segments.join("/"), fullPath }
}

export async function scanDiskUploads(
  storageRoot: string
): Promise<Map<string, { sizeBytes: number; mtimeMs: number }>> {
  const found = new Map<string, { sizeBytes: number; mtimeMs: number }>()
  const rootResolved = path.resolve(storageRoot)
  const rootStat = await fs.lstat(rootResolved).catch(() => null)
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return found
  }

  const stack = [rootResolved]
  while (stack.length > 0 && found.size < MAX_SCAN_FILES) {
    const current = stack.pop()!
    const entries = await fs
      .readdir(current, { withFileTypes: true })
      .catch(() => [])
    for (const entry of entries) {
      if (found.size >= MAX_SCAN_FILES) break
      if (entry.isSymbolicLink()) continue
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        const stat = await fs.lstat(fullPath).catch(() => null)
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue
        const rel = path
          .relative(rootResolved, fullPath)
          .split(path.sep)
          .join("/")
        if (!rel || rel.startsWith("..")) continue
        found.set(rel, { sizeBytes: stat.size, mtimeMs: stat.mtimeMs })
      }
    }
  }
  return found
}

type DbAttachmentRow = {
  id: string
  tenant_id: string
  tenant_name: string
  attachable_type: string
  attachable_id: string
  file_name: string
  content_type: string | null
  byte_size: string | number
  storage_key: string
  created_at: Date | string
}

type DbLogoRow = {
  tenant_id: string
  tenant_name: string
  logo_storage_key: string
  logo_content_type: string | null
}

async function loadDbStorageRefs(client: AdminSqlClient): Promise<{
  attachments: DbAttachmentRow[]
  logos: DbLogoRow[]
}> {
  const [attRows, logoRows] = await Promise.all([
    client<DbAttachmentRow[]>`
      SELECT
        a.id::text AS id,
        a.tenant_id,
        COALESCE(o.name, a.tenant_id) AS tenant_name,
        a.attachable_type::text AS attachable_type,
        a.attachable_id::text AS attachable_id,
        a.file_name,
        a.content_type,
        a.byte_size::bigint AS byte_size,
        a.storage_key,
        a.created_at
      FROM public.attachments a
      LEFT JOIN public.organization o ON o.id = a.tenant_id
      ORDER BY a.created_at DESC
    `,
    client<DbLogoRow[]>`
      SELECT
        ts.organization_id AS tenant_id,
        COALESCE(o.name, ts.organization_id) AS tenant_name,
        ts.logo_storage_key,
        ts.logo_content_type
      FROM public.tenant_settings ts
      LEFT JOIN public.organization o ON o.id = ts.organization_id
      WHERE ts.logo_storage_key IS NOT NULL
        AND ts.logo_storage_key <> ''
    `,
  ])
  return {
    attachments: Array.from(attRows),
    logos: Array.from(logoRows),
  }
}

export async function getStorageSnapshot(options?: {
  overrideDir?: string
  search?: string | null
  tenantId?: string | null
  nowMs?: number
  sqlClient?: AdminSqlClient
}): Promise<PlatformStorageSnapshot> {
  const storageRoot = resolveStorageRoot(options?.overrideDir)
  const nowMs = options?.nowMs ?? Date.now()
  const client = options?.sqlClient ?? getPlatformAdminSql()

  const [diskFiles, statfs, dbRefs] = await Promise.all([
    scanDiskUploads(storageRoot),
    fs.statfs(storageRoot).catch(() => null),
    loadDbStorageRefs(client),
  ])

  let totalDiskBytes = 0
  for (const meta of diskFiles.values()) {
    totalDiskBytes += meta.sizeBytes
  }

  const referencedKeys = new Set<string>()
  const matchedDiskKeys = new Set<string>()
  const orgMap = new Map<string, PlatformStorageOrgRow>()
  const missingBlobs: PlatformStorageMissingBlobRow[] = []
  const allTracked: PlatformStorageTrackedRow[] = []

  const getOrgBucket = (tenantId: string, tenantName: string) => {
    const existing = orgMap.get(tenantId)
    if (existing) return existing
    const fresh: PlatformStorageOrgRow = {
      tenantId,
      tenantName,
      trackedFiles: 0,
      trackedBytes: 0,
      missingFiles: 0,
    }
    orgMap.set(tenantId, fresh)
    return fresh
  }

  for (const att of dbRefs.attachments) {
    referencedKeys.add(att.storage_key)
    const disk = diskFiles.get(att.storage_key)
    const existsOnDisk = disk !== undefined
    if (disk) matchedDiskKeys.add(att.storage_key)

    const bucket = getOrgBucket(att.tenant_id, att.tenant_name)
    bucket.trackedFiles += 1
    bucket.trackedBytes += disk?.sizeBytes ?? Number(att.byte_size ?? 0)
    if (!existsOnDisk) {
      bucket.missingFiles += 1
      missingBlobs.push({
        attachmentId: att.id,
        tenantId: att.tenant_id,
        tenantName: att.tenant_name,
        attachableType: att.attachable_type,
        attachableId: att.attachable_id,
        fileName: att.file_name,
        storageKey: att.storage_key,
        byteSize: Number(att.byte_size ?? 0),
        createdAt: new Date(att.created_at).toISOString(),
      })
    }

    allTracked.push({
      source: "attachment",
      id: att.id,
      tenantId: att.tenant_id,
      tenantName: att.tenant_name,
      attachableType: att.attachable_type,
      fileName: att.file_name,
      contentType: att.content_type ?? null,
      storageKey: att.storage_key,
      dbByteSize: Number(att.byte_size ?? 0),
      diskByteSize: disk?.sizeBytes ?? null,
      existsOnDisk,
      createdAt: new Date(att.created_at).toISOString(),
    })
  }

  for (const logo of dbRefs.logos) {
    referencedKeys.add(logo.logo_storage_key)
    const disk = diskFiles.get(logo.logo_storage_key)
    const existsOnDisk = disk !== undefined
    if (disk) matchedDiskKeys.add(logo.logo_storage_key)

    const bucket = getOrgBucket(logo.tenant_id, logo.tenant_name)
    bucket.trackedFiles += 1
    bucket.trackedBytes += disk?.sizeBytes ?? 0
    if (!existsOnDisk) bucket.missingFiles += 1

    allTracked.push({
      source: "tenant_logo",
      id: `logo:${logo.tenant_id}`,
      tenantId: logo.tenant_id,
      tenantName: logo.tenant_name,
      attachableType: "organization_logo",
      fileName: path.basename(logo.logo_storage_key) || "organization-logo",
      contentType: logo.logo_content_type ?? null,
      storageKey: logo.logo_storage_key,
      dbByteSize: null,
      diskByteSize: disk?.sizeBytes ?? null,
      existsOnDisk,
      createdAt: null,
    })
  }

  let referencedBytes = 0
  for (const key of matchedDiskKeys) {
    referencedBytes += diskFiles.get(key)?.sizeBytes ?? 0
  }

  const orphans: PlatformStorageOrphanRow[] = []
  let orphanBytes = 0
  let recentGraceSkippedCount = 0

  for (const [key, meta] of diskFiles.entries()) {
    if (referencedKeys.has(key)) continue
    const inGraceWindow = nowMs - meta.mtimeMs < ORPHAN_GRACE_MS
    if (inGraceWindow) recentGraceSkippedCount += 1
    orphanBytes += meta.sizeBytes
    orphans.push({
      storageKey: key,
      sizeBytes: meta.sizeBytes,
      modifiedAt: new Date(meta.mtimeMs).toISOString(),
      inGraceWindow,
    })
  }
  orphans.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))

  const tenantFilter = options?.tenantId?.trim() || null
  const search = options?.search?.trim().toLowerCase() || ""
  const filteredTracked = allTracked.filter((row) => {
    if (tenantFilter && tenantFilter !== "all" && row.tenantId !== tenantFilter) {
      return false
    }
    if (!search) return true
    return (
      row.fileName.toLowerCase().includes(search) ||
      row.storageKey.toLowerCase().includes(search) ||
      row.tenantName.toLowerCase().includes(search) ||
      (row.attachableType ?? "").toLowerCase().includes(search)
    )
  })

  const byOrganization = Array.from(orgMap.values()).sort(
    (a, b) => b.trackedBytes - a.trackedBytes || b.trackedFiles - a.trackedFiles
  )

  return {
    storageDir: storageRoot,
    diskFreeBytes: statfs ? Number(statfs.bavail) * Number(statfs.bsize) : null,
    diskTotalBytes: statfs ? Number(statfs.blocks) * Number(statfs.bsize) : null,
    totalDiskFiles: diskFiles.size,
    totalDiskBytes,
    referencedFiles: matchedDiskKeys.size,
    referencedBytes,
    orphanFilesCount: orphans.length,
    orphanBytes,
    recentGraceSkippedCount,
    missingBlobsCount: missingBlobs.length,
    byOrganization,
    orphans: orphans.slice(0, MAX_TRACKED_ROWS),
    missingBlobs: missingBlobs.slice(0, MAX_TRACKED_ROWS),
    trackedFiles: filteredTracked.slice(0, MAX_TRACKED_ROWS),
    trackedTotalCount: filteredTracked.length,
  }
}

async function pruneEmptyParents(filePath: string, storageRoot: string): Promise<void> {
  const rootResolved = path.resolve(storageRoot)
  let current = path.dirname(filePath)
  while (current !== rootResolved && current.startsWith(`${rootResolved}${path.sep}`)) {
    const entries = await fs.readdir(current).catch(() => null)
    if (!entries || entries.length > 0) break
    await fs.rmdir(current).catch(() => {})
    current = path.dirname(current)
  }
}

export async function deleteOrphanStorageFiles(
  actorUserId: string,
  keys: string[],
  options?: {
    overrideDir?: string
    nowMs?: number
    sqlClient?: AdminSqlClient
  }
): Promise<{
  deletedKeys: string[]
  skippedKeys: string[]
  reclaimedBytes: number
}> {
  const storageRoot = resolveStorageRoot(options?.overrideDir)
  const nowMs = options?.nowMs ?? Date.now()
  const client = options?.sqlClient ?? getPlatformAdminSql()

  const validated = [...new Set(keys)].map((k) =>
    assertSafeStorageKey(k, storageRoot)
  )
  const dbRefs = await loadDbStorageRefs(client)
  const referencedKeys = new Set<string>([
    ...dbRefs.attachments.map((a) => a.storage_key),
    ...dbRefs.logos.map((l) => l.logo_storage_key),
  ])

  const deletedKeys: string[] = []
  const skippedKeys: string[] = []
  let reclaimedBytes = 0

  for (const item of validated) {
    if (referencedKeys.has(item.key)) {
      skippedKeys.push(item.key)
      continue
    }
    const stat = await fs.lstat(item.fullPath).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      skippedKeys.push(item.key)
      continue
    }
    if (nowMs - stat.mtimeMs < ORPHAN_GRACE_MS) {
      skippedKeys.push(item.key)
      continue
    }
    await fs.unlink(item.fullPath)
    reclaimedBytes += stat.size
    deletedKeys.push(item.key)
    await pruneEmptyParents(item.fullPath, storageRoot)
  }

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.storage_prune_orphans",
    entityType: "storage",
    entityId: "uploads",
    metadata: {
      deletedCount: deletedKeys.length,
      skippedCount: skippedKeys.length,
      reclaimedBytes,
    },
  })

  return { deletedKeys, skippedKeys, reclaimedBytes }
}

export async function pruneMissingAttachmentRows(
  actorUserId: string,
  attachmentIds: string[],
  options?: { overrideDir?: string; sqlClient?: AdminSqlClient }
): Promise<{ deletedCount: number }> {
  const storageRoot = resolveStorageRoot(options?.overrideDir)
  const client = options?.sqlClient ?? getPlatformAdminSql()
  const validIds = [...new Set(attachmentIds)].filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
  if (validIds.length === 0) return { deletedCount: 0 }

  const rows = await client<{ id: string; storage_key: string }[]>`
    SELECT id::text AS id, storage_key
    FROM public.attachments
    WHERE id = ANY(${validIds}::uuid[])
  `

  const missingIds: string[] = []
  for (const row of rows) {
    try {
      const { fullPath } = assertSafeStorageKey(row.storage_key, storageRoot)
      const exists = await fs
        .lstat(fullPath)
        .then(() => true)
        .catch(() => false)
      if (!exists) missingIds.push(row.id)
    } catch {
      missingIds.push(row.id)
    }
  }

  if (missingIds.length === 0) return { deletedCount: 0 }

  const deleted = await client<{ id: string }[]>`
    DELETE FROM public.attachments
    WHERE id = ANY(${missingIds}::uuid[])
    RETURNING id::text AS id
  `

  await writePlatformAudit({
    actorUserId,
    action: "platform_admin.storage_prune_missing_rows",
    entityType: "storage",
    entityId: "attachments",
    metadata: { deletedCount: deleted.length },
  })

  return { deletedCount: deleted.length }
}

export async function resolveAdminStorageDownload(
  rawKey: string,
  options?: { overrideDir?: string; sqlClient?: AdminSqlClient }
): Promise<{
  fullPath: string
  storageKey: string
  fileName: string
  sizeBytes: number
  contentType: string
}> {
  const storageRoot = resolveStorageRoot(options?.overrideDir)
  const safe = assertSafeStorageKey(rawKey, storageRoot)
  const stat = await fs.lstat(safe.fullPath).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("Uploaded file not found on disk.")
  }

  const client = options?.sqlClient ?? getPlatformAdminSql()
  const [att] = await client<{ file_name: string; content_type: string | null }[]>`
    SELECT file_name, content_type
    FROM public.attachments
    WHERE storage_key = ${safe.key}
    LIMIT 1
  `
  const [logo] = att
    ? [undefined]
    : await client<{ logo_content_type: string | null }[]>`
        SELECT logo_content_type
        FROM public.tenant_settings
        WHERE logo_storage_key = ${safe.key}
        LIMIT 1
      `

  return {
    fullPath: safe.fullPath,
    storageKey: safe.key,
    fileName: att?.file_name ?? (path.basename(safe.key) || "file"),
    sizeBytes: stat.size,
    contentType:
      att?.content_type ?? logo?.logo_content_type ?? "application/octet-stream",
  }
}
