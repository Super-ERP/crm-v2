import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  withTenant: vi.fn(),
  runAction: vi.fn(async (work: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await work() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }),
  visibleMemberIds: vi.fn(async () => ["member-1"]),
  canManageAllRecords: vi.fn(() => false),
  ownsOrManages: vi.fn(() => true),
  writeAudit: vi.fn(),
  revalidatePath: vi.fn(),
  findManagerApprover: vi.fn(),
  resolveApprovalRoute: vi.fn(),
  syncOpportunityAmount: vi.fn(),
  syncFunnelProductsFromQuote: vi.fn(),
  seedDefaultFunnelMilestone: vi.fn(),
}))

vi.mock("@/lib/actions", () => ({ withTenant: mocks.withTenant }))
vi.mock("@/lib/action-result", () => ({ runAction: mocks.runAction }))
vi.mock("@/lib/access-scope", () => ({
  visibleMemberIds: mocks.visibleMemberIds,
  canManageAllRecords: mocks.canManageAllRecords,
  ownsOrManages: mocks.ownsOrManages,
  ownerScope: vi.fn(),
}))
// The pending Won request lock is covered by tests/quotation-won-db.test.ts.
vi.mock("@/server/services/quotation-won", () => ({ assertNoPendingWonRequest: vi.fn() }))
vi.mock("@/server/audit", () => ({ writeAudit: mocks.writeAudit }))
vi.mock("@/server/services/approval-routing", () => ({ findManagerApprover: mocks.findManagerApprover, resolveApprovalRoute: mocks.resolveApprovalRoute }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("@/server/services/value", () => ({
  syncOpportunityAmount: mocks.syncOpportunityAmount,
  quoteNet: vi.fn(),
}))
vi.mock("@/server/services/quote-sync", () => ({
  syncFunnelProductsFromQuote: mocks.syncFunnelProductsFromQuote,
}))
vi.mock("@/app/(app)/payment-milestones/actions", () => ({
  seedDefaultFunnelMilestone: mocks.seedDefaultFunnelMilestone,
}))
vi.mock("@/lib/modules.server", () => ({ getEntitledModuleMap: vi.fn(async () => ({ projects: false })) }))
vi.mock("@/server/services/numbering", () => ({ nextQuoteNumber: vi.fn() }))
vi.mock("@/server/services/notifications", () => ({
  enqueueNotification: vi.fn(async () => ({ notificationId: null, outboxId: null })),
  lookupMemberName: vi.fn(async () => "Member"),
}))
vi.mock("@/server/services/mailer", () => ({
  scheduleOutboxDrain: vi.fn(),
}))

import {
  acceptQuotation,
  approveQuotation,
  canApproveQuotation,
  rejectQuotation,
  returnApprovedQuotationToDraft,
  recallQuotation,
  sendQuotation,
  submitQuotationForApproval,
  rejectCustomerQuotation,
  updateQuotation,
} from "@/app/(app)/quotations/actions"

type Chain = {
  from: ReturnType<typeof vi.fn>
  innerJoin: ReturnType<typeof vi.fn>
  where: ReturnType<typeof vi.fn>
  orderBy: ReturnType<typeof vi.fn>
  limit: ReturnType<typeof vi.fn>
  for: ReturnType<typeof vi.fn>
  set: ReturnType<typeof vi.fn>
  insert: ReturnType<typeof vi.fn>
  values: ReturnType<typeof vi.fn>
  returning: ReturnType<typeof vi.fn>
  then: Promise<unknown>["then"]
}

function chain(value: unknown, updates: unknown[]): Chain {
  const promise = Promise.resolve(value)
  const q = {} as Chain
  q.from = vi.fn(() => q)
  q.innerJoin = vi.fn(() => q)
  q.where = vi.fn(() => q)
  q.orderBy = vi.fn(() => q)
  q.limit = vi.fn(() => q)
  q.for = vi.fn(() => q)
  q.set = vi.fn((payload: unknown) => {
    updates.push(payload)
    return q
  })
  q.insert = vi.fn(() => q)
  q.values = vi.fn(() => q)
  q.returning = vi.fn(() => q)
  q.then = promise.then.bind(promise)
  return q
}

function txWithSelects(values: unknown[]) {
  const queue = [...values]
  const updates: unknown[] = []
  const tx = {
    execute: vi.fn(async () => []),
    select: vi.fn(() => chain(queue.shift() ?? [], updates)),
    update: vi.fn(() => chain([], updates)),
    insert: vi.fn(() => chain([], updates)),
  }
  return { tx, updates }
}

const ctx = {
  tenantId: "tenant-1",
  memberId: "member-1",
  userId: "user-1",
  isSuperadmin: false,
  // Every permission except Sales Admin's quotation bypass (JIE-114).
  can: (key: string) => key !== "quotation.manage_any",
}

describe("quotation approval actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findManagerApprover.mockResolvedValue("member-1")
    mocks.resolveApprovalRoute.mockResolvedValue({ direct: false, approverMemberId: "manager-1" })
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))
  })

  let currentTx: ReturnType<typeof txWithSelects>["tx"]

  it("rejects quotation approval by someone outside its owner's manager route", async () => {
    mocks.findManagerApprover.mockResolvedValue("manager-other")
    currentTx = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ]).tx
    const result = await approveQuotation("quote-1")
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("reporting manager") })
  })

  it("blocks the salesperson from approving their own quotation", async () => {
    currentTx = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "member-1" }],
    ]).tx
    expect(await approveQuotation("quote-1")).toMatchObject({ ok: false, error: expect.stringContaining("reporting manager") })
  })

  it("refuses submission instead of routing to unrelated people when no manager is eligible", async () => {
    mocks.resolveApprovalRoute.mockRejectedValueOnce(new Error("No eligible manager"))
    const fixture = txWithSelects([
      [{ id: "account-1" }],
      [{ id: "quote-1", funnelId: "funnel-1", status: "draft" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx
    expect(await submitQuotationForApproval("quote-1")).toMatchObject({ ok: false, error: "No eligible manager" })
    expect(fixture.updates).toEqual([])
  })

  it("submits Draft for approval with row locking and audit", async () => {
    const fixture = txWithSelects([
      [{ id: "account-1" }],
      [{ id: "quote-1", funnelId: "funnel-1", status: "draft" }],
      [{ ownerMemberId: "rep" }],
      [{ id: "quote-1", status: "pending_approval" }],
    ])
    currentTx = fixture.tx

    const result = await submitQuotationForApproval("quote-1")

    expect(result).toMatchObject({ ok: true })
    expect(fixture.tx.select.mock.results[0]?.value.for).toHaveBeenCalledWith("share", { of: expect.anything() })
    expect(fixture.tx.select.mock.results[1]?.value.for).toHaveBeenCalledWith("update")
    expect(fixture.updates[0]).toMatchObject({
      status: "pending_approval",
      approverMemberId: "manager-1",
      rejectionReason: null,
    })
    expect(mocks.writeAudit).toHaveBeenCalledWith(
      fixture.tx,
      ctx,
      expect.objectContaining({ action: "quotation.submitted_for_approval" })
    )
  })

  it("approves Draft directly for a top reporting manager", async () => {
    mocks.resolveApprovalRoute.mockResolvedValue({ direct: true, approverMemberId: null })
    const fixture = txWithSelects([
      [{ id: "account-1" }],
      [{ id: "quote-1", funnelId: "funnel-1", status: "draft" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx
    expect(await submitQuotationForApproval("quote-1")).toMatchObject({ ok: true })
    expect(mocks.resolveApprovalRoute).toHaveBeenCalledWith(currentTx, ctx, "quotation.approve")
    expect(fixture.updates[0]).toMatchObject({ status: "approved", approverMemberId: "member-1", approvedAt: expect.any(Date) })
    expect(mocks.writeAudit).toHaveBeenCalledWith(currentTx, ctx, expect.objectContaining({ action: "quotation.approved" }))
  })

  it("approves Sales Admin's quotation without routing it for approval (JIE-114)", async () => {
    const salesAdmin = { ...ctx, can: () => true }
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, salesAdmin))
    const fixture = txWithSelects([
      [{ id: "account-1" }],
      [{ id: "quote-1", funnelId: "funnel-1", status: "draft" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx
    expect(await submitQuotationForApproval("quote-1")).toMatchObject({ ok: true, data: { status: "approved" } })
    expect(mocks.resolveApprovalRoute).not.toHaveBeenCalled()
    expect(fixture.updates[0]).toMatchObject({ status: "approved", approverMemberId: "member-1" })
  })

  it("routes decisions above the actual manager requester rather than the quote owner", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    fixture.tx.execute.mockResolvedValue([{ memberId: "requesting-manager" }] as never)
    currentTx = fixture.tx
    expect(await approveQuotation("quote-1")).toMatchObject({ ok: true })
    expect(mocks.findManagerApprover).toHaveBeenCalledWith(currentTx, "requesting-manager", "quotation.approve")
  })

  it("denies a top manager decision on their own legacy pending quotation", async () => {
    mocks.resolveApprovalRoute.mockResolvedValue({ direct: true, approverMemberId: null })
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "member-1" }],
    ])
    currentTx = fixture.tx
    expect(await approveQuotation("quote-1")).toMatchObject({ ok: false })
    expect(fixture.updates).toEqual([])
    currentTx = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "member-1" }],
    ]).tx
    expect(await canApproveQuotation("quote-1")).toBe(false)
  })

  it("denies a superadmin decision on their own queued submission", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    fixture.tx.execute.mockResolvedValue([{ memberId: "member-1", userId: "user-1" }] as never)
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, { ...ctx, isSuperadmin: true }))
    expect(await approveQuotation("quote-1")).toMatchObject({ ok: false })
    expect(fixture.updates).toEqual([])
  })

  it("does not allow a requesting lower manager to approve their own pending quote", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    fixture.tx.execute.mockResolvedValue([{ memberId: "member-1" }] as never)
    currentTx = fixture.tx
    expect(await approveQuotation("quote-1")).toMatchObject({ ok: false })
    expect(fixture.updates).toEqual([])
  })

  it("rejects approval and records reason while returning quote to Draft", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx

    const result = await rejectQuotation("quote-1", "Pricing needs correction")

    expect(result).toMatchObject({ ok: true })
    expect(fixture.updates[0]).toMatchObject({
      status: "draft",
      rejectionReason: "Pricing needs correction",
      approverMemberId: null,
      approvedAt: null,
    })
  })

  it("approves Pending Approval with approver metadata and audit", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx

    const result = await approveQuotation("quote-1")

    expect(result).toMatchObject({ ok: true })
    expect(fixture.updates[0]).toMatchObject({
      status: "approved",
      approverMemberId: "member-1",
      rejectionReason: null,
    })
    expect(mocks.writeAudit).toHaveBeenCalledWith(
      fixture.tx,
      ctx,
      expect.objectContaining({ action: "quotation.approved" })
    )
  })

  it("recalls Pending Approval to an editable Draft without allocating a number", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "pending_approval" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx
    expect(await recallQuotation("quote-1")).toMatchObject({ ok: true })
    expect(fixture.updates[0]).toMatchObject({ status: "draft", approverMemberId: null, approvedAt: null })
    expect(fixture.updates[0]).not.toHaveProperty("quoteNumber")
    expect(mocks.writeAudit).toHaveBeenCalledWith(currentTx, ctx,
      expect.objectContaining({ action: "quotation.recalled" }))
  })

  it("does not recall a quotation already sent to the customer", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "sent" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx
    expect(await recallQuotation("quote-1")).toMatchObject({ ok: false })
    expect(fixture.updates).toHaveLength(0)
  })

  it("requires explicit reset before editing an Approved quotation", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "approved" }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx

    const result = await returnApprovedQuotationToDraft("quote-1")

    expect(result).toMatchObject({ ok: true })
    expect(fixture.updates[0]).toMatchObject({
      status: "draft",
      approverMemberId: null,
      approvedAt: null,
      rejectionReason: null,
    })
  })

  it("allows returning Approved to Draft on a Closed Won funnel, while rejecting Accepted quotations", async () => {
    const wonFixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "approved" }],
      [{ ownerMemberId: "rep", status: "won" }],
    ])
    currentTx = wonFixture.tx
    expect(await returnApprovedQuotationToDraft("quote-1")).toMatchObject({ ok: true })
    expect(wonFixture.updates[0]).toMatchObject({ status: "draft" })

    const acceptedFixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "won" }],
      [{ ownerMemberId: "rep", status: "won" }],
    ])
    currentTx = acceptedFixture.tx
    expect(await returnApprovedQuotationToDraft("quote-1")).toEqual({
      ok: false,
      error: "Only approved quotations can be returned to Draft",
    })
    expect(acceptedFixture.updates).toHaveLength(0)
  })

  it("does not send Draft even when sender has send permission", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "draft" }],
      [{ ownerMemberId: "rep", status: "open" }],
    ])
    currentTx = fixture.tx

    const result = await sendQuotation("quote-1")

    expect(result).toEqual({
      ok: false,
      error: "Quotation must be approved before it can be sent",
    })
  })

  it.each(["open", "won"])("lets Sales Admin send Approved quotations on %s funnels past Valid Until (JIE-114)", async (status) => {
    const salesAdmin = { ...ctx, can: () => true }
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, salesAdmin))
    const fixture = txWithSelects([
      [{
        id: "quote-1",
        funnelId: "funnel-1",
        status: "approved",
        validUntil: "2025-04-30",
        taxSettingId: null,
        headerDiscount: "0.00",
        isPrimary: false,
        quoteNumber: "Q-1",
      }],
      [{ ownerMemberId: "rep", status }],
      [{ taxInclusive: false }],
      [],
    ])
    currentTx = fixture.tx

    const result = await sendQuotation("quote-1")

    expect(result).toEqual({ ok: true, data: undefined })
    expect(fixture.updates[0]).toMatchObject({ status: "sent" })
    expect(mocks.writeAudit).toHaveBeenCalledWith(
      fixture.tx,
      salesAdmin,
      expect.objectContaining({ action: "quotation.sent", metadata: { lapsed: true, validUntil: "2025-04-30" } })
    )
  })

  it.each(["lost", "on_hold"])("rejects sending quotations on %s funnels", async (status) => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "approved", validUntil: null }],
      [{ ownerMemberId: "rep", status }],
    ])
    currentTx = fixture.tx

    const result = await sendQuotation("quote-1")

    expect(result).toEqual({
      ok: false,
      error: "This funnel is closed lost or on hold, so its quotation can't be sent.",
    })
    expect(fixture.updates).toHaveLength(0)
  })

  it.each(["open", "won", "lost", "kiv"])("accepts Sent on a %s Funnel and syncs the primary quote without changing stage or creating a Project", async (status) => {
    const fixture = txWithSelects([
      [{
        id: "quote-1",
        funnelId: "funnel-1",
        status: "sent",
        validUntil: null,
        isPrimary: false,
        quoteNumber: "Q-1",
        total: "100.00",
      }],
      [{ ownerMemberId: "rep", status, accountId: "account-1" }],
      [],
    ])
    currentTx = fixture.tx

    const result = await acceptQuotation("quote-1")

    expect(result).toEqual({
      ok: true,
      data: { funnelId: "funnel-1", accountId: "account-1" },
    })
    expect(fixture.tx.select).toHaveBeenCalledTimes(3)
    expect(fixture.updates).toContainEqual(
      expect.objectContaining({ primaryQuotationId: "quote-1" })
    )
    expect(fixture.updates.some(value => "currentStageId" in (value as object))).toBe(false)
    expect(mocks.syncOpportunityAmount).toHaveBeenCalledWith(fixture.tx, expect.anything(), "funnel-1")
    expect(mocks.syncFunnelProductsFromQuote).toHaveBeenCalledWith(fixture.tx, "tenant-1", "funnel-1", "quote-1")
    expect(mocks.seedDefaultFunnelMilestone).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain("project")
    expect(mocks.findManagerApprover).not.toHaveBeenCalled()
  })

  it("blocks Sales from sending or winning a quotation past Valid Until (JIE-114)", async () => {
    currentTx = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "approved", validUntil: "2025-04-30", taxSettingId: null, headerDiscount: "0.00", isPrimary: false, quoteNumber: "Q-1" }],
      [{ ownerMemberId: "rep", status: "open" }],
    ]).tx
    expect(await sendQuotation("quote-1")).toMatchObject({ ok: false, error: expect.stringContaining("Valid Until date (2025-04-30) has passed") })
    currentTx = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "sent", validUntil: "2025-04-30", isPrimary: false, quoteNumber: "Q-0011", total: "26000.00" }],
      [{ ownerMemberId: "rep", status: "won", accountId: "account-1" }],
    ]).tx
    expect(await acceptQuotation("quote-1")).toMatchObject({ ok: false, error: expect.stringContaining("can't be won") })
  })

  it("blocks Sales from sending a lapsed quotation on a Closed Won funnel (JIE-114 over the interim relief)", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "approved", validUntil: "2025-04-30", taxSettingId: null, headerDiscount: "0.00", isPrimary: false, quoteNumber: "Q-1" }],
      [{ ownerMemberId: "rep", status: "won" }],
    ])
    currentTx = fixture.tx

    expect(await sendQuotation("quote-1")).toMatchObject({ ok: false, error: expect.stringContaining("Valid Until date (2025-04-30) has passed") })
    expect(fixture.updates).toHaveLength(0)
    expect(mocks.writeAudit).not.toHaveBeenCalled()
  })

  it("blocks Sales from editing a sent quotation on a Closed Won funnel", async () => {
    const fixture = txWithSelects([
      [{ id: "quote-1", funnelId: "funnel-1", status: "sent", validUntil: "2099-01-01" }],
      [{ ownerMemberId: "rep", currency: "MYR", accountId: "account-1" }],
    ])
    currentTx = fixture.tx

    expect(await updateQuotation("quote-1", {} as never)).toEqual({
      ok: false,
      error: "Only draft quotations can be edited. Ask Sales Admin to change a sent quotation.",
    })
    expect(fixture.updates).toHaveLength(0)
  })

  it("lets Sales Admin accept Sent quotations past Valid Until while rejecting when another quote is already accepted", async () => {
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, { ...ctx, can: () => true }))
    const lapsedFixture = txWithSelects([
      [{
        id: "quote-1",
        funnelId: "funnel-1",
        status: "sent",
        validUntil: "2025-04-30",
        isPrimary: false,
        quoteNumber: "Q-0011",
        total: "26000.00",
      }],
      [{ ownerMemberId: "rep", status: "won", accountId: "account-1" }],
      [],
    ])
    currentTx = lapsedFixture.tx
    expect(await acceptQuotation("quote-1")).toEqual({
      ok: true,
      data: { funnelId: "funnel-1", accountId: "account-1" },
    })
    expect(lapsedFixture.updates[0]).toMatchObject({ status: "won" })

    const duplicateFixture = txWithSelects([
      [{
        id: "quote-2",
        funnelId: "funnel-1",
        status: "sent",
        validUntil: "2025-04-30",
        isPrimary: false,
        quoteNumber: "Q-0012",
        total: "26000.00",
      }],
      [{ ownerMemberId: "rep", status: "won", accountId: "account-1" }],
      [{ id: "quote-1" }],
    ])
    currentTx = duplicateFixture.tx
    expect(await acceptQuotation("quote-2")).toEqual({
      ok: false,
      error: "Another quotation has already been accepted for this funnel.",
    })
  })

  it("allows customer rejection only from Sent", async () => {
    const fixture = txWithSelects([
      [{
        id: "quote-1",
        funnelId: "funnel-1",
        status: "sent",
        isPrimary: false,
      }],
      [{ ownerMemberId: "rep" }],
    ])
    currentTx = fixture.tx

    const result = await rejectCustomerQuotation("quote-1")

    expect(result).toMatchObject({ ok: true })
    expect(fixture.updates[0]).toMatchObject({ status: "rejected" })
  })
})
