import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { describe, expect, it } from "vitest"

describe("migration journal", () => {
  it("tracks 0-based contiguous entries matching every migration SQL file on disk", async () => {
    const migrationsDir = path.resolve(process.cwd(), "db/migrations")
    const journal = JSON.parse(
      await readFile(path.join(migrationsDir, "meta/_journal.json"), "utf8"),
    ) as { entries: Array<{ idx: number; tag: string }> }
    const sqlFiles = (await readdir(migrationsDir))
      .filter((file) => file.endsWith(".sql"))
      .sort()
    const expectedSqlFiles = journal.entries.map((entry) => `${entry.tag}.sql`)

    expect(journal.entries.length).toBeGreaterThan(0)
    expect(journal.entries.map((entry) => entry.idx)).toEqual(
      journal.entries.map((_, index) => index),
    )
    expect(new Set(journal.entries.map((entry) => entry.tag)).size).toBe(
      journal.entries.length,
    )
    expect([...expectedSqlFiles].sort()).toEqual(sqlFiles)
  })
})
