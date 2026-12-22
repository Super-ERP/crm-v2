/** These lists also gate each conditional trigger and panel, so stale URLs cannot select hidden work. */
export function funnelRecordTabs({milestoneVisible, projectsEnabled, financeEnabled, contractEnabled, qualificationEnabled = false}: {
  milestoneVisible: boolean; projectsEnabled: boolean; financeEnabled: boolean; contractEnabled: boolean; qualificationEnabled?: boolean
}): string[] {
  return ["products", "quotations", ...(milestoneVisible ? ["milestones"] : []),
    ...(qualificationEnabled ? ["qualification"] : []),
    ...(projectsEnabled ? ["projects"] : []), ...(financeEnabled ? ["costs"] : []),
    ...(contractEnabled ? ["contract"] : []), "activity", "documents"]
}
export function accountRecordTabs(projectsEnabled: boolean, hasProjectCodes: boolean): string[] {
  return ["contacts", "opportunities", "pipelines", ...(projectsEnabled ? ["projects"] : []),
    "quotations", "children", ...(hasProjectCodes ? ["project-codes"] : []), "activity", "documents"]
}
export function contactRecordTabs(projectsEnabled: boolean, hasProjectCodes: boolean): string[] {
  return ["pipelines", ...(projectsEnabled ? ["projects"] : []), ...(hasProjectCodes ? ["project-codes"] : []), "activity", "documents"]
}
export const OPPORTUNITY_RECORD_TABS = ["funnels", "activity", "quotations", "products", "analysis", "remarks", "documents"]
