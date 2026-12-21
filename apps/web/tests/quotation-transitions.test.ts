import { describe, expect, it } from "vitest"
import {
  assertQuotationTransition,
  quotationActionsFor,
  type QuotationPermissionSet,
} from "@/lib/quotation-transitions"

const fullPermissions: QuotationPermissionSet = {
  canUpdate: true,
  canApprove: true,
  canAccept: true,
}

describe("quotation approval state machine", () => {
  it("allows Draft to Pending Approval", () => {
    expect(() => assertQuotationTransition("draft", "pending_approval")).not.toThrow()
  })

  it("allows Pending Approval to Approved", () => {
    expect(() => assertQuotationTransition("pending_approval", "approved")).not.toThrow()
  })

  it("returns approval rejection to Draft", () => {
    expect(() => assertQuotationTransition("pending_approval", "draft")).not.toThrow()
  })

  it("allows explicit Approved reset to Draft", () => {
    expect(() => assertQuotationTransition("approved", "draft")).not.toThrow()
  })

  it("allows customer decisions directly from Approved (no sent step)", () => {
    expect(() => assertQuotationTransition("approved", "won")).not.toThrow()
    expect(() => assertQuotationTransition("approved", "rejected")).not.toThrow()
    expect(() => assertQuotationTransition("draft", "won")).toThrow(
      "Only approved quotations can be marked as Won"
    )
    expect(() => assertQuotationTransition("draft", "rejected")).toThrow(
      "Only approved quotations can be rejected by the customer"
    )
  })

  it("rejects transitions to removed sent status", () => {
    expect(() =>
      assertQuotationTransition("approved", "sent" as unknown as Parameters<typeof assertQuotationTransition>[1])
    ).toThrow()
    expect(() =>
      assertQuotationTransition("draft", "sent" as unknown as Parameters<typeof assertQuotationTransition>[1])
    ).toThrow()
  })

  it("exposes reject_customer and return_to_draft on Approved (Won goes through Mark as Won)", () => {
    expect(quotationActionsFor("approved", fullPermissions)).toEqual([
      "return_to_draft",
      "reject_customer",
    ])
    expect(
      quotationActionsFor("approved", {
        ...fullPermissions,
        canUpdate: false,
      })
    ).toEqual(["reject_customer"])
    expect(
      quotationActionsFor("approved", {
        ...fullPermissions,
        canUpdate: false,
        canAccept: false,
      })
    ).toEqual([])
    expect(quotationActionsFor("draft", { ...fullPermissions, canUpdate: false })).toEqual([])
  })
})
