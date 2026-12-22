import { beforeEach, expect, it, vi } from "vitest"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"

const mocks = vi.hoisted(() => ({ visible: ["rep"] as string[] | null }))
vi.mock("@/db", () => ({ runInTenant: vi.fn() }))
vi.mock("@/lib/server-context", () => ({ requireContext: vi.fn() }))
vi.mock("@/lib/access-scope", async (original) => ({ ...(await original<object>()), visibleMemberIds: async () => mocks.visible }))
import { recordLinkAccess } from "@/server/services/record-link-access"
import { canOpenRecord, type LinkKind } from "@/lib/record-link-access"

function reader(ids: string[]) {
  const where: SQL[] = []
  const chain = { from: () => chain, innerJoin: () => chain, where: (value: SQL) => { where.push(value); return Promise.resolve(ids.map((id) => ({ id }))) } }
  return { tx: { select: () => chain, selectDistinct: () => chain } as unknown as Tx, sql: () => where.map((value) => new PgDialect().sqlToQuery(value)) }
}
const context = (...denied: string[]) => ({ tenantId: "tenant-a", memberId: "rep", can: (key: string) => !denied.includes(key) }) as unknown as ServerContext
beforeEach(() => { mocks.visible = ["rep"] })

it.each(["account", "person", "lead", "opportunity", "funnel", "quotation"] as LinkKind[])(
  "checks a %s against tenant, void state and owner scope", async (kind) => {
    const db = reader(["a"])
    const access = await recordLinkAccess(db.tx, context(), { [kind]: ["a", "b", null, "a"] })
    expect(canOpenRecord(access, kind, "a")).toBe(true)
    expect(canOpenRecord(access, kind, "b")).toBe(false)
    const [query] = db.sql()
    expect(query.sql).toContain('"tenant_id" = ')
    expect(query.sql).toContain('"deleted_at" is null')
    expect(query.sql).toContain('"owner_member_id" in (')
    expect(query.params).toEqual(expect.arrayContaining(["tenant-a", "rep", "a", "b"]))
  })

it("does not read records the viewer lacks permission for", async () => {
  const db = reader(["a"])
  expect(await recordLinkAccess(db.tx, context(PERMISSIONS.ACCOUNT_VIEW), { account: ["a"], lead: [null] })).toEqual([])
  expect(db.sql()).toHaveLength(0)
})
