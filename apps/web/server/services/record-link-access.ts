import "server-only"
import { and, eq, inArray, isNull, or } from "drizzle-orm"
import { runInTenant, type Tx } from "@/db"
import { accounts, funnels, leads, opportunities, persons, products, projects, quotations } from "@/db/schema"
import { accountReadScope, ownerScope, visibleMemberIds } from "@/lib/access-scope"
import { getEntitledModuleMap } from "@/lib/modules.server"
import { PERMISSIONS, type PermissionKey } from "@/lib/permissions"
import { recordLinkKey, type LinkAccess, type LinkKind, type LinkRequest } from "@/lib/record-link-access"
import { requireContext, type ServerContext } from "@/lib/server-context"
import { activeProjectCodeFunnel } from "@/server/services/project-code-visibility"

const LINK_PERMISSION: Record<LinkKind, PermissionKey> = {
  account: PERMISSIONS.ACCOUNT_VIEW,
  person: PERMISSIONS.PERSON_VIEW,
  lead: PERMISSIONS.LEAD_VIEW,
  opportunity: PERMISSIONS.OPPORTUNITY_VIEW,
  funnel: PERMISSIONS.OPPORTUNITY_VIEW,
  quotation: PERMISSIONS.QUOTATION_VIEW,
  project: PERMISSIONS.PROJECT_VIEW,
  product: PERMISSIONS.PRODUCT_VIEW,
  projectCode: PERMISSIONS.OPPORTUNITY_VIEW,
}

async function openableIds(tx: Tx, ctx: ServerContext, kind: LinkKind, ids: string[], visible: string[] | null): Promise<string[]> {
  const read = async (): Promise<{ id: string | null }[]> => {
    switch (kind) {
      case "account":
        return tx.select({ id: accounts.id }).from(accounts)
          .where(and(inArray(accounts.id, ids), eq(accounts.tenantId, ctx.tenantId), isNull(accounts.deletedAt), accountReadScope(visible)))
      case "person":
        return tx.select({ id: persons.id }).from(persons).innerJoin(accounts, eq(persons.accountId, accounts.id))
          .where(and(inArray(persons.id, ids), eq(persons.tenantId, ctx.tenantId), isNull(persons.deletedAt), isNull(accounts.deletedAt),
            visible === null ? undefined : or(eq(accounts.accountType, "reseller"), ownerScope(accounts.ownerMemberId, visible))))
      case "lead":
        return tx.select({ id: leads.id }).from(leads)
          .where(and(inArray(leads.id, ids), eq(leads.tenantId, ctx.tenantId), isNull(leads.deletedAt), ownerScope(leads.ownerMemberId, visible)))
      case "opportunity":
        return tx.select({ id: opportunities.id }).from(opportunities)
          .where(and(inArray(opportunities.id, ids), eq(opportunities.tenantId, ctx.tenantId), isNull(opportunities.deletedAt), ownerScope(opportunities.ownerMemberId, visible)))
      case "funnel":
        return tx.select({ id: funnels.id }).from(funnels)
          .where(and(inArray(funnels.id, ids), eq(funnels.tenantId, ctx.tenantId), isNull(funnels.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
      case "quotation":
        return tx.select({ id: quotations.id }).from(quotations).innerJoin(funnels, eq(quotations.funnelId, funnels.id))
          .where(and(inArray(quotations.id, ids), eq(quotations.tenantId, ctx.tenantId), isNull(quotations.deletedAt), ownerScope(funnels.ownerMemberId, visible)))
      case "project":
        return tx.select({ id: projects.id }).from(projects)
          .where(and(inArray(projects.id, ids), eq(projects.tenantId, ctx.tenantId), isNull(projects.deletedAt), ownerScope(projects.ownerMemberId, visible)))
      case "product":
        return tx.select({ id: products.id }).from(products)
          .where(and(inArray(products.id, ids), eq(products.tenantId, ctx.tenantId), isNull(products.deletedAt)))
      case "projectCode": {
        // The code page opens from any active Funnel the viewer can see.
        const rows = await tx.selectDistinct({ code: funnels.projectCode, crossDeal: funnels.crossDealProjectCode }).from(funnels)
          .where(and(eq(funnels.tenantId, ctx.tenantId), activeProjectCodeFunnel(), ownerScope(funnels.ownerMemberId, visible),
            or(inArray(funnels.projectCode, ids), inArray(funnels.crossDealProjectCode, ids))))
        return rows.flatMap((row) => [{ id: row.code }, { id: row.crossDeal }]).filter((row) => row.id && ids.includes(row.id))
      }
    }
  }
  return (await read()).flatMap((row) => (row.id ? [row.id] : []))
}

/** Which of the requested records the viewer can open, using each detail page's own
 * permission, owner scope, tenant and not-voided rules. Decides links only, never access. */
export async function recordLinkAccess(tx: Tx, ctx: ServerContext, request: LinkRequest): Promise<LinkAccess> {
  const wanted = (Object.keys(request) as LinkKind[]).flatMap((kind) => {
    const ids = [...new Set((request[kind] ?? []).filter((id): id is string => !!id))]
    return ids.length && ctx.can(LINK_PERMISSION[kind]) ? [{ kind, ids }] : []
  })
  if (!wanted.length) return []
  const visible = await visibleMemberIds(tx, ctx)
  const access: string[] = []
  for (const { kind, ids } of wanted) {
    if (kind === "project" && !(await getEntitledModuleMap()).projects) continue
    for (const id of await openableIds(tx, ctx, kind, ids, visible)) access.push(recordLinkKey(kind, id))
  }
  return access
}

/** `recordLinkAccess` for server pages that are not already inside a tenant transaction. */
export async function pageLinkAccess(request: LinkRequest): Promise<LinkAccess> {
  if (!Object.values(request).some((ids) => ids?.some(Boolean))) return []
  const ctx = await requireContext()
  return runInTenant(ctx.tenantId, (tx) => recordLinkAccess(tx, ctx, request))
}
