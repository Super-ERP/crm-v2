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
})

import {
  summarizeMilestonesByProduct,
  validateProductAllocation,
  exceedsProductTotal,
  formatRinggit,
} from "@/lib/billing-schedule"

describe("per-product allocation", () => {
  const products = [
    { id: "training", description: "Training", totalPrice: "10000.00" },
    { id: "ps", description: "PS", totalPrice: "100000.00" },
  ]
  const ms = (title: string, amount: string, opportunityProductId: string | null) => ({
    title, amount, expectedInvoiceMonth: "March", expectedInvoiceYear: 2027, opportunityProductId,
  })

  it("passes when Training 10,000 = 1 row and PS 100,000 = 30k+40k+30k", () => {
    expect(() => validateProductAllocation([
      ms("Training", "10000.00", "training"),
      ms("PS 1", "30000.00", "ps"), ms("PS 2", "40000.00", "ps"), ms("PS 3", "30000.00", "ps"),
    ], products)).not.toThrow()
  })

  it("rejects a row without a product", () => {
    expect(() => validateProductAllocation([ms("Deposit", "10000.00", null), ms("PS", "100000.00", "ps")], products))
      .toThrow('Pick a product for milestone "Deposit".')
  })

  it("rejects PS at 90,000", () => {
    expect(() => validateProductAllocation([ms("Training", "10000.00", "training"), ms("PS", "90000.00", "ps")], products))
      .toThrow("PS: milestones total RM 90,000.00, must equal the product total RM 100,000.00 excluding tax.")
  })

  it("does nothing when the Funnel has no products", () => {
    expect(() => validateProductAllocation([ms("Deposit", "5.00", null)], [])).not.toThrow()
  })

  it("ignores zero-total products with no milestones", () => {
    expect(() => validateProductAllocation([ms("PS", "100000.00", "ps")], [
      { id: "free", description: "Free licence", totalPrice: "0.00" },
      { id: "ps", description: "PS", totalPrice: "100000.00" },
    ])).not.toThrow()
  })

  it("sums in cents without float drift", () => {
    expect(() => validateProductAllocation(
      [ms("a", "33.33", "x"), ms("b", "33.33", "x"), ms("c", "33.34", "x")],
      [{ id: "x", description: "X", totalPrice: "100.00" }],
    )).not.toThrow()
  })

  it("summarizeMilestonesByProduct returns milestone and product cents per product", () => {
    expect(summarizeMilestonesByProduct([ms("PS 1", "30000.00", "ps"), ms("Loose", "5.00", null)], products)).toEqual([
      { productId: "training", description: "Training", productCents: 1_000_000, milestoneCents: 0 },
      { productId: "ps", description: "PS", productCents: 10_000_000, milestoneCents: 3_000_000 },
    ])
  })

  it("exceedsProductTotal is true only above the product total", () => {
    expect(exceedsProductTotal(products, "ps", 6_000_000, 4_000_000)).toBe(false)
    expect(exceedsProductTotal(products, "ps", 6_000_000, 4_000_001)).toBe(true)
  })

  it("formats ringgit with separators", () => {
    expect(formatRinggit(9_000_000)).toBe("RM 90,000.00")
    expect(formatRinggit(5)).toBe("RM 0.05")
  })
})

import { billingRowsFromProducts } from "@/lib/billing-schedule"

describe("billingRowsFromProducts", () => {
  it("seeds one row per non-zero product with its total and link", () => {
    expect(billingRowsFromProducts([
      { id: "t", description: "Training", totalPrice: "10000", accountId: "sub" },
      { id: "f", description: "Free", totalPrice: "0.00" },
      { id: "p", description: "PS", totalPrice: "100000.5" },
    ])).toEqual([
      { title: "Training", amount: "10000.00", opportunityProductId: "t", accountId: "sub", expectedInvoiceMonth: "", expectedInvoiceYear: 0 },
      { title: "PS", amount: "100000.50", opportunityProductId: "p", accountId: null, expectedInvoiceMonth: "", expectedInvoiceYear: 0 },
    ])
  })
})

describe("per-product allocation against the stored plan", () => {
  const products = [
    { id: "y1", description: "Year 1", totalPrice: "184238.75" },
    { id: "y2", description: "Year 2", totalPrice: "231988.18" },
  ]
  const ms = (title: string, amount: string, opportunityProductId: string, expectedInvoiceMonth = "March") =>
    ({ title, amount, opportunityProductId, expectedInvoiceMonth, expectedInvoiceYear: 2026 })
  const stored = [ms("Y1", "184238.73", "y1"), ms("Y2", "231988.20", "y2")]

  it("lets a month-only edit through when products were already off by sen", () => {
    expect(() => validateProductAllocation([ms("Y1", "184238.73", "y1", "April"), ms("Y2", "231988.20", "y2")], products, stored)).not.toThrow()
  })

  it("still blocks a save that changes an off product to another wrong total", () => {
    expect(() => validateProductAllocation([ms("Y1", "184238.73", "y1"), ms("Y2", "231988.10", "y2")], products, stored))
      .toThrow("Year 2: milestones total RM 231,988.10, must equal the product total RM 231,988.18 excluding tax.")
  })
})
