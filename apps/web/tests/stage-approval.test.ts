import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ServerContext } from "@/lib/server-context"

const runInTenant = vi.hoisted(() => vi.fn())
const routing = vi.hoisted(() => ({ findManagerApprover: vi.fn(), findActiveApproverMember: vi.fn(), resolveApprover: vi.fn(), resolveApprovalRoute: vi.fn() }))
vi.mock("@/server/services/approval-routing", () => routing)

vi.mock("@/db", () => ({ runInTenant }))
vi.mock("@/server/services/numbering", () => ({ nextProjectCode: vi.fn() }))
vi.mock("@/server/services/value", () => ({
  opportunityNetValue: vi.fn(async () => ({ value: "0" })),
}))
vi.mock("@/server/services/opportunity-container", () => ({
  ensureOpportunityProjectCode: vi.fn(),
  recomputeOpportunityTotal: vi.fn(),
}))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: vi.fn(async () => ({ finance: false })),
}))
vi.mock("@/server/audit", () => ({ writeAudit: vi.fn(async () => undefined) }))
vi.mock("@/server/services/activity", () => ({
  logActivity: vi.fn(async () => undefined),
}))
vi.mock("@/server/services/notifications", () => ({
  enqueueNotification: vi.fn(async () => ({ notificationId: null, outboxId: null })),
  lookupMemberName: vi.fn(async () => "Member"),
}))
vi.mock("@/server/services/mailer", () => ({
  scheduleOutboxDrain: vi.fn(),
}))

import {
  decideApproval,
  requestStageAdvance,
} from "@/server/services/stage"

type Query = Record<string, unknown>

function query(result: unknown[], onForUpdate?: () => void): Query {
  const q: Query = {}
  q.from = vi.fn(() => q)
  q.where = vi.fn(() => q)
  q.limit = vi.fn(() => q)
  q.for = vi.fn(() => {
    onForUpdate?.()
    return q
  })
  q.set = vi.fn(() => q)
  q.values = vi.fn(() => q)
  q.returning = vi.fn(() => q)
  q.then = Promise.resolve(result).then.bind(Promise.resolve(result))
  q.catch = Promise.resolve(result).catch.bind(Promise.resolve(result))
  return q
}

function makeTx(selectResults: unknown[][], updateResults: unknown[][] = []) {
  const selects = [...selectResults]
  const updates = [...updateResults]
  const updateCalls: Array<{ table: unknown; values: unknown }> = []
  const tx = {
    execute: vi.fn(async () => []),
    select: vi.fn(() => query(selects.shift() ?? [])),
    update: vi.fn((table: unknown) => {
      const q = query(updates.shift() ?? [])
      q.set = vi.fn((values: unknown) => {
        updateCalls.push({ table, values })
        return q
      })
      return q
    }),
    insert: vi.fn(() => query([])),
  }
  return { tx, updateCalls }
}

const ctx = {
  tenantId: "tenant-1",
  memberId: "member-1",
  isSuperadmin: true,
  can: () => true,
} as unknown as ServerContext

const baseFunnel = {
  id: "funnel-1",
  tenantId: "tenant-1",
  opportunityId: "opportunity-1",
  pipelineId: "pipeline-1",
  accountId: "account-1",
  currentStageId: "stage-2",
  status: "open",
  amount: null,
  estimatedAmount: null,
  expectedCloseDate: null,
  primaryPersonId: null,
  projectNatures: [],
  customFields: {},
  procurementStage: null,
  negotiationDone: false,
  negotiationDate: null,
  expectedInvoiceMonth: null,
  expectedInvoiceYear: null,
  awardDate: null,
  closedAt: null,
  actualCloseDate: null,
}

const container = {
  id: "opportunity-1",
  accountId: "account-1",
  vision: null,
  pain: null,
  ownerContactId: null,
  ownerBudgetLimit: null,
  estimatedBudget: null,
  estimatedCloseDate: null,
  value: null,
  powerSponsorContactId: null,
  powerSponsorBudgetLimit: null,
}

const early = {
  id: "stage-1",
  pipelineId: "pipeline-1",
  code: "1d",
  name: "Early",
  kind: "OPEN",
  sortOrder: 1,
  probability: "20",
  requiredFields: ["estimate"],
  requiresApprovalToEnter: false,
}

const later = {
  id: "stage-2",
  pipelineId: "pipeline-1",
  code: "4a",
  name: "Later",
  kind: "OPEN",
  sortOrder: 2,
  probability: "40",
  requiredFields: ["estimate"],
  requiresApprovalToEnter: true,
}

describe("stage approval lifecycle hardening", () => {
  beforeEach(() => {
    runInTenant.mockReset()
    routing.findManagerApprover.mockReset().mockResolvedValue("approver-1")
    routing.resolveApprovalRoute.mockReset().mockResolvedValue({ direct: false, approverMemberId: "manager" })
  })

  it("queues a manager's gated transition through their superior", async () => {
    const funnel = { ...baseFunnel, currentStageId: later.id, estimatedAmount: "100" }
    const { tx } = makeTx([[funnel], [container], [early, later], [{ customFunnelFields: [] }], []])
    tx.insert.mockImplementation(() => query([{ id: "request-new" }]))
    routing.resolveApprovalRoute.mockResolvedValue({ direct: false, approverMemberId: "superior" })
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    const manager = { ...ctx, isSuperadmin: false }
    await expect(requestStageAdvance(manager, { funnelId: funnel.id, targetStageId: early.id })).resolves.toEqual({ moved: false, approvalRequestId: "request-new" })
    expect(routing.resolveApprovalRoute).toHaveBeenCalledWith(tx, manager, "stage.advance.approve")
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.insert.mock.results[0].value.values).toHaveBeenCalledWith(expect.objectContaining({ approverMemberId: "superior" }))
  })

  it("lets a manager with no superior move back directly", async () => {
    const funnel = { ...baseFunnel, currentStageId: later.id, estimatedAmount: "100" }
    const { tx, updateCalls } = makeTx([[funnel], [container], [early, later], [{ customFunnelFields: [] }], []], [[]])
    routing.resolveApprovalRoute.mockResolvedValue({ direct: true, approverMemberId: null })
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(requestStageAdvance({ ...ctx, isSuperadmin: false }, { funnelId: funnel.id, targetStageId: early.id, reason: "Customer reset scope" })).resolves.toEqual({ moved: true })
    expect(updateCalls.some(({ values }) => (values as Record<string, unknown>).currentStageId === early.id)).toBe(true)
  })

  it("moves back below 4a directly, without approval", async () => {
    const proposal = { ...later, code: "2c" }
    const funnel = { ...baseFunnel, currentStageId: proposal.id, estimatedAmount: "100" }
    const { tx } = makeTx([[funnel], [container], [early, proposal], [{ customFunnelFields: [] }], []], [[]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(requestStageAdvance({ ...ctx, isSuperadmin: false }, { funnelId: funnel.id, targetStageId: early.id })).resolves.toEqual({ moved: true })
  })

  it("allows an early forward move directly", async () => {
    const funnel = { ...baseFunnel, currentStageId: early.id, estimatedAmount: "100" }
    const proposal = { ...later, code: "2c" }
    const { tx, updateCalls } = makeTx([[funnel], [container], [early, proposal], [{ customFunnelFields: [] }], [{ id: "pending-old" }]], [[{ id: "pending-old" }]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(requestStageAdvance({ ...ctx, isSuperadmin: false }, { funnelId: funnel.id, targetStageId: proposal.id })).resolves.toEqual({ moved: true })
    expect(updateCalls.some(({ values }) => (values as Record<string, unknown>).currentStageId === proposal.id)).toBe(true)
    expect(updateCalls[0].values).toMatchObject({ status: "cancelled" })
  })

  it("does not bypass approval for an ordinary rep without a manager", async () => {
    const funnel = { ...baseFunnel, currentStageId: later.id, estimatedAmount: "100" }
    const { tx } = makeTx([[funnel], [container], [early, later], [{ customFunnelFields: [] }]])
    routing.resolveApprovalRoute.mockRejectedValue(new Error("No eligible reporting manager"))
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(requestStageAdvance({ ...ctx, isSuperadmin: false }, { funnelId: funnel.id, targetStageId: early.id })).rejects.toThrow("No eligible reporting manager")
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.insert).not.toHaveBeenCalled()
  })

  it.each([false, true])("rejects self approval, including superadmin override (%s)", async (isSuperadmin) => {
    const request = { id: "request-self", status: "pending", requesterMemberId: ctx.memberId, approverMemberId: ctx.memberId }
    const { tx } = makeTx([[request]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(decideApproval({ ...ctx, isSuperadmin }, { requestId: request.id, decision: "approved" })).rejects.toThrow("Cannot approve your own request")
    expect(tx.update).not.toHaveBeenCalled()
  })

  it("does not let an unrelated permission holder reject a manager's assigned request", async () => {
    const request = { id: "request-1", status: "pending", requesterMemberId: "rep", approverMemberId: "manager" }
    const { tx } = makeTx([[request]], [[{ id: request.id }]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    const unrelated = { ...ctx, isSuperadmin: false, memberId: "unrelated", can: () => true }
    await expect(decideApproval(unrelated, { requestId: request.id, decision: "rejected" })).rejects.toThrow("Not authorized")
  })

  it("allows only the assigned eligible manager and checks their current permission", async () => {
    const request = { id: "request-1", status: "pending", requesterMemberId: "rep", approverMemberId: "manager" }
    routing.findManagerApprover.mockResolvedValue("manager")
    for (const granted of [false, true]) {
      const { tx } = makeTx([[request]], [[{ id: request.id }]])
      runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
      const manager = { ...ctx, memberId: "manager", isSuperadmin: false, can: () => granted }
      const result = decideApproval(manager, { requestId: request.id, decision: "rejected" })
      if (granted) await expect(result).resolves.toMatchObject({ status: "rejected" })
      else await expect(result).rejects.toThrow("Not authorized")
    }
  })

  it("blocks a former manager after the reporting route changes", async () => {
    const request = { id: "request-1", status: "pending", requesterMemberId: "rep", approverMemberId: "old-manager" }
    routing.findManagerApprover.mockResolvedValue("new-manager")
    const { tx } = makeTx([[request], [baseFunnel], [request]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(decideApproval({ ...ctx, memberId: "old-manager", isSuperadmin: false, can: () => true }, { requestId: request.id, decision: "approved" })).rejects.toThrow("Not authorized")
    expect(tx.update).not.toHaveBeenCalled()
  })

  it("checks current routing after locks with one manager query", async () => {
    const request = { id: "request-1", funnelId: "funnel-1", status: "pending", requesterMemberId: "rep", approverMemberId: "old-manager" }
    routing.findManagerApprover.mockResolvedValueOnce("new-manager")
    const { tx } = makeTx([[request], [baseFunnel], [request]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(decideApproval({ ...ctx, memberId: "old-manager", isSuperadmin: false, can: () => true }, { requestId: request.id, decision: "approved" })).rejects.toThrow("Not authorized")
    expect(tx.update).not.toHaveBeenCalled()
    expect(routing.findManagerApprover).toHaveBeenCalledTimes(1)
    expect(tx.select).toHaveBeenCalledTimes(3)
  })

  it("reuses a pending rollback request and keeps the current stage", async () => {
    const funnel = { ...baseFunnel, currentStageId: later.id }
    const pending = { id: "request-1", targetStageId: early.id }
    const stages = [later, early, { ...later, id: "stage-3", sortOrder: 3, name: "Next" }]
    const { tx, updateCalls } = makeTx(
      [[funnel], [container], stages, [{ customFunnelFields: [] }], [pending]],
      [[pending.id], []]
    )
    runInTenant.mockImplementation(async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) =>
      work(tx)
    )

    await expect(
      requestStageAdvance(ctx, { funnelId: funnel.id, targetStageId: early.id })
    ).resolves.toEqual({ moved: false, approvalRequestId: pending.id })
    expect(updateCalls).toHaveLength(0)
  })

  it("applies a still-valid queued KIV reopen", async () => {
    const parked = { ...later, id: "stage-parked", kind: "PARKED", code: "kiv", requiredFields: [] }
    const request = { id: "reopen-1", funnelId: baseFunnel.id, requesterMemberId: "rep", approverMemberId: "approver-1", fromStageId: parked.id, targetStageId: early.id, status: "pending", reason: "Resume work" }
    const funnel = { ...baseFunnel, currentStageId: parked.id, status: "on_hold" }
    const { tx, updateCalls } = makeTx([[request], [funnel], [request], [parked], [early], [container], [{ customFunnelFields: [] }], [early, parked]], [[{ id: request.id }]])
    runInTenant.mockImplementation(async (_tenant: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    await expect(decideApproval({ ...ctx, memberId: "approver-1", isSuperadmin: false }, { requestId: request.id, decision: "approved" })).resolves.toMatchObject({ status: "approved" })
    expect(updateCalls.some(({ values }) => (values as Record<string, unknown>).currentStageId === early.id)).toBe(true)
  })

  it("invalidates approval when live entry requirements are no longer satisfied", async () => {
    const request = {
      id: "request-1",
      funnelId: "funnel-1",
      requesterMemberId: "requester-1",
      approverMemberId: "approver-1",
      fromStageId: early.id,
      targetStageId: later.id,
      reason: "Need approval",
      status: "pending",
    }
    const funnel = { ...baseFunnel, currentStageId: early.id }
    const { tx, updateCalls } = makeTx(
      [
        [request],
        [funnel],
        [request],
        [early],
        [later],
        [container],
        [{ customFunnelFields: [] }],
        [early, later],
      ],
      [[{ id: request.id }]]
    )
    runInTenant.mockImplementation(async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) =>
      work(tx)
    )

    await expect(
      decideApproval(
        { ...ctx, memberId: "approver-1", isSuperadmin: false, can: () => true } as ServerContext,
        { requestId: request.id, decision: "approved" }
      )
    ).resolves.toMatchObject({ status: "obsolete" })

    expect(updateCalls).toHaveLength(1)
    expect(updateCalls[0].values).toMatchObject({
      status: "rejected",
      decisionNote: expect.stringContaining("Estimated funnel amount"),
    })
  })

  it("treats an approval with a missing source stage as obsolete", async () => {
    const target = { ...later, requiredFields: [] }
    const request = {
      id: "request-null-source",
      funnelId: "funnel-1",
      requesterMemberId: "requester-1",
      approverMemberId: "approver-1",
      fromStageId: null,
      targetStageId: target.id,
      reason: "Need approval",
      status: "pending",
    }
    const funnel = { ...baseFunnel, currentStageId: early.id }
    const { tx, updateCalls } = makeTx(
      [
        [request],
        [funnel],
        [request],
        [early],
        [target],
        [container],
        [{ customFunnelFields: [] }],
        [[early, target]],
      ],
      [[{ id: request.id }]]
    )
    runInTenant.mockImplementation(async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) =>
      work(tx)
    )

    await expect(
      decideApproval(
        { ...ctx, memberId: "approver-1", isSuperadmin: false, can: () => true } as ServerContext,
        { requestId: request.id, decision: "approved" }
      )
    ).resolves.toMatchObject({ status: "obsolete" })

    expect(updateCalls).toHaveLength(1)
    expect(updateCalls[0].values).toMatchObject({
      status: "rejected",
      decisionNote: expect.stringContaining("forward transition"),
    })
  })

  it("lets an administrator cancel another user's pending request", async () => {
    const request = {
      id: "request-stuck",
      funnelId: "funnel-1",
      requesterMemberId: "rep",
      approverMemberId: "old-manager",
      status: "pending",
    }
    const { tx, updateCalls } = makeTx([[request]], [[{ id: request.id }]])
    runInTenant.mockImplementation(async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    const adminCtx = {
      ...ctx,
      memberId: "admin-1",
      isSuperadmin: false,
      can: (p: string) => p === "records.manage_all",
    } as unknown as ServerContext
    await expect(decideApproval(adminCtx, { requestId: request.id, decision: "cancelled" })).resolves.toMatchObject({ status: "cancelled" })
    expect(updateCalls[0].values).toMatchObject({ status: "cancelled", decisionNote: "Cancelled by administrator" })
  })

  it("lets a newly reassigned live manager reject or approve even if stored approverMemberId was stale", async () => {
    const request = {
      id: "request-reassigned",
      funnelId: "funnel-1",
      requesterMemberId: "rep",
      approverMemberId: "old-manager",
      status: "pending",
    }
    routing.findManagerApprover.mockResolvedValue("new-manager")
    const { tx, updateCalls } = makeTx([[request]], [[{ id: request.id }]])
    runInTenant.mockImplementation(async (_tenantId: string, work: (tx: unknown) => Promise<unknown>) => work(tx))
    const newManagerCtx = { ...ctx, memberId: "new-manager", isSuperadmin: false, can: () => true } as unknown as ServerContext
    await expect(decideApproval(newManagerCtx, { requestId: request.id, decision: "rejected", note: "Redirected" })).resolves.toMatchObject({ status: "rejected" })
    expect(updateCalls[0].values).toMatchObject({ status: "rejected", approverMemberId: "new-manager" })
  })
})
