import { describe, expect, it } from "vitest"
import { canUsePasswordLogin } from "@/lib/password-login-policy"

const master = {
  email: "owner@example.com",
  platformMasterEmail: "owner@example.com",
  isSuperadmin: true,
  isBreakGlass: false,
  twoFactorEnabled: false,
}

describe("password login policy", () => {
  it("allows the configured platform master", () => {
    expect(canUsePasswordLogin(master)).toBe(true)
  })

  it("requires the configured account to remain a superadmin", () => {
    expect(canUsePasswordLogin({ ...master, isSuperadmin: false })).toBe(false)
  })

  it("allows a separate MFA-protected break-glass account", () => {
    expect(canUsePasswordLogin({
      ...master,
      email: "recovery@example.com",
      isSuperadmin: false,
      isBreakGlass: true,
      twoFactorEnabled: true,
    })).toBe(true)
  })

  it("rejects ordinary password accounts", () => {
    expect(canUsePasswordLogin({ ...master, email: "user@example.com" })).toBe(false)
  })

  it("allows @demo.local accounts when deploymentEnv is staging", () => {
    expect(canUsePasswordLogin({
      ...master,
      email: "sales1@demo.local",
      isSuperadmin: false,
      deploymentEnv: "staging",
    })).toBe(true)
  })

  it("rejects @demo.local accounts when deploymentEnv is production or omitted", () => {
    expect(canUsePasswordLogin({
      ...master,
      email: "sales1@demo.local",
      isSuperadmin: false,
      deploymentEnv: "production",
    })).toBe(false)
    expect(canUsePasswordLogin({
      ...master,
      email: "sales1@demo.local",
      isSuperadmin: false,
    })).toBe(false)
  })

  it("rejects non-@demo.local ordinary accounts even on staging", () => {
    expect(canUsePasswordLogin({
      ...master,
      email: "user@quandatics.com",
      isSuperadmin: false,
      deploymentEnv: "staging",
    })).toBe(false)
  })
})
