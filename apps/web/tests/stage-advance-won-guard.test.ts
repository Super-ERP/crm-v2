import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  requireContext: vi.fn(),
  runInTenant: vi.fn(),
  requestStageAdvance: vi.fn(),
  revalidatePath: vi.fn(),
  // Rows returned by successive tx.select() chains: funnel, stage, quotation.
  rows: [] as unknown[][],
}))

vi.mock("@/lib/action-result", () => ({
  runAction: async (work: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await work() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
}))
vi.mock("@/lib/server-context", () => ({
  requireContext: mocks.requireContext,
  assertCan: () => undefined,
}))
vi.mock("@/lib/access-scope", () => ({
  canManageAllRecords: () => true,
  ownsOrManages: () => true,
  visibleMemberIds: async () => new Set<string>(),
}))
vi.mock("@/db", () => ({ runInTenant: mocks.runInTenant }))
vi.mock("@/server/services/stage", () => ({ requestStageAdvance: mocks.requestStageAdvance }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }))

import { advanceStageAction } from "@/app/(app)/funnel/actions"

function chain(rows: unknown[]) {
  const q: Record<string, unknown> = {}
  for (const k of ["from", "where", "innerJoin", "leftJoin", "orderBy"]) q[k] = () => q
  q.limit = async () => rows
  return q
}

function setup(funnelRow: unknown, stageKind: string, quotation: unknown) {
  mocks.rows = [[funnelRow], [{ kind: stageKind }], quotation ? [quotation] : []]
  mocks.runInTenant.mockImplementation(async (_t: string, work: (tx: unknown) => Promise<unknown>) =>
    work({ select: () => chain(mocks.rows.shift() ?? []) }),
  )
}

const funnel = { ownerMemberId: "m1", primaryQuotationId: "q1" }
const input = { funnelId: "f1", targetStageId: "s1" }

describe("advanceStageAction Closed Won guard", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireContext.mockResolvedValue({ tenantId: "t1", memberId: "m1", can: () => true })
    mocks.requestStageAdvance.mockResolvedValue({ moved: true })
  })

  it.each(["draft", "sent"])("refuses a plain move to Closed Won past a %s Primary quotation", async (status) => {
    setup(funnel, "WON", { quoteNumber: "QM-1", status })
    const res = await advanceStageAction(input)
    expect(res).toEqual({ ok: false, error: "Use Mark as Won on QM-1 to close this Funnel." })
    expect(mocks.requestStageAdvance).not.toHaveBeenCalled()
  })

  it("allows the move when the Primary quotation is already Won", async () => {
    setup(funnel, "WON", { quoteNumber: "QM-1", status: "won" })
    const res = await advanceStageAction(input)
    expect(res.ok).toBe(true)
    expect(mocks.requestStageAdvance).toHaveBeenCalledTimes(1)
  })

  it("allows the move when the Funnel has no Primary quotation", async () => {
    setup({ ...funnel, primaryQuotationId: null }, "WON", null)
    const res = await advanceStageAction(input)
    expect(res.ok).toBe(true)
    expect(mocks.requestStageAdvance).toHaveBeenCalledTimes(1)
  })

  it("allows a non-Won target with a Sent Primary quotation", async () => {
    setup(funnel, "OPEN", { quoteNumber: "QM-1", status: "sent" })
    const res = await advanceStageAction(input)
    expect(res.ok).toBe(true)
    expect(mocks.requestStageAdvance).toHaveBeenCalledTimes(1)
  })
})
