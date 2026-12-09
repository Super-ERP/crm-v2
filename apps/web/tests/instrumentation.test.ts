import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

const postgresMock = vi.hoisted(() => {
  const sql = Object.assign(
    vi.fn(async () => [{ rolsuper: false, rolbypassrls: false }]),
    { end: vi.fn(async () => undefined) },
  )
  return { connect: vi.fn(() => sql), sql }
})

vi.mock("postgres", () => ({ default: postgresMock.connect }))

import { register } from "@/instrumentation"
import { COMPILED_MODULE_MAP } from "@/lib/module-registry"

const keys = [
  "NEXT_RUNTIME",
  "NODE_ENV",
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "DEPLOYMENT_ENV",
  "ALLOW_UNRELEASED_MODULES",
] as const
const originalEnvironment = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

function validProductionEnvironment(): void {
  Object.assign(process.env, {
    NEXT_RUNTIME: "nodejs",
    NODE_ENV: "production",
    DATABASE_URL: "postgres://crm_app:test@db:5432/crm",
    BETTER_AUTH_SECRET: "production-test-secret-with-at-least-32-bytes",
    DEPLOYMENT_ENV: "production",
    ALLOW_UNRELEASED_MODULES: "false",
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  validProductionEnvironment()
})

afterAll(() => {
  for (const key of keys) {
    const value = originalEnvironment[key]
    if (value === undefined) delete process.env[key]
    else Object.assign(process.env, { [key]: value })
  }
})

describe("production startup deployment configuration", () => {
  it("accepts valid production configuration and verifies the non-superuser DB role", async () => {
    await expect(register()).resolves.toBeUndefined()
    expect(postgresMock.connect).toHaveBeenCalledOnce()
    expect(postgresMock.sql.end).toHaveBeenCalledOnce()
  })

  it("refuses ALLOW_UNRELEASED_MODULES=true in production but allows it in staging", async () => {
    process.env.ALLOW_UNRELEASED_MODULES = "true"
    await expect(register()).rejects.toThrow(
      "ALLOW_UNRELEASED_MODULES=true is forbidden when DEPLOYMENT_ENV is production."
    )

    process.env.DEPLOYMENT_ENV = "staging"
    await expect(register()).resolves.toBeUndefined()
  })
})

describe("module image startup invariants", () => {
  it("allows a dependency-closed reduced image in development", async () => {
    Object.assign(process.env, { NODE_ENV: "development" })
    const original = COMPILED_MODULE_MAP.documentation
    COMPILED_MODULE_MAP.documentation = false
    try {
      await expect(register()).resolves.toBeUndefined()
      expect(postgresMock.connect).not.toHaveBeenCalled()
    } finally {
      COMPILED_MODULE_MAP.documentation = original
    }
  })

  it("still rejects dependency-breaking compositions in development", async () => {
    Object.assign(process.env, { NODE_ENV: "development" })
    const original = COMPILED_MODULE_MAP.projects
    COMPILED_MODULE_MAP.projects = false
    try {
      await expect(register()).rejects.toThrow(
        'Module "salesOrders" is compiled but its dependency "projects" is omitted.'
      )
    } finally {
      COMPILED_MODULE_MAP.projects = original
    }
  })

  it("rejects a standard production image that omits any module", async () => {
    const original = COMPILED_MODULE_MAP.audit
    COMPILED_MODULE_MAP.audit = false
    try {
      await expect(register()).rejects.toThrow(
        'Standard production image omits module "audit".'
      )
    } finally {
      COMPILED_MODULE_MAP.audit = original
    }
  })
})
