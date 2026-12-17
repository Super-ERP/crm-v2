import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/server/services/platform-admin-db", () => ({
  writePlatformAudit: vi.fn(async () => undefined),
}))

import {
  assertValidBackupFilename,
  deleteBackupArchive,
  getBackupStatusSnapshot,
  inspectBackupArchive,
  readTarEntries,
  resolveBackupDownloadPath,
  triggerBackupNow,
  triggerBackupPrune,
  triggerLiveBackupRestore,
  triggerRestoreTest,
  verifyBackupChecksum,
} from "@/server/services/platform-backups"

function createMockTarArchive(entries: Array<{ name: string; body: string }>): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const content = Buffer.from(entry.body, "utf8")
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, Math.min(entry.name.length, 100), "utf8")
    header.write("0000644\0", 100, 8, "utf8")
    header.write("0000000\0", 108, 8, "utf8")
    header.write("0000000\0", 116, 8, "utf8")
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12, "utf8")
    header.write("00000000000\0", 136, 12, "utf8")
    header.write("        ", 148, 8, "utf8")
    header[156] = "0".charCodeAt(0)
    header.write("ustar\0", 257, 6, "utf8")
    header.write("00", 263, 2, "utf8")
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]!
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "utf8")
    blocks.push(header)

    if (content.length > 0) {
      const paddedLen = Math.ceil(content.length / 512) * 512
      const dataBlock = Buffer.alloc(paddedLen, 0)
      content.copy(dataBlock)
      blocks.push(dataBlock)
    }
  }
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

describe("platform-backups service", () => {
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crm-backups-test-"))
    await fs.mkdir(path.join(tempRoot, "plaintext"), { recursive: true })
  })

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  it("rejects path traversal and malformed archive names", () => {
    expect(assertValidBackupFilename("crm-20261216T120000Z.tar")).toBe(
      "crm-20261216T120000Z.tar"
    )
    expect(() => assertValidBackupFilename("../secret.tar")).toThrow()
    expect(() => assertValidBackupFilename("dir/crm-20261216T120000Z.tar")).toThrow()
    expect(() => assertValidBackupFilename("arbitrary.tar")).toThrow()
  })

  it("parses status.env, lists archives newest-first, and verifies sha256 checksums", async () => {
    const nowEpoch = Math.floor(Date.now() / 1000)
    const olderName = "crm-20261215T010000Z.tar"
    const newerName = "crm-20261216T010000Z.tar"
    const newerBytes = Buffer.from("mock-tar-archive-content")
    const newerSha = createHash("sha256").update(newerBytes).digest("hex")

    await fs.writeFile(path.join(tempRoot, "plaintext", olderName), "old-archive")
    await fs.writeFile(path.join(tempRoot, "plaintext", newerName), newerBytes)
    await fs.writeFile(
      path.join(tempRoot, "plaintext", `${newerName}.sha256`),
      `${newerSha}  ${newerName}\n`
    )
    await fs.writeFile(
      path.join(tempRoot, "status.env"),
      [
        "STATUS_VERSION=1",
        "RESULT=success",
        `LAST_ATTEMPT_AT_EPOCH=${nowEpoch}`,
        `LAST_SUCCESS_AT_EPOCH=${nowEpoch}`,
        `ARTIFACT=/backups/plaintext/${newerName}`,
        `SHA256=${newerSha}`,
        "REMOTE_VERIFIED=false",
      ].join("\n")
    )

    const snapshot = await getBackupStatusSnapshot(tempRoot)
    expect(snapshot.mounted).toBe(true)
    expect(snapshot.health).toBe("healthy")
    expect(snapshot.archives.map((a) => a.filename)).toEqual([newerName, olderName])
    expect(snapshot.archives[0]?.isLatest).toBe(true)

    const verifyOk = await verifyBackupChecksum("master-1", newerName, tempRoot)
    expect(verifyOk.matched).toBe(true)
    expect(verifyOk.actualSha256).toBe(newerSha)

    const verifyMissingSha = await verifyBackupChecksum("master-1", olderName, tempRoot)
    expect(verifyMissingSha.matched).toBe(false)
    expect(verifyMissingSha.expectedSha256).toBeNull()

    const downloadInfo = await resolveBackupDownloadPath(newerName, tempRoot)
    expect(downloadInfo.filename).toBe(newerName)
    expect(downloadInfo.sizeBytes).toBe(newerBytes.byteLength)
  })

  it("queues triggers cleanly and prevents deleting the sole remaining archive unless confirmed", async () => {
    const fileA = "crm-20261215T010000Z.tar"
    const fileB = "crm-20261216T010000Z.tar"
    await fs.writeFile(path.join(tempRoot, "plaintext", fileA), "a")
    await fs.writeFile(path.join(tempRoot, "plaintext", fileB), "b")

    await triggerBackupNow("master-1", tempRoot)
    await expect(triggerBackupNow("master-1", tempRoot)).rejects.toThrow(/already queued/i)
    await fs.rm(path.join(tempRoot, "control", "trigger-backup"))

    await triggerRestoreTest("master-1", fileB, tempRoot)
    const triggerRestorePayload = await fs.readFile(
      path.join(tempRoot, "control", "trigger-restore-test"),
      "utf8"
    )
    expect(triggerRestorePayload.trim()).toBe(fileB)
    await fs.rm(path.join(tempRoot, "control", "trigger-restore-test"))

    await triggerBackupPrune("master-1", 14, tempRoot)
    const prunePayload = await fs.readFile(
      path.join(tempRoot, "control", "trigger-prune"),
      "utf8"
    )
    expect(prunePayload.trim()).toBe("14")

    await deleteBackupArchive("master-1", fileA, { allowDeleteLast: false }, tempRoot)
    await expect(
      deleteBackupArchive("master-1", fileB, { allowDeleteLast: false }, tempRoot)
    ).rejects.toThrow(/only remaining/i)

    const deleted = await deleteBackupArchive(
      "master-1",
      fileB,
      { allowDeleteLast: true },
      tempRoot
    )
    expect(deleted.deleted).toBe(fileB)
  })

  it("inspects tar archive contents and gates live restore behind Maintenance Mode + confirmation", async () => {
    const filename = "crm-20261217T010000Z.tar"
    const tarBytes = createMockTarArchive([
      { name: "database.dump", body: "pg-custom-dump-bytes" },
      { name: "uploads.tar.gz", body: "gzip-uploads-bytes" },
    ])
    const sha = createHash("sha256").update(tarBytes).digest("hex")
    await fs.writeFile(path.join(tempRoot, "plaintext", filename), tarBytes)
    await fs.writeFile(
      path.join(tempRoot, "plaintext", `${filename}.sha256`),
      `${sha}  ${filename}\n`
    )

    const entries = await readTarEntries(path.join(tempRoot, "plaintext", filename))
    expect(entries).toEqual([
      { name: "database.dump", sizeBytes: "pg-custom-dump-bytes".length },
      { name: "uploads.tar.gz", sizeBytes: "gzip-uploads-bytes".length },
    ])

    const inspection = await inspectBackupArchive(filename, {
      overrideDir: tempRoot,
      serviceMode: "maintenance",
    })
    expect(inspection.sha256Matched).toBe(true)
    expect(inspection.hasDatabaseDump).toBe(true)
    expect(inspection.hasUploadsTar).toBe(true)

    await expect(
      triggerLiveBackupRestore(
        "master-1",
        {
          filename,
          mode: "db_and_uploads",
          takeSafetyBackup: true,
          confirmation: "wrong",
        },
        { overrideDir: tempRoot, serviceMode: "maintenance" }
      )
    ).rejects.toThrow(new RegExp(`RESTORE ${filename}`))

    await expect(
      triggerLiveBackupRestore(
        "master-1",
        {
          filename,
          mode: "db_and_uploads",
          takeSafetyBackup: true,
          confirmation: `RESTORE ${filename}`,
        },
        { overrideDir: tempRoot, serviceMode: "active" }
      )
    ).rejects.toThrow(/Maintenance/)

    const queued = await triggerLiveBackupRestore(
      "master-1",
      {
        filename,
        mode: "db_and_uploads",
        takeSafetyBackup: true,
        confirmation: `RESTORE ${filename}`,
      },
      { overrideDir: tempRoot, serviceMode: "maintenance" }
    )
    expect(queued).toEqual({
      queued: true,
      filename,
      mode: "db_and_uploads",
      takeSafetyBackup: true,
    })

    const triggerPayload = await fs.readFile(
      path.join(tempRoot, "control", "trigger-restore"),
      "utf8"
    )
    expect(triggerPayload).toContain(`FILENAME=${filename}`)
    expect(triggerPayload).toContain("MODE=db_and_uploads")
    expect(triggerPayload).toContain("SAFETY=true")
  })
})
