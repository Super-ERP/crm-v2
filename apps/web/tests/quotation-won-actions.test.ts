import { beforeEach, describe, expect, it, vi } from "vitest"
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachment-limits"

const mocks = vi.hoisted(() => ({
  withTenant: vi.fn(),
  requireContext: vi.fn(),
  runAction: vi.fn(async (work: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await work() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }),
  revalidatePath: vi.fn(),
  scheduleOutboxDrain: vi.fn(),
  put: vi.fn(),
  getWonPreflight: vi.fn(),
  markQuotationWon: vi.fn(),
  undoQuotationWon: vi.fn(),
}))

vi.mock("@/lib/actions", () => ({ withTenant: mocks.withTenant }))
vi.mock("@/lib/action-result", () => ({ runAction: mocks.runAction }))
vi.mock("@/lib/server-context", () => ({
  requireContext: mocks.requireContext,
  assertCan: (ctx: { can: (key: string) => boolean }, key: string) => {
    if (!ctx.can(key)) throw new Error(`FORBIDDEN: missing ${key}`)
  },
}))
vi.mock("@/lib/storage", () => ({ storage: { put: mocks.put } }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock("@/server/services/mailer", () => ({ scheduleOutboxDrain: mocks.scheduleOutboxDrain }))
vi.mock("@/server/services/quotation-won", () => ({
  getWonPreflight: mocks.getWonPreflight,
  markQuotationWon: mocks.markQuotationWon,
  undoQuotationWon: mocks.undoQuotationWon,
  switchToWonPrimary: vi.fn(),
}))

import { getWonPreflightAction, markQuotationWonAction, undoQuotationWonAction } from "@/app/(app)/quotations/won-actions"

const ctx = { tenantId: "tenant-1", memberId: "member-1", userId: "user-1", isSuperadmin: false, can: () => true }

function fakeTx() {
  return {
    execute: vi.fn(async () => []),
    select: vi.fn(),
    update: vi.fn(),
    insert: vi.fn(),
    delete: vi.fn(),
  }
}

function form(fields: Record<string, string | File>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

describe("Mark as Won actions", () => {
  let tx: ReturnType<typeof fakeTx>

  beforeEach(() => {
    vi.clearAllMocks()
    tx = fakeTx()
    mocks.requireContext.mockResolvedValue(ctx)
    mocks.withTenant.mockImplementation(async (_permission: string, work: (tx: unknown, ctx: unknown) => unknown) => work(tx, ctx))
    mocks.put.mockResolvedValue({ key: "tenant-1/po.pdf", size: 12 })
    mocks.markQuotationWon.mockResolvedValue({ funnelId: "funnel-1", quoteNumber: "QM-1", outcome: "moved", outboxIds: ["outbox-1", "outbox-2"] })
  })

  it("rejects a file over the upload limit before anything is stored", async () => {
    const big = new File(["x"], "po.pdf", { type: "application/pdf" })
    Object.defineProperty(big, "size", { value: MAX_ATTACHMENT_BYTES + 1 })
    const result = await markQuotationWonAction(form({ quotationId: "quote-1", acceptedOn: "2026-12-03", note: "", file: big }))
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("File exceeds") })
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.markQuotationWon).not.toHaveBeenCalled()
  })

  it("checks quotation.accept before storing the file", async () => {
    mocks.requireContext.mockResolvedValue({ ...ctx, can: (key: string) => key !== "quotation.accept" })
    const file = new File(["po"], "po.pdf", { type: "application/pdf" })
    const result = await markQuotationWonAction(form({ quotationId: "quote-1", acceptedOn: "2026-12-03", note: "", file }))
    expect(result.ok).toBe(false)
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it("stores the proof, marks Won under quotation.accept, drains the outbox and revalidates", async () => {
    const file = new File(["po"], "po.pdf", { type: "application/pdf" })
    const result = await markQuotationWonAction(form({
      quotationId: "quote-1", acceptedOn: "2026-12-03", note: " PO 123 ", file,
      projectNatureCode: "L", projectCodeMode: "existing", projectCode: "ACME-1",
    }))
    expect(result).toEqual({ ok: true, data: { outcome: "moved", funnelId: "funnel-1", quoteNumber: "QM-1", approverName: null } })
    expect(mocks.withTenant).toHaveBeenCalledWith("quotation.accept", expect.any(Function))
    expect(mocks.put).toHaveBeenCalledWith("tenant-1", "po.pdf", expect.any(Buffer))
    expect(mocks.markQuotationWon).toHaveBeenCalledWith(tx, ctx, {
      quotationId: "quote-1", acceptedOn: "2026-12-03", note: " PO 123 ",
      proof: { fileName: "po.pdf", contentType: "application/pdf", byteSize: 12, storageKey: "tenant-1/po.pdf" },
      noProofReason: null, projectNatureCode: "L", projectCodeChoice: { mode: "existing", code: "ACME-1" }, source: "manual",
    })
    expect(mocks.scheduleOutboxDrain).toHaveBeenCalledWith("tenant-1", ["outbox-1", "outbox-2"])
    const paths = mocks.revalidatePath.mock.calls.map(([path]) => path)
    expect(paths).toEqual(expect.arrayContaining(["/quotations/quote-1", "/funnel/funnel-1", "/payment-milestones"]))
  })

  it("passes a no-proof reason and a new Project Code without a file", async () => {
    await markQuotationWonAction(form({ quotationId: "quote-1", acceptedOn: "2026-12-03", note: "", noProofReason: "Verbal PO", projectCodeMode: "new" }))
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.markQuotationWon).toHaveBeenCalledWith(tx, ctx, expect.objectContaining({ proof: null, noProofReason: "Verbal PO", projectCodeChoice: { mode: "new" } }))
  })

  it("names the approver of a Won request", async () => {
    mocks.markQuotationWon.mockResolvedValue({ funnelId: "funnel-1", quoteNumber: "QM-1", outcome: "approval_requested", approvalRequestId: "req-1", approverName: "Manager", outboxIds: [] })
    const result = await markQuotationWonAction(form({ quotationId: "quote-1", acceptedOn: "2026-12-03", note: "" }))
    expect(result).toMatchObject({ ok: true, data: { outcome: "approval_requested", approverName: "Manager" } })
  })

  it("getWonPreflightAction reads under quotation.accept and writes nothing", async () => {
    const preflight = { checks: [], outcome: "move" }
    mocks.getWonPreflight.mockResolvedValue(preflight)
    const result = await getWonPreflightAction({ quotationId: "quote-1", acceptedOn: "2026-12-03", hasProof: true, noProofReason: null })
    expect(result).toEqual({ ok: true, data: preflight })
    expect(mocks.withTenant).toHaveBeenCalledWith("quotation.accept", expect.any(Function))
    expect(mocks.getWonPreflight).toHaveBeenCalledWith(tx, ctx, { quotationId: "quote-1", acceptedOn: "2026-12-03", hasProof: true, noProofReason: null })
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.insert).not.toHaveBeenCalled()
    expect(tx.delete).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it("undoQuotationWonAction needs the undo right and drains the reopen notifications", async () => {
    mocks.undoQuotationWon.mockResolvedValue({ funnelId: "funnel-1", status: "sent", funnelReopened: true, outboxIds: ["outbox-3"] })
    const result = await undoQuotationWonAction("quote-1", "Wrong quotation")
    expect(result).toEqual({ ok: true, data: { status: "sent", funnelReopened: true } })
    expect(mocks.withTenant).toHaveBeenCalledWith("quotation.acceptance_undo", expect.any(Function))
    expect(mocks.undoQuotationWon).toHaveBeenCalledWith(tx, ctx, { quotationId: "quote-1", reason: "Wrong quotation" })
    expect(mocks.scheduleOutboxDrain).toHaveBeenCalledWith("tenant-1", ["outbox-3"])
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual(expect.arrayContaining(["/quotations/quote-1", "/funnel/funnel-1"]))
  })
})
