import "server-only"
import type { Tx, ServerContext } from "@/lib/actions"
import { PERMISSIONS, type PermissionKey } from "@/lib/permissions"
import type { PagingOpts } from "./shared"
import { leadsList, leadsGet } from "./leads"
import { accountsList, accountsGet } from "./accounts"
import { personsList, personsGet } from "./persons"
import { opportunitiesList, opportunitiesGet } from "./opportunities"
import { funnelsList, funnelsGet } from "./funnels"
import { quotationsList, quotationsGet } from "./quotations"

// ---------------------------------------------------------------------------
// Resource registry — consumed by the UI server actions above AND (Task 4)
// the REST API v1 route handlers, so both paths share one implementation.
// ---------------------------------------------------------------------------

export type ApiResource = {
  permission: PermissionKey
  /** Signed runtime entitlement owner. Omit for core resources. */
  module?: import("@/lib/module-registry").ModuleId
  list(tx: Tx, ctx: ServerContext, opts: PagingOpts): Promise<{ rows: unknown[]; total: number }>
  get(tx: Tx, ctx: ServerContext, id: string): Promise<unknown | null>
}

export const API_RESOURCES: Record<string, ApiResource> = {
  leads: { permission: PERMISSIONS.LEAD_VIEW, list: leadsList, get: leadsGet },
  accounts: { permission: PERMISSIONS.ACCOUNT_VIEW, list: accountsList, get: accountsGet },
  persons: { permission: PERMISSIONS.PERSON_VIEW, list: personsList, get: personsGet },
  opportunities: {
    permission: PERMISSIONS.OPPORTUNITY_VIEW,
    list: opportunitiesList,
    get: opportunitiesGet,
  },
  funnels: { permission: PERMISSIONS.OPPORTUNITY_VIEW, list: funnelsList, get: funnelsGet },
  quotations: {
    permission: PERMISSIONS.QUOTATION_VIEW,
    list: quotationsList,
    get: quotationsGet,
  },
}
