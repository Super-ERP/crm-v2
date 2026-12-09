import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("production Caddyfile", () => {
  it("proxies application traffic without legacy internal-deployment blocking rules", () => {
    const caddyfile = readFileSync(
      resolve(process.cwd(), "../../deploy/client/Caddyfile"),
      "utf8"
    )
    expect(caddyfile).toContain("reverse_proxy web:3000")
    expect(caddyfile).not.toContain("/api/internal/deployment/")
    expect(caddyfile).not.toContain("@internal_deployment")
  })
})
