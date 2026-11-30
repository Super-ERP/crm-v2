import { describe, expect, it } from "vitest"
import { funnelCreationRoute } from "@/lib/funnel-creation-route"

const base = { creatorMemberId: "sales-admin", ownerMemberId: "rep", isSuperadmin: false, managesAllRecords: false, ownerApproverMemberId: "manager" }

describe("funnelCreationRoute", () => {
  it("sends a Funnel Sales Admin creates for a Sales owner to the owner's manager", () => {
    expect(funnelCreationRoute(base)).toBe("owner")
  })
  it("uses the creator's own route when they own the Funnel", () => {
    expect(funnelCreationRoute({ ...base, creatorMemberId: "rep" })).toBe("creator")
  })
  it("uses the creator's route when the owner's manager is the creator, so it never routes to themselves", () => {
    expect(funnelCreationRoute({ ...base, creatorMemberId: "manager" })).toBe("creator")
  })
  it("uses the creator's route for people who manage all records and for platform operators", () => {
    expect(funnelCreationRoute({ ...base, managesAllRecords: true })).toBe("creator")
    expect(funnelCreationRoute({ ...base, isSuperadmin: true })).toBe("creator")
  })
  it("still routes to the owner when the owner has no manager (the Funnel is then created directly)", () => {
    expect(funnelCreationRoute({ ...base, ownerApproverMemberId: null })).toBe("owner")
  })
})
