/**
 * Whose reporting manager reviews a new Funnel.
 *
 * - "owner": someone (normally Sales Admin) creates it for a Sales owner, so the
 *   owner's manager reviews it. If the owner has no manager it is created directly.
 * - "creator": the usual route of the person creating it (their own manager, or
 *   direct when they approve Funnels and have nobody above them).
 *
 * A Manager creating for their own report would otherwise route to themselves,
 * and nobody can approve their own request, so that case uses the creator's route.
 */
export function funnelCreationRoute(input: {
  creatorMemberId: string | null
  ownerMemberId: string
  isSuperadmin: boolean
  managesAllRecords: boolean
  ownerApproverMemberId: string | null
}): "owner" | "creator" {
  if (!input.creatorMemberId || input.isSuperadmin || input.managesAllRecords) return "creator"
  if (input.ownerMemberId === input.creatorMemberId) return "creator"
  if (input.ownerApproverMemberId === input.creatorMemberId) return "creator"
  return "owner"
}
