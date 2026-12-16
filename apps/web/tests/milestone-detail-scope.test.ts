import { beforeEach, expect, it, vi } from "vitest"
import { PgDialect } from "drizzle-orm/pg-core"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"

const mocks = vi.hoisted(() => ({ visible: ["rep"] as string[] | null }))
vi.mock("@/lib/access-scope", () => ({ visibleMemberIds: async () => mocks.visible }))
import { milestoneDetailScope, milestoneReadScope } from "@/server/services/milestone-access"

const ctx = { tenantId: "tenant-a", memberId: "rep", can: () => true } as unknown as ServerContext
const render = async (scope: typeof milestoneReadScope) => new PgDialect().sqlToQuery(await scope({} as Tx, ctx))
beforeEach(() => { mocks.visible = ["rep"] })

it("opens a milestone on the viewer's own live Funnel, in the viewer's tenant only", async () => {
  const query = await render(milestoneDetailScope)
  expect(query.sql).toMatch(/^"payment_milestones"\."deleted_at" is null and "payment_milestones"\."tenant_id" = \$1 and \(/)
  expect(query.params[0]).toBe("tenant-a")
  const own = query.sql.slice(query.sql.lastIndexOf("or exists"))
  expect(own).toContain('own_funnel.id = "payment_milestones"."funnel_id"')
  expect(own).toContain('own_funnel.tenant_id = "payment_milestones"."tenant_id"')
  expect(own).toContain("own_funnel.deleted_at is null")
  expect(own).toMatch(/own_funnel\.owner_member_id in \(\$\d+\)/)
  expect(query.params.at(-1)).toBe("rep")
})
it("fails closed for a viewer with no visible members", async () => {
  mocks.visible = []
  const query = await render(milestoneDetailScope)
  expect(query.sql.slice(query.sql.lastIndexOf("or exists"))).toContain("and false")
})
it("leaves the list and report scope unchanged", async () => {
  expect((await render(milestoneReadScope)).sql).not.toContain("own_funnel")
})
