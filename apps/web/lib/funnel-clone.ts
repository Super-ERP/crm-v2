export type FunnelClonePrefill = {
  sourceFunnelId: string
  opportunityId: string
  opportunityName: string | null
  accountId: string
  accountName: string | null
  name: string
  projectNatureCode: string
  projectNatures: string[]
  currency: string
  primaryPersonId: string
  projectYear: string
  isRenewal: boolean
  recognizedPercent: string
  description: string
  customFields: Record<string, string>
  estimatedAmount: ""
  expectedCloseDate: ""
}

export function buildCloneFunnelPrefill(source: {
  id: string
  opportunityId: string
  opportunityName: string | null
  accountId: string
  accountName: string | null
  name: string
  projectNatureCode: string | null
  projectNatures: string[] | null
  currency: string
  activePrimaryPersonId: string | null
  projectYear: number | null
  isRenewal: boolean
  recognizedPercent: string | null
  description: string | null
  customFields: Record<string, unknown> | null
}): FunnelClonePrefill {
  const natures =
    source.projectNatures && source.projectNatures.length > 0
      ? [...source.projectNatures]
      : source.projectNatureCode
        ? [source.projectNatureCode]
        : []
  const customFields: Record<string, string> = {}
  if (source.customFields) {
    for (const [key, value] of Object.entries(source.customFields)) {
      if (value !== null && value !== undefined) customFields[key] = String(value)
    }
  }
  return {
    sourceFunnelId: source.id,
    opportunityId: source.opportunityId,
    opportunityName: source.opportunityName,
    accountId: source.accountId,
    accountName: source.accountName,
    name: `${source.name.trim()} (Copy)`,
    projectNatureCode: natures[0] ?? "",
    projectNatures: natures,
    currency: source.currency,
    primaryPersonId: source.activePrimaryPersonId ?? "",
    projectYear: source.projectYear != null ? String(source.projectYear) : "",
    isRenewal: !!source.isRenewal,
    recognizedPercent: source.recognizedPercent != null ? String(source.recognizedPercent) : "",
    description: source.description ?? "",
    customFields,
    estimatedAmount: "",
    expectedCloseDate: "",
  }
}
