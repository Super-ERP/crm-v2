import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/server/services/platform-admin-db", async () => {
  const actual = await vi.importActual<
    typeof import("@/server/services/platform-admin-db")
  >("@/server/services/platform-admin-db")
  return {
    ...actual,
    writePlatformAudit: vi.fn(async () => undefined),
  }
})

import {
  ORPHAN_GRACE_MS,
  assertSafeStorageKey,
  deleteOrphanStorageFiles,
  getStorageSnapshot,
} from "@/server/services/platform-storage"
import type { AdminSqlClient } from "@/server/services/platform-admin-db"

function makeStorageSqlMock(opts: {
  attachments?: Array<Record<string, unknown>>
  logos?: Array<Record<string, unknown>>
}): AdminSqlClient {
  return ((strings: TemplateStringsArray) => {
    const query = strings.join(" ")
    if (query.includes("FROM public.attachments")) {
      return Promise.resolve(opts.attachments ?? [])
    }
    if (query.includes("FROM public.tenant_settings")) {
      return Promise.resolve(opts.logos ?? [])
    }
    return Promise.resolve([])
  }) as unknown as AdminSqlClient
}

describe("platform-storage service", () => {
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crm-storage-test-"))
  })

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  it("rejects traversal, null bytes, and absolute paths", () => {
    expect(() => assertSafeStorageKey("../etc/passwd", tempRoot)).toThrow()
    expect(() => assertSafeStorageKey("org/../../secret", tempRoot)).toThrow()
    expect(() => assertSafeStorageKey("/abs/file.pdf", tempRoot)).toThrow()
    expect(() => assertSafeStorageKey("file\0.pdf", tempRoot)).toThrow()
    expect(() => assertSafeStorageKey("", tempRoot)).toThrow()

    const valid = assertSafeStorageKey("org-1/2026/quote.pdf", tempRoot)
    expect(valid.key).toBe("org-1/2026/quote.pdf")
    expect(valid.fullPath).toBe(path.join(tempRoot, "org-1", "2026", "quote.pdf"))
  })

  it("excludes attachments and tenant logos from orphans and protects fresh files with grace window", async () => {
    const attFile = path.join(tempRoot, "org-1", "att.pdf")
    const logoFile = path.join(tempRoot, "logos", "org-1.png")
    const oldOrphan = path.join(tempRoot, "orphans", "old-unused.bin")
    const freshOrphan = path.join(tempRoot, "orphans", "in-flight.bin")

    await fs.mkdir(path.dirname(attFile), { recursive: true })
    await fs.mkdir(path.dirname(logoFile), { recursive: true })
    await fs.mkdir(path.dirname(oldOrphan), { recursive: true })
    await fs.writeFile(attFile, "attachment-bytes")
    await fs.writeFile(logoFile, "logo-bytes")
    await fs.writeFile(oldOrphan, "old-orphan-payload")
    await fs.writeFile(freshOrphan, "fresh-orphan-payload")

    const nowMs = Date.now()
    const oldSec = (nowMs - ORPHAN_GRACE_MS - 60_000) / 1000
    const freshSec = (nowMs - 30_000) / 1000
    await fs.utimes(oldOrphan, oldSec, oldSec)
    await fs.utimes(freshOrphan, freshSec, freshSec)

    const sqlMock = makeStorageSqlMock({
      attachments: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          tenant_id: "org-1",
          tenant_name: "Quandatics",
          attachable_type: "quotation",
          attachable_id: "00000000-0000-4000-8000-000000000099",
          file_name: "att.pdf",
          content_type: "application/pdf",
          byte_size: 16,
          storage_key: "org-1/att.pdf",
          created_at: new Date("2026-12-16T00:00:00Z"),
        },
        {
          id: "00000000-0000-4000-8000-000000000002",
          tenant_id: "org-1",
          tenant_name: "Quandatics",
          attachable_type: "quotation",
          attachable_id: "00000000-0000-4000-8000-000000000100",
          file_name: "missing.pdf",
          content_type: "application/pdf",
          byte_size: 42,
          storage_key: "org-1/missing.pdf",
          created_at: new Date("2026-12-16T00:00:00Z"),
        },
      ],
      logos: [
        {
          tenant_id: "org-1",
          tenant_name: "Quandatics",
          logo_storage_key: "logos/org-1.png",
          logo_content_type: "image/png",
        },
      ],
    })

    const snapshot = await getStorageSnapshot({
      overrideDir: tempRoot,
      nowMs,
      sqlClient: sqlMock,
    })

    expect(snapshot.totalDiskFiles).toBe(4)
    expect(snapshot.referencedFiles).toBe(2)
    expect(snapshot.missingBlobsCount).toBe(1)
    expect(snapshot.orphanFilesCount).toBe(2)
    expect(snapshot.recentGraceSkippedCount).toBe(1)
    expect(snapshot.orphans.map((o) => o.storageKey)).toContain("orphans/old-unused.bin")
    expect(snapshot.orphans.map((o) => o.storageKey)).not.toContain("logos/org-1.png")
    expect(snapshot.orphans.map((o) => o.storageKey)).not.toContain("org-1/att.pdf")

    // Attempting to delete referenced logo + fresh orphan + old orphan only removes old orphan
    const cleanup = await deleteOrphanStorageFiles(
      "master-1",
      ["logos/org-1.png", "orphans/in-flight.bin", "orphans/old-unused.bin"],
      { overrideDir: tempRoot, nowMs, sqlClient: sqlMock }
    )
    expect(cleanup.deletedKeys).toEqual(["orphans/old-unused.bin"])
    expect(cleanup.skippedKeys).toEqual(["logos/org-1.png", "orphans/in-flight.bin"])
    expect(cleanup.reclaimedBytes).toBe("old-orphan-payload".length)
  })
})
