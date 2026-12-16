import { expect, it } from "vitest"
import { followUpHref, followUpLabel } from "@/lib/follow-up-href"

it.each([
  ["account", "/accounts/x", "Account"],
  ["person", "/persons/x", "Person"],
  ["lead", "/leads/x", "Lead"],
  ["opportunity", "/funnel/x", "Funnel"],
  ["opportunity_container", "/opportunities/x", "Opportunity"],
  ["project", "/projects/x", "Project"],
  ["finance_doc", "/billing/x", "Finance document"],
])("links a %s follow-up to its own record page", (entityType, href, label) => {
  expect(followUpHref({ entityType, entityId: "x" })).toBe(href)
  expect(followUpLabel(entityType)).toBe(label)
})

it("never builds a page path for an unknown record type", () => {
  expect(followUpHref({ entityType: "other", entityId: "x" })).toBe("/dashboard")
})
