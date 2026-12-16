import { expect, it } from "vitest"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { approvalQueueInputSchema, selectApproval, type ApprovalQueueItem } from "@/lib/approval-queue"
import { approvalQueueSql } from "@/server/services/approval-queue-query"

const item = (id: string) => ({ kind: "stage", id, queueSortKey: "1", row: {} }) as unknown as ApprovalQueueItem
const a = item("a"), b = item("b"), far = item("far")
const id = "12345678-1234-4234-8234-123456789abc"

it("opens the linked request when it is on the page", () => {
  expect(selectApproval([a, b], "stage:b", { key: "stage:b", item: b })).toEqual({ item: b, unavailable: false })
})
it("opens a linked request that is beyond the first page", () => {
  expect(selectApproval([a, b], "stage:far", { key: "stage:far", item: far })).toEqual({ item: far, unavailable: false })
})
it("reports an unavailable linked request instead of opening another one", () => {
  expect(selectApproval([a, b], "stage:gone", { key: "stage:gone", item: null })).toEqual({ item: undefined, unavailable: true })
})
it("keeps the first-request default without a link, or after leaving it", () => {
  expect(selectApproval([a, b], null, null)).toEqual({ item: a, unavailable: false })
  expect(selectApproval([a, b], "stage:decided", { key: "stage:gone", item: null })).toEqual({ item: a, unavailable: false })
})
it("applies the exact id inside the already scoped source and accepts only a UUID", () => {
  const query = new PgDialect().sqlToQuery(approvalQueueSql(sql`SELECT 1`, "stage", { order: "oldest", id }))
  expect(query.sql).toMatch(/FROM source WHERE .*id::text = \$\d/)
  expect(query.params).toContain(id)
  expect(approvalQueueInputSchema.safeParse({ id: "nope" }).success).toBe(false)
})
