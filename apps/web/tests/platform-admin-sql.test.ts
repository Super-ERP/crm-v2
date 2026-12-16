import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/db", () => ({
  db: {},
  runInTenant: vi.fn(),
}))

import {
  executeAdminSql,
  redactTableRow,
  serializeSqlValue,
  validateAdminSql,
} from "@/server/services/platform-admin-db"

describe("platform-admin-db SQL validator & redaction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("accepts clean single-statement read queries and ignores semicolons inside literals/comments", () => {
    expect(validateAdminSql("SELECT id, name FROM organization;", false)).toEqual({
      ok: true,
      sql: "SELECT id, name FROM organization",
      isWriteIntent: false,
    })

    const quotedSemi = validateAdminSql(
      "/* comment ; here */ SELECT 'a;b' AS x, $$hello;world$$ AS y -- trailing ;",
      false
    )
    expect(quotedSemi.ok).toBe(true)
    if (quotedSemi.ok) {
      expect(quotedSemi.isWriteIntent).toBe(false)
    }

    const auditSelect = validateAdminSql("SELECT * FROM public.audit_log LIMIT 10", false)
    expect(auditSelect.ok).toBe(true)
  })

  it("rejects multi-statement queries, transaction escapes, and cluster DDL", () => {
    const multi = validateAdminSql("SELECT 1; DELETE FROM user", true)
    expect(multi.ok).toBe(false)

    const txControl = validateAdminSql("SET TRANSACTION READ WRITE", true)
    expect(txControl.ok).toBe(false)

    const dropDb = validateAdminSql("DROP DATABASE crm", true)
    expect(dropDb.ok).toBe(false)

    const alterSys = validateAdminSql("ALTER SYSTEM SET max_connections = 500", true)
    expect(alterSys.ok).toBe(false)

    const copyProg = validateAdminSql("COPY user TO PROGRAM 'id'", true)
    expect(copyProg.ok).toBe(false)
  })

  it("blocks writes in read-only mode and forbids audit_log mutations even in write mode", () => {
    const writeInReadMode = validateAdminSql("UPDATE leads SET name = 'x'", false)
    expect(writeInReadMode.ok).toBe(false)

    const writeCteInReadMode = validateAdminSql(
      "WITH d AS (DELETE FROM leads RETURNING id) SELECT * FROM d",
      false
    )
    expect(writeCteInReadMode.ok).toBe(false)

    const auditDelete = validateAdminSql('DELETE FROM "public"."audit_log"', true)
    expect(auditDelete.ok).toBe(false)

    const auditTruncate = validateAdminSql("TRUNCATE audit_log", true)
    expect(auditTruncate.ok).toBe(false)

    const guardedWrite = validateAdminSql("UPDATE leads SET name = 'x' WHERE id = '1'", true)
    expect(guardedWrite.ok).toBe(true)
    if (guardedWrite.ok) {
      expect(guardedWrite.isWriteIntent).toBe(true)
    }
  })

  it("requires explicit EXECUTE WRITE confirmation phrase when allowWrite is true", async () => {
    await expect(
      executeAdminSql("master-1", {
        sqlText: "UPDATE leads SET name = 'x' WHERE id = '1'",
        allowWrite: true,
        writeConfirmation: "YES",
      })
    ).rejects.toThrow(/EXECUTE WRITE/)
  })

  it("redacts sensitive columns and serializes BigInt/Date/Buffer safely", () => {
    const now = new Date("2026-12-16T00:00:00.000Z")
    const redactedAccount = redactTableRow("account", {
      id: "acc-1",
      password: "hashed-password",
      access_token: "secret-tok",
      created_at: now,
    })
    expect(redactedAccount).toEqual({
      id: "acc-1",
      password: "[REDACTED]",
      access_token: "[REDACTED]",
      created_at: "2026-12-16T00:00:00.000Z",
    })

    const redactedKey = redactTableRow("api_keys", {
      id: "k-1",
      key_hash: "sha256hash",
      key_prefix: "qcrm_1234",
    })
    expect(redactedKey.key_hash).toBe("[REDACTED]")
    expect(redactedKey.key_prefix).toBe("qcrm_1234")

    expect(serializeSqlValue(BigInt("9007199254740999"))).toBe("9007199254740999")
    expect(serializeSqlValue(Buffer.from("abc"))).toBe("<bytea 3 bytes>")
  })
})
