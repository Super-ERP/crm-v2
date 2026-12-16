import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PgDialect } from "drizzle-orm/pg-core"
import { is, SQL } from "drizzle-orm"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ServerContext, Tx } from "@/lib/actions"
import { funnels, opportunityProducts, pipelineStages } from "@/db/schema"

const state = vi.hoisted(() => ({ tx: null as unknown, approvals: vi.fn() }))
const ctx = { tenantId: "t", memberId: "rep", isSuperadmin: false, can: () => true } as unknown as ServerContext
vi.mock("@/lib/access-scope", async original => ({ ...await original<typeof import("@/lib/access-scope")>(), visibleMemberIds: vi.fn(async () => null) }))
vi.mock("@/lib/server-context", () => ({ requireContext: async () => ctx }))
vi.mock("@/lib/modules.server", async original => ({ ...await original<typeof import("@/lib/modules.server")>(), getEntitledModuleMap: async () => ({}) }))
vi.mock("@/app/(app)/approvals/queue-actions", () => ({ listApprovalQueue: state.approvals }))
vi.mock("@/lib/actions", async original => ({ ...await original<typeof import("@/lib/actions")>(), withTenant: (_p: string, fn: (tx: unknown, c: unknown) => unknown) => fn(state.tx, ctx) }))
vi.mock("@/db", () => {
  const db = new Proxy({}, { get: (_t, key) => (state.tx as Record<PropertyKey, unknown>)[key] })
  return { db, runInTenant: (_t: string, fn: (tx: unknown) => unknown) => fn(state.tx) }
})

import { getProjectCode, listProjectCodeRelatedRecords, listProjectCodes } from "@/server/services/project-codes"
import { getDashboardData } from "@/app/(app)/dashboard/actions"
import { listProductDeals } from "@/app/(app)/products/actions"
import { ForecastCharts } from "@/app/(app)/forecast/forecast-charts"
import type { ForecastRow, PipelineSummaryRow } from "@/app/(app)/forecast/actions"

const toSql = (value: SQL) => new PgDialect().sqlToQuery(value)

/** Records each select's tables and where clause; every query returns no rows. */
function recordingTx() {
  const queries: { tables: unknown[]; where?: SQL }[] = []
  const select = () => {
    const query: (typeof queries)[number] = { tables: [] }
    queries.push(query)
    const chain: Record<string, unknown> = { then: (ok: (rows: unknown[]) => unknown) => Promise.resolve([{}]).then(ok) }
    for (const step of ["from", "innerJoin", "leftJoin"]) chain[step] = (table: unknown) => { query.tables.push(table); return chain }
    for (const step of ["groupBy", "orderBy", "limit"]) chain[step] = () => chain
    chain.where = (where: unknown) => { if (is(where, SQL)) query.where = where; return chain }
    return chain
  }
  return { queries, select }
}

describe("project code figures", () => {
  const execute = vi.fn()
  const tx = { execute } as unknown as Tx
  const statements = () => execute.mock.calls.map(call => toSql(call[0]).sql)
  beforeEach(() => { execute.mockReset().mockResolvedValue([]) })

  it("shows linked quotations before tax, not the tax-inclusive total", async () => {
    execute.mockResolvedValueOnce([{ id: "f", name: "Funnel", accountId: "a", opportunityId: "o" }])
    await getProjectCode(tx, ctx, "CODE", 0, false)
    await listProjectCodeRelatedRecords(tx, ctx, "CODE", "quotations")
    const quotationReads = statements().filter(text => text.includes("'Quotation'"))
    expect(quotationReads).toHaveLength(2)
    for (const text of quotationReads) {
      expect(text).toContain("q.subtotal - q.discount_total")
      expect(text).not.toContain("q.total AS amount")
    }
  })
  it("totals and lists the deal value, falling back to the estimate", async () => {
    execute.mockResolvedValueOnce([])
    await listProjectCodes(tx, ctx, {})
    expect(statements()[0]).toContain("sum(coalesce(amount, estimated_amount))")
    execute.mockResolvedValueOnce([])
    await getProjectCode(tx, ctx, "CODE", 0, false, { sort: { id: "estimatedAmount", desc: true } })
    expect(statements()[1]).toContain("f.amount, f.estimated_amount")
    expect(statements()[1]).toContain("coalesce(f.amount, f.estimated_amount) DESC")
  })
})

describe("dashboard", () => {
  beforeEach(() => { state.approvals.mockReset().mockResolvedValue({ counts: { stage: 0 }, items: [] }) })

  it("leaves Lost and on-hold Funnels out of the salesperson chart", async () => {
    const tx = recordingTx()
    state.tx = tx
    await getDashboardData()
    const chart = tx.queries.find(q => q.tables[0] === funnels && q.tables.includes(pipelineStages))
    const where = toSql(chart!.where!)
    expect(where.sql).toContain('"funnels"."status" in')
    expect(where.params).toEqual(expect.arrayContaining(["open", "won"]))
    expect(where.params).not.toContain("lost")
  })
  it("says approvals failed to load instead of reporting none", async () => {
    state.tx = recordingTx()
    expect((await getDashboardData()).approvalsFailed).toBe(false)
    state.approvals.mockRejectedValue(new Error("down"))
    expect((await getDashboardData()).approvalsFailed).toBe(true)
  })
})

it("leaves voided Funnels out of a product's deals", async () => {
  const tx = recordingTx()
  state.tx = tx
  await listProductDeals("p")
  const query = tx.queries.find(q => q.tables[0] === opportunityProducts)
  expect(toSql(query!.where!).sql).toContain('"funnels"."deleted_at" is null')
})

it("builds the forecast stage chart from the rows on the page", () => {
  const row = { funnelId: "f", opportunityName: "Deal", stageName: "Commit", stageCode: "4a", currency: "MYR", forecastMonth: "2026-12-01", weightedValue: "90", recognizedWeightedValue: "90", source: "own" } as ForecastRow
  const stage = { stageName: "Commit", stageCode: "4a", sortOrder: 5, weightedAmount: "5000", opportunityCount: 9, currency: "MYR" } as PipelineSummaryRow
  const html = renderToStaticMarkup(createElement(ForecastCharts, { rows: [row], pipeline: [stage, { ...stage, stageName: "KIV", stageCode: "kiv" }] }))
  expect(html).toMatch(/4a: Commit · RM\s?90\.00/)
  expect(html).not.toContain("5,000.00")
  expect(html).not.toContain("KIV")
})
