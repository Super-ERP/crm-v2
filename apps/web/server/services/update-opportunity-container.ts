import "server-only"
import { assertProjectNatures } from "@/lib/project-nature"
import { and, eq, isNull, sql } from "drizzle-orm"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { opportunities, funnels, tenantSettings } from "@/db/schema"
import { ownsOrManages, canManageAllRecords } from "@/lib/access-scope"
import { manageableMemberIds } from "@/lib/write-scope"
import { recordChanges } from "@/server/services/changes/record"
import { recordPpvvcSyncChanges, updateOpportunityPpvvc } from "@/server/services/ppvvc"
import { normalizePpvvcPatch } from "@/lib/ppvvc"

export type OpportunityContainerUpdateInput = {
  description?: string | null
  // PPVVC "Analysis" block — source of truth on the container, cascaded to
  // every non-deleted child funnel (same pattern as project nature below).
  pain?: string | null
  power?: string | null
  vision?: string | null
  value?: string | null
  control?: string | null
  projectNatureCode?: string | null
  projectNatures?: string[] | null
  ownerContactId?: string | null
  ownerBudgetLimit?: string | null
  powerSponsorContactId?: string | null
  powerSponsorBudgetLimit?: string | null
  estimatedBudget?: string | null
  estimatedCloseDate?: string | null
  isRenewal?: boolean
  showDashboards?: boolean
  assignedPresales?: string | null
  competitor?: string | null
}


/** Update a scoped container inside the caller's existing tenant transaction. */
export async function updateOpportunityContainerInTransaction(tx: Tx, ctx: ServerContext, id: string, input: OpportunityContainerUpdateInput) {
const [existing] = await tx
  .select()
  .from(opportunities)
  .where(and(eq(opportunities.id, id), isNull(opportunities.deletedAt)))
  .limit(1)
if (!existing) throw new Error("Opportunity not found")

const manageable = await manageableMemberIds(tx, ctx)
if (!canManageAllRecords(ctx) && !ownsOrManages(manageable, existing.ownerMemberId)) {
  throw new Error("FORBIDDEN: not permitted on this Opportunity")
}

const ppvvcInput = normalizePpvvcPatch({
  pain: input.pain,
  power: input.power,
  vision: input.vision,
  value: input.value,
  control: input.control,
})
const cascade = {
  projectNatureCode:
    input.projectNatures !== undefined
      ? (input.projectNatures?.[0] ?? null)
      : input.projectNatureCode === undefined
        ? existing.projectNatureCode
        : input.projectNatureCode || null,
  projectNatures:
    input.projectNatures === undefined
      ? input.projectNatureCode === undefined ? existing.projectNatures : input.projectNatureCode ? [input.projectNatureCode] : null
      : input.projectNatures && input.projectNatures.length
        ? input.projectNatures
        : null,
}

if (input.projectNatures !== undefined || input.projectNatureCode !== undefined) {
  const natures = cascade.projectNatures?.length ? cascade.projectNatures : cascade.projectNatureCode ? [cascade.projectNatureCode] : []
  if (natures.length || existing.projectNatureCode || existing.projectNatures?.length) {
    const [settings] = await tx.select({ natures: tenantSettings.projectNatures }).from(tenantSettings).where(eq(tenantSettings.organizationId, ctx.tenantId)).limit(1)
    assertProjectNatures(natures, settings?.natures ?? [])
  }
}
const updated = {
  description:
    input.description === undefined ? existing.description : input.description || null,
  ...cascade,
  ownerContactId:
    input.ownerContactId === undefined
      ? existing.ownerContactId
      : input.ownerContactId || null,
  ownerBudgetLimit:
    input.ownerBudgetLimit === undefined
      ? existing.ownerBudgetLimit
      : input.ownerBudgetLimit || null,
  powerSponsorContactId:
    input.powerSponsorContactId === undefined
      ? existing.powerSponsorContactId
      : input.powerSponsorContactId || null,
  powerSponsorBudgetLimit:
    input.powerSponsorBudgetLimit === undefined
      ? existing.powerSponsorBudgetLimit
      : input.powerSponsorBudgetLimit || null,
  estimatedBudget:
    input.estimatedBudget === undefined
      ? existing.estimatedBudget
      : input.estimatedBudget || null,
  estimatedCloseDate:
    input.estimatedCloseDate === undefined
      ? existing.estimatedCloseDate
      : input.estimatedCloseDate || null,
  isRenewal: input.isRenewal ?? existing.isRenewal,
  showDashboards: input.showDashboards ?? existing.showDashboards,
  assignedPresales:
    input.assignedPresales === undefined
      ? existing.assignedPresales
      : input.assignedPresales || null,
  competitor:
    input.competitor === undefined ? existing.competitor : input.competitor || null,
  updatedAt: new Date(),
}

const hasPpvvcInput = Object.keys(ppvvcInput).length > 0
const syncedPpvvc = hasPpvvcInput
  ? await updateOpportunityPpvvc(tx, {
      opportunityId: id,
      tenantId: ctx.tenantId,
      values: ppvvcInput,
      actorId: ctx.userId,
    })
  : null
if (syncedPpvvc) await recordPpvvcSyncChanges(tx, ctx, syncedPpvvc)

await tx.update(opportunities).set(updated).where(eq(opportunities.id, id))

// Preserve projectNatureCode on child Funnels that already have a Project Code or are Closed Won.
await tx
  .update(funnels)
  .set({
    projectNatureCode: cascade.projectNatureCode,
    projectNatures: cascade.projectNatures,
    updatedAt: new Date(),
  })
  .where(
    and(
      eq(funnels.opportunityId, id),
      isNull(funnels.deletedAt),
      sql`${funnels.projectCode} is null`,
      sql`${funnels.status} <> 'won'`
    )
  )

await recordChanges(tx, ctx, {
  entityType: "opportunity",
  registryKey: "opportunity",
  entityId: id,
  before: existing,
  after: { ...existing, ...updated },
  subject: "Opportunity updated",
})
}
