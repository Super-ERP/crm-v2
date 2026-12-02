import { expect, it } from "vitest"
import {
  canSetQuotationPrimary,
  isPrimaryEligibleStatus,
  PRIMARY_ELIGIBLE_STATUSES,
} from "@/lib/quotation-primary"

it("allows only approved, sent, or accepted non-primary live quotations matching funnel rules", () => {
  expect(PRIMARY_ELIGIBLE_STATUSES).toEqual(["approved", "sent", "accepted"])

  for (const status of ["approved", "sent", "accepted"] as const) {
    expect(isPrimaryEligibleStatus(status)).toBe(true)
    expect(
      canSetQuotationPrimary(
        { isPrimary: false, status, deletedAt: null, currency: "MYR" },
        true,
        { funnelCurrency: "MYR", funnelStatus: "open" }
      )
    ).toBe(true)
  }

  for (const status of ["draft", "pending_approval", "rejected", "expired", "void"] as const) {
    expect(isPrimaryEligibleStatus(status)).toBe(false)
    expect(
      canSetQuotationPrimary(
        { isPrimary: false, status, deletedAt: null, currency: "MYR" },
        true,
        { funnelCurrency: "MYR", funnelStatus: "open" }
      )
    ).toBe(false)
  }

  expect(canSetQuotationPrimary({ isPrimary: false, status: "approved", deletedAt: null }, false)).toBe(false)
  expect(canSetQuotationPrimary({ isPrimary: false, status: "approved", deletedAt: new Date() }, true)).toBe(false)
  expect(canSetQuotationPrimary({ isPrimary: true, status: "approved", deletedAt: null }, true)).toBe(false)
  expect(
    canSetQuotationPrimary(
      { isPrimary: false, status: "approved", deletedAt: null, currency: "USD" },
      true,
      { funnelCurrency: "MYR" }
    )
  ).toBe(false)
  expect(
    canSetQuotationPrimary(
      { isPrimary: false, status: "approved", deletedAt: null, currency: "MYR" },
      true,
      { funnelCurrency: "MYR", funnelStatus: "lost" }
    )
  ).toBe(false)
})

it("keeps primary switchable on a Closed Won Funnel (decision 4)", () => {
  expect(
    canSetQuotationPrimary(
      { isPrimary: false, status: "approved", deletedAt: null, currency: "MYR" },
      true,
      { funnelCurrency: "MYR", funnelStatus: "won" }
    )
  ).toBe(true)
})
