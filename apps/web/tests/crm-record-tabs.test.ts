import { describe, expect, it } from "vitest"
import { accountRecordTabs, contactRecordTabs, funnelRecordTabs, OPPORTUNITY_RECORD_TABS } from "@/lib/crm-record-tabs"
import { recordTabValue } from "@/lib/record-tab"

describe("CRM record tab eligibility", () => {
  it("falls back to Activity for disabled or retired Funnel workspaces and accepts enabled workspaces", () => {
    for (const milestoneVisible of [false, true]) for (const contractEnabled of [false, true]) {
      const tabs = funnelRecordTabs({ milestoneVisible, contractEnabled })
      for (const [tab, enabled] of [["milestones", milestoneVisible], ["projects", false], ["costs", false], ["contract", contractEnabled]] as const) {
        expect(recordTabValue(`?tab=${tab}`, "activity", tabs)).toBe(enabled ? tab : "activity")
      }
    }
  })
  it("rejects retired Account/Contact projects tabs and absent project-code panels", () => {
    expect(recordTabValue("?tab=projects", "contacts", accountRecordTabs(false))).toBe("contacts")
    expect(recordTabValue("?tab=projects", "contacts", accountRecordTabs(true))).toBe("contacts")
    expect(recordTabValue("?tab=project-codes", "contacts", accountRecordTabs(false))).toBe("contacts")
    expect(recordTabValue("?tab=project-codes", "contacts", accountRecordTabs(true))).toBe("project-codes")
    expect(recordTabValue("?tab=project-codes", "pipelines", contactRecordTabs(false))).toBe("pipelines")
    expect(recordTabValue("?tab=project-codes", "pipelines", contactRecordTabs(true))).toBe("project-codes")
  })
  it("omits the retired contact Projects tab", () => {
    expect(contactRecordTabs(true)).not.toContain("projects")
    expect(recordTabValue("?tab=projects", "pipelines", contactRecordTabs(true))).toBe("pipelines")
  })
  it("rejects the nonexistent Opportunity history panel", () => {
    expect(recordTabValue("?tab=history", "funnels", OPPORTUNITY_RECORD_TABS)).toBe("funnels")
    expect(recordTabValue("?tab=analysis", "funnels", OPPORTUNITY_RECORD_TABS)).toBe("analysis")
  })
})
