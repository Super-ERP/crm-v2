import { describe, expect, it } from "vitest"
import {
  ACCOUNT_KINDS,
  accountKindFields,
  accountKindLabel,
  accountKindOf,
  convertedLeadAccountFields,
  isPureResellerAccount,
  normalizeCustomerStatus,
  PURE_RESELLER_DEAL_ERROR,
} from "@/lib/account-kind"

describe("account kind (JIE-116)", () => {
  it("offers the five allowed combinations, never Client and Prospect together", () => {
    expect(ACCOUNT_KINDS.map(kind => kind.label)).toEqual(["Client", "Prospect", "Reseller", "Reseller + Client", "Reseller + Prospect"])
  })
  it("round-trips every kind through its stored fields", () => {
    for (const kind of ACCOUNT_KINDS) expect(accountKindOf(accountKindFields(kind.value))).toBe(kind.value)
  })
  it("treats an end user with no status as a Prospect, but lets a reseller have neither", () => {
    expect(normalizeCustomerStatus("client", null)).toBe(false)
    expect(normalizeCustomerStatus(null, undefined)).toBe(false)
    expect(normalizeCustomerStatus("reseller", null)).toBeNull()
    expect(accountKindLabel({ accountType: "client", isCustomer: null })).toBe("Prospect")
    expect(accountKindLabel({ accountType: "reseller", isCustomer: true })).toBe("Reseller + Client")
  })
  it("rejects an unknown type", () => {
    expect(() => accountKindFields("partner")).toThrow("Choose an account type.")
  })
  it("identifies only pure Reseller accounts as blocked from owning deals directly", () => {
    expect(isPureResellerAccount({ accountType: "reseller", isCustomer: null })).toBe(true)
    expect(isPureResellerAccount({ accountType: "reseller", isCustomer: true })).toBe(false)
    expect(isPureResellerAccount({ accountType: "reseller", isCustomer: false })).toBe(false)
    expect(isPureResellerAccount({ accountType: "client", isCustomer: false })).toBe(false)
    expect(isPureResellerAccount({ accountType: null, isCustomer: undefined })).toBe(false)
    expect(PURE_RESELLER_DEAL_ERROR).toContain("End User Account")
  })
})

describe("convertedLeadAccountFields (JIE-116)", () => {
  it("makes a lead converted as a reseller a plain Reseller, and any other lead a Prospect", () => {
    expect(convertedLeadAccountFields("reseller")).toEqual({ accountType: "reseller", isCustomer: null })
    expect(accountKindLabel(convertedLeadAccountFields("reseller"))).toBe("Reseller")
    expect(convertedLeadAccountFields(undefined)).toEqual({ accountType: "client", isCustomer: false })
    expect(convertedLeadAccountFields("client")).toEqual({ accountType: "client", isCustomer: false })
  })
})
