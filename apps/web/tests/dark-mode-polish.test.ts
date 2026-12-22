import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

function listTsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listTsxFiles(full))
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      out.push(full)
    }
  }
  return out.sort()
}

describe("Dark-mode polish guards", () => {
  it("contains zero raw native <select> elements in app/(app) and components", () => {
    const root = process.cwd()
    const files = [
      ...listTsxFiles(path.join(root, "app/(app)")),
      ...listTsxFiles(path.join(root, "components")),
    ]
    const offenders: string[] = []
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8")
      if (/<select\b/.test(content)) {
        offenders.push(path.relative(root, file))
      }
    }
    expect(offenders).toEqual([])
  })

  it("declares light/dark color-scheme and dark-mode calendar picker styling in globals.css", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8")
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light;/)
    expect(css).toMatch(/\.dark\s*\{[^}]*color-scheme:\s*dark;/)
    expect(css).toContain('input[type="date"]')
    expect(css).toContain('.dark input[type="date"]')
    expect(css).toContain("::-webkit-calendar-picker-indicator")
  })

  it("uses underline TabsList variant=\"line\" across team, roles, and admin pages", () => {
    const root = process.cwd()
    const files = [
      "app/(app)/team/team-client.tsx",
      "app/(app)/team/roles/roles-manager.tsx",
      "app/(app)/admin/platform-admin-client.tsx",
      "app/(app)/admin/database-panel.tsx",
      "app/(app)/admin/storage-panel.tsx",
    ]
    for (const rel of files) {
      const content = fs.readFileSync(path.join(root, rel), "utf8")
      expect(content, rel).toContain('<TabsList variant="line"')
    }
  })
})
