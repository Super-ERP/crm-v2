import { describe, expect, it } from "vitest"
import {
  validateBillingSchedule,
  quotationItemAllocations,
  billingRowsFromQuotationItems,
  validateQuotationItemAllocation,
  amountFromPercent,
  percentFromAmount,
  milestonePresetRows,
  summarizeMilestonesByAccount,
  conciseProductLabel,
} from "@/lib/billing-schedule"
const row = { title: "Delivery", amount: "50.00", expectedInvoiceMonth: "January", expectedInvoiceYear: 2027, quotationLineItemId: "same-product" }
describe("billing schedule validation", () => {
 it("requires explicit month and year on every row", () => {
  expect(() => validateBillingSchedule([{...row,expectedInvoiceMonth:""}])).toThrow("month and year")
  expect(() => validateBillingSchedule([{...row,expectedInvoiceYear:0}])).toThrow("month and year")
 })
 it("supports multiple billing rows for one product line", () => { expect(() => validateBillingSchedule([row,{...row,title:"Balance"}])).not.toThrow() })
 it("rejects empty schedules and invalid money", () => {
  expect(() => validateBillingSchedule([])).toThrow()
  for (const amount of ["NaN","-1","0","1.001"]) expect(() => validateBillingSchedule([{...row,amount}])).toThrow()
 })
 it("allows legacy invoiced RM 0.00 rows only via lockedZeroIds while rejecting unlocked RM 0.00 or negative rows", () => {
  expect(() => validateBillingSchedule([{ ...row, id: "inv-zero", amount: "0.00" }], { lockedZeroIds: new Set(["inv-zero"]) })).not.toThrow()
  expect(() => validateBillingSchedule([{ ...row, id: "inv-zero", amount: "-1.00" }], { lockedZeroIds: new Set(["inv-zero"]) })).toThrow()
  expect(() => validateBillingSchedule([{ ...row, id: "other-unlocked", amount: "0.00" }], { lockedZeroIds: new Set(["inv-zero"]) })).toThrow("positive amount")
  expect(() => validateBillingSchedule([{ ...row, amount: "0.00" }], { lockedZeroIds: new Set(["inv-zero"]) })).toThrow("positive amount")
 })
})

describe('quotation-item billing allocation',()=>{
 it('allocates header discounts with exact cents and creates one draft per item',()=>{
  const items=quotationItemAllocations([{id:'a',description:'Platform',lineSubtotal:'78'},{id:'b',description:'Integration',lineSubtotal:'17'}],'90')
  expect(items.map(item=>item.billingAmount)).toEqual(['73.89','16.11'])
  const rows=billingRowsFromQuotationItems(items)
  expect(rows.map(row=>row.quotationLineItemId)).toEqual(['a','b'])
  expect(rows.every(row=>!row.expectedInvoiceMonth && !row.expectedInvoiceYear)).toBe(true)
  expect(()=>validateQuotationItemAllocation(rows,items)).not.toThrow()
 })
 it('preserves a one-cent remainder and allows multiple instalments per item',()=>{
  const items=quotationItemAllocations([{id:'a',description:'A',lineSubtotal:'1'},{id:'b',description:'B',lineSubtotal:'1'},{id:'c',description:'C',lineSubtotal:'1'}],'1')
  expect(items.map(item=>item.billingAmount)).toEqual(['0.34','0.33','0.33'])
  const rows=billingRowsFromQuotationItems(items)
  expect(()=>validateQuotationItemAllocation([{...rows[0],amount:'0.10'},{...rows[0],amount:'0.24'},...rows.slice(1)],items)).not.toThrow()
  expect(()=>validateQuotationItemAllocation([{...rows[0],amount:'0.35'},{...rows[1],amount:'0.32'},rows[2]],items)).toThrow('Quotation item 1')
  expect(()=>validateQuotationItemAllocation([{...rows[0],quotationLineItemId:null},...rows.slice(1)],items)).toThrow('Select a quotation item')
 })
})

describe("flexible milestone % helpers, presets, and subaccount summary", () => {
  it("computes amounts and percentages cleanly and preserves cents on presets", () => {
    expect(amountFromPercent("1000.00", 30)).toBe("300.00")
    expect(percentFromAmount("1000.00", "300.00")).toBe("30")
    const rows = milestonePresetRows("100.00", "30-40-30", "March", 2027)
    expect(rows.map((r) => r.amount)).toEqual(["30.00", "40.00", "30.00"])
    const oddRows = milestonePresetRows("10.01", "50-50", "April", 2027)
    expect(oddRows.map((r) => r.amount)).toEqual(["5.00", "5.01"])
  })

  it("summarizes product vs milestone totals per subaccount", () => {
    const summary = summarizeMilestonesByAccount(
      [
        { accountId: "sub-a", amount: "600.00" },
        { accountId: "sub-b", amount: "400.00" },
      ],
      [
        { accountId: "sub-a", totalPrice: "550.00" },
        { accountId: "sub-b", totalPrice: "450.00" },
      ],
      [
        { id: "sub-a", name: "Branch A" },
        { id: "sub-b", name: "Branch B" },
      ]
    )
    expect(summary).toEqual([
      { accountId: "sub-a", accountName: "Branch A", productCents: 55000, milestoneCents: 60000, deltaCents: 5000 },
      { accountId: "sub-b", accountName: "Branch B", productCents: 45000, milestoneCents: 40000, deltaCents: -5000 },
    ])
  })
  it("puts unassigned rows under the deal's own customer instead of listing it twice", () => {
    expect(summarizeMilestonesByAccount(
      [{ accountId: "main", amount: "1000.00" }],
      [{ accountId: null, totalPrice: "1000.00" }],
      [{ id: "main", name: "Main" }, { id: "sub", name: "Sub" }],
      "Main",
      "main"
    )).toEqual([{ accountId: "main", accountName: "Main", productCents: 100000, milestoneCents: 100000, deltaCents: 0 }])
  })
})

import { summarizeMilestonesByProduct, formatRinggit } from "@/lib/billing-schedule"

describe("per-product balance (information only)", () => {
  const products = [
    { id: "training", description: "Training", totalPrice: "10000.00" },
    { id: "ps", description: "PS", totalPrice: "100000.00" },
  ]
  const ms = (title: string, amount: string, opportunityProductId: string | null) => ({
    title, amount, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027, opportunityProductId,
  })

  it("summarizeMilestonesByProduct returns milestone and product cents per product", () => {
    expect(summarizeMilestonesByProduct([ms("PS 1", "30000.00", "ps"), ms("Loose", "5.00", null)], products)).toEqual([
      { productId: "training", description: "Training", productCents: 1_000_000, milestoneCents: 0 },
      { productId: "ps", description: "PS", productCents: 10_000_000, milestoneCents: 3_000_000 },
    ])
  })

  it("formats ringgit with separators", () => {
    expect(formatRinggit(9_000_000)).toBe("RM 90,000.00")
    expect(formatRinggit(5)).toBe("RM 0.05")
  })
})

describe("conciseProductLabel", () => {
  it("prefers trimmed catalog productName over description", () => {
    expect(
      conciseProductLabel({
        productName: "  Tableau Creator  ",
        description: '"SV-8 Long CSV row\nSecond line"',
      })
    ).toBe("Tableau Creator")
  })

  it("uses the first non-empty line, strips wrapping quotes, and collapses spaces", () => {
    expect(
      conciseProductLabel({
        productName: "   ",
        description: '\n  "Annual   Maintenance   Module"  \nDetails follow',
      })
    ).toBe("Annual Maintenance Module")
  })

  it("truncates long labels with an ellipsis at maxLen", () => {
    const out = conciseProductLabel({ description: "X".repeat(120) }, 20)
    expect(out.length).toBeLessThanOrEqual(20)
    expect(out.endsWith("…")).toBe(true)
  })
})
