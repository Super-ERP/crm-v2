/** These lists also gate each conditional trigger and panel, so stale URLs cannot select hidden work. */
export function funnelRecordTabs({milestoneVisible, contractEnabled, qualificationEnabled = false}: {
  milestoneVisible: boolean; contractEnabled: boolean; qualificationEnabled?: boolean
}): string[] {
  return ["products", "quotations", ...(milestoneVisible ? ["milestones"] : []),
    ...(qualificationEnabled ? ["qualification"] : []),
    ...(contractEnabled ? ["contract"] : []), "activity", "documents"]
}
export function accountRecordTabs(hasProjectCodes: boolean): string[] {
  return ["contacts", "opportunities", "pipelines",
    "quotations", "children", ...(hasProjectCodes ? ["project-codes"] : []), "activity", "documents"]
}
export function contactRecordTabs(hasProjectCodes: boolean): string[] {
  return ["pipelines", ...(hasProjectCodes ? ["project-codes"] : []), "activity", "documents"]
}
export const OPPORTUNITY_RECORD_TABS = ["funnels", "activity", "quotations", "products", "analysis", "remarks", "documents"]
