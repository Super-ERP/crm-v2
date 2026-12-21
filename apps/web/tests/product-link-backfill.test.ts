import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { buildSalesforceIndex, chooseSourceQuotation, linkMilestone, migrationId } from "@/lib/product-link-backfill"

const QM = "bccf1c74-4f43-460e-ac00-e307062d9bb2"

describe("chooseSourceQuotation", () => {
  it("picks the Won quotation on a Won Funnel", () => {
    expect(chooseSourceQuotation({ status: "won" }, [
      { id: "old", status: "approved" }, { id: "won-q", status: "won" },
    ])).toEqual({ quotationId: "won-q", note: null })
  })
  it("falls back to an approved quotation on a Won Funnel when none is Won", () => {
    expect(chooseSourceQuotation({ status: "won" }, [{ id: "a", status: "approved" }]))
      .toEqual({ quotationId: "a", note: null })
  })
  it("returns null without any approved or won quotation", () => {
    expect(chooseSourceQuotation({ status: "open" }, [{ id: "d", status: "draft" }]))
      .toEqual({ quotationId: null, note: "no-source-quotation" })
  })
  it("uses an approved quotation on an open Funnel", () => {
    expect(chooseSourceQuotation({ status: "open" }, [{ id: "a", status: "approved" }]))
      .toEqual({ quotationId: "a", note: null })
  })
})

describe("linkMilestone", () => {
  const two = [{ id: "p1", quotationLineItemId: "l1" }, { id: "p2", quotationLineItemId: "l2" }]
  it("tier single", () => {
    expect(linkMilestone({ id: "m", quotationLineItemId: null, sfLineItemIds: [] }, [{ id: "p1", quotationLineItemId: "l1" }]))
      .toEqual({ productId: "p1", tier: "single" })
  })
  it("tier line", () => {
    expect(linkMilestone({ id: "m", quotationLineItemId: "l2", sfLineItemIds: [] }, two)).toEqual({ productId: "p2", tier: "line" })
  })
  it("tier salesforce", () => {
    expect(linkMilestone({ id: "m", quotationLineItemId: null, sfLineItemIds: ["other", "l1"] }, two)).toEqual({ productId: "p1", tier: "salesforce" })
  })
  it("tier review", () => {
    expect(linkMilestone({ id: "m", quotationLineItemId: null, sfLineItemIds: [] }, two)).toEqual({ productId: null, tier: "review" })
    expect(linkMilestone({ id: "m", quotationLineItemId: null, sfLineItemIds: [] }, [])).toEqual({ productId: null, tier: "review" })
  })
})

describe("buildSalesforceIndex", () => {
  it("maps ESMBHD Part 1 to its quotation line", () => {
    expect(migrationId(QM, "Payment_Milestone__c", "a08Mg00000fNsJRIA0")).toBe("ce588b30-7134-5821-bc21-d33253e11c6d")
    const index = buildSalesforceIndex(resolve(process.cwd(), "tests/fixtures/sf-esmbhd"), QM)
    expect(index.get("ce588b30-7134-5821-bc21-d33253e11c6d")).toEqual(["36dacbe8-7741-57f2-906f-b6874dc30172"])
    expect(index.get(migrationId(QM, "Payment_Milestone__c", "a08Mg00000fNdYvIAK"))).toBeUndefined()
  })
})
