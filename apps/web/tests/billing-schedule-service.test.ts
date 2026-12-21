import { describe, expect, it, vi } from "vitest"
vi.mock("server-only", () => ({}))
import { saveBillingSchedule } from "@/server/services/billing-schedule"
import type { Tx } from "@/db"

const row = {
  title: "Delivery",
  amount: "50.00",
  expectedInvoiceMonth: "January",
  expectedInvoiceYear: 2027,
  quotationLineItemId: "line",
}

function database({
  financeIds = [],
  financeMockEmpty = false,
  lines = ["line"],
  existing = [],
  subtotal = "100",
  productCount = 1,
  productTotal = subtotal,
}: {
  financeIds?: string[]
  financeMockEmpty?: boolean
  lines?: string[]
  existing?: Array<Record<string, unknown>>
  subtotal?: string
  productCount?: number
  productTotal?: string
} = {}) {
  const results: unknown[] = [
    [{ id: "funnel", tenantId: "tenant", accountId: "acc-parent" }],
    [{ id: "quote", status: "approved", subtotal, discountTotal: "0" }],
    existing,
    lines.map(id => ({ id, quotationId: "quote" })),
  ]
  const inserted = vi.fn((_rows: unknown) => ({ returning: async () => [] }))
  const update = vi.fn(() => ({ set: () => ({ where: async () => [], returning: async () => [] }) }))
  let execCall = 0
  const tx = {
    select: () => {
      const result = results.shift() ?? []
      const query = {
        from: () => query,
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        for: async () => result,
        limit: async () => [],
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      }
      return query
    },
    execute: async () => {
      execCall++
      if (execCall === 1) {
        return [{ n: productCount, total: productTotal }]
      }
      if (financeMockEmpty) return [{ linked: true }]
      return financeIds.map(id => ({ id }))
    },
    update,
    insert: () => ({ values: inserted }),
  }
  return { tx: tx as unknown as Tx, inserted, update }
}

describe("transactional billing schedule preparation", () => {
  it("allows flexible preparation against BOM total without forcing per-line allocations", async () => {
    const db = database()
    await saveBillingSchedule(db.tx, {
      funnelId: "funnel",
      quotationId: "quote",
      rows: [row, { ...row, title: "Balance", quotationLineItemId: null }],
    })
    expect(db.inserted).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          tenantId: "tenant",
          quotationId: "quote",
          quotationLineItemId: "line",
          expectedInvoiceMonth: "January",
          expectedInvoiceYear: 2027,
        }),
        expect.objectContaining({
          title: "Balance",
          quotationLineItemId: null,
        }),
      ])
    )
  })

  it("never copies runtime IDs or financial fields into new rows", async () => {
    const db = database({ subtotal: "50" })
    await saveBillingSchedule(db.tx, {
      funnelId: "funnel",
      quotationId: "quote",
      rows: [
        { ...row, id: "old", status: "invoiced", projectId: "injected", deletedAt: new Date() } as typeof row,
      ],
    })
    const inserted = db.inserted.mock.calls[0][0] as unknown as Record<string, unknown>[]
    expect(inserted[0]).not.toHaveProperty("id")
    expect(inserted[0]).not.toHaveProperty("status")
    expect(inserted[0]).not.toHaveProperty("projectId")
    expect(inserted[0]).not.toHaveProperty("deletedAt")
  })

  it("rejects exceeding BOM total before any mutation", async () => {
    const db = database({ subtotal: "20" })
    await expect(saveBillingSchedule(db.tx, { funnelId: "funnel", quotationId: "quote", rows: [row] })).rejects.toThrow("exceeds")
    expect(db.update).not.toHaveBeenCalled()
  })

  it("rejects product lines from another quotation when specified", async () => {
    const db = database({ lines: [], subtotal: "50" })
    await expect(saveBillingSchedule(db.tx, { funnelId: "funnel", quotationId: "quote", rows: [row] })).rejects.toThrow("does not belong")
    expect(db.update).not.toHaveBeenCalled()
  })

  it("preserves financially linked history", async () => {
    const db = database({ financeMockEmpty: true, subtotal: "50" })
    await expect(saveBillingSchedule(db.tx, { funnelId: "funnel", quotationId: "quote", rows: [row] })).rejects.toThrow("only allow")
    expect(db.update).not.toHaveBeenCalled()
  })

  it("rejects under-allocation before changing any rows", async () => {
    const db = database()
    await expect(saveBillingSchedule(db.tx, { funnelId: "funnel", quotationId: "quote", rows: [row] })).rejects.toThrow("must equal")
    expect(db.update).not.toHaveBeenCalled()
    expect(db.inserted).not.toHaveBeenCalled()
  })

  it("reconciles against BOM total excluding tax even when quote subtotal differs", async () => {
    const db = database({ subtotal: "100", productCount: 1, productTotal: "90.00" })
    await expect(
      saveBillingSchedule(db.tx, {
        funnelId: "funnel",
        quotationId: "quote",
        rows: [{ ...row, quotationLineItemId: null, amount: "100.00" }],
      })
    ).rejects.toThrow("exceeds BOM total")
    expect(db.update).not.toHaveBeenCalled()
    expect(db.inserted).not.toHaveBeenCalled()
  })
})
