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
  resolveBackupDownloadPath,
  triggerBackupNow,
  triggerBackupPrune,
  triggerRestoreTest,
  verifyBackupChecksum,
} from "@/server/services/platform-backups"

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
})
