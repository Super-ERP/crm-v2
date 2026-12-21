import { describe, expect, it, vi } from "vitest"
vi.mock("server-only", () => ({}))
import { updateQuotationLines } from "@/server/services/quotation-lines"
import type { Tx } from "@/db"

function makeTx({ lockedAmount = "100.00" } = {}) {
  const selectResults: unknown[] = [
    [{ id: "line-1", quotationId: "q1", tenantId: "t1", opportunityProductId: "bom-1" }],
    [{ id: "ms-1", status: "invoiced", amount: lockedAmount, quotationLineItemId: "line-1", hasFinanceHistory: true }],
  ]
  const tx = {
    select: () => {
      const result = selectResults.shift() ?? []
      const query = {
        from: () => query,
        where: async () => result,
      }
      return query
    },
    execute: async () => [{ n: 1 }],
    update: () => ({ set: () => ({ where: async () => [] }) }),
    delete: () => ({ where: async () => [] }),
    insert: () => ({ values: () => ({ returning: async () => [{ id: "line-1" }] }) }),
  }
  return tx as unknown as Tx
}

const lineInput = [{
  opportunityProductId: "bom-1",
  accountId: null,
  productId: null,
  projectNatureCode: null,
  uom: null,
  description: "Edited remarks without reducing net",
  quantity: "1",
  unitPrice: "90.00",
  discountAmount: "0",
}]

const totals = {
  subtotal: 90,
  discountTotal: 0,
  taxTotal: 0,
  total: 90,
  lines: [{ lineSubtotal: 90, lineTax: 0, lineTotal: 90 }],
}

describe("updateQuotationLines locked milestone guard (D10)", () => {
  it("allows non-decreasing saves (e.g. description edits) when locked milestones already exceed quote net", async () => {
    await expect(
      updateQuotationLines(makeTx(), "t1", "q1", lineInput, totals, null, { previousNetCents: 9000 })
    ).resolves.toEqual(["line-1"])

    await expect(
      updateQuotationLines(
        makeTx(),
        "t1",
        "q1",
        [{ ...lineInput[0], unitPrice: "95.00" }],
        { ...totals, subtotal: 95, total: 95, lines: [{ lineSubtotal: 95, lineTax: 0, lineTotal: 95 }] },
        null,
        { previousNetCents: 9000 }
      )
    ).resolves.toEqual(["line-1"])
  })

  it("rejects decreasing the quoted net below already invoiced or finance-locked milestones", async () => {
    await expect(
      updateQuotationLines(makeTx(), "t1", "q1", lineInput, totals, null, { previousNetCents: 9500 })
    ).rejects.toThrow("Quoted amount excluding tax cannot be less than already invoiced or finance-locked milestones.")
  })
})
