/** Record page and label for each activity entity type. `opportunity` is a Funnel in storage. */
const FOLLOW_UP_TARGETS: Record<string, { path: string; label: string }> = {
  account: { path: "/accounts", label: "Account" },
  person: { path: "/persons", label: "Person" },
  lead: { path: "/leads", label: "Lead" },
  opportunity: { path: "/funnel", label: "Funnel" },
  opportunity_container: { path: "/opportunities", label: "Opportunity" },
  project: { path: "/projects", label: "Project" },
  finance_doc: { path: "/billing", label: "Finance document" },
}

export function followUpHref(target: { entityType: string; entityId: string }): string {
  const path = FOLLOW_UP_TARGETS[target.entityType]?.path
  return path ? `${path}/${target.entityId}` : "/dashboard"
}

export function followUpLabel(entityType: string): string {
  return FOLLOW_UP_TARGETS[entityType]?.label ?? entityType
}
