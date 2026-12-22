import { describe, expect, it } from "vitest"
import { APPROVAL_KINDS, APPROVAL_TYPE_LABELS, approvalItemTitle, approvalObjectKind } from "@/lib/approval-queue"
import { APPROVALS_NAV_PERMISSIONS } from "@/lib/approvals-nav"
import { validateVoidDecision } from "@/lib/funnel-void"
import { validateConversionReview } from "@/lib/lead-conversion-approval"
import { createModuleMap, MODULE_IDS } from "@/lib/module-registry"
import { getPermissionGroups, PERMISSION_LABELS, PERMISSIONS, ROLE_TEMPLATES } from "@/lib/permissions"

describe("Wave 2 approvals, blockers & permission hygiene", () => {
  it("includes sales_order and reversal in the unified approval queue", () => {
    expect(APPROVAL_KINDS).toContain("sales_order")
    expect(APPROVAL_KINDS).toContain("reversal")
    expect(APPROVAL_TYPE_LABELS.sales_order).toBe("Sales Order")
    expect(APPROVAL_TYPE_LABELS.reversal).toBe("Reversal")
    expect(approvalObjectKind("sales_order")).toBe("salesOrder")
    expect(approvalObjectKind("reversal")).toBe("funnel")
    expect(
      approvalItemTitle({
        kind: "sales_order",
        id: "11111111-1111-4111-8111-111111111111",
        queueSortKey: "1",
        row: {
          id: "11111111-1111-4111-8111-111111111111",
          projectId: "p1",
          projectCode: "PC-1",
          projectName: "Alpha",
          soNumber: "SO-001",
          status: "submitted",
          notes: null,
          rejectReason: null,
          requesterMemberId: "m1",
          requesterName: "Sam",
          approverName: null,
          requestedAt: null,
          decidedAt: null,
          canApprove: true,
          canCancel: false,
        },
      })
    ).toBe("SO-001")
    expect(
      approvalItemTitle({
        kind: "reversal",
        id: "22222222-2222-4222-8222-222222222222",
        queueSortKey: "1",
        row: {
          id: "22222222-2222-4222-8222-222222222222",
          kind: "undo_won",
          entityId: "q1",
          entityLabel: "Q-001",
          entityHref: "/quotations/q1",
          funnelId: "f1",
          funnelName: "Deal",
          status: "pending",
          reason: "Fix",
          decisionNote: null,
          requesterMemberId: "m1",
          requesterName: "Sam",
          deciderName: null,
          requestedAt: null,
          decidedAt: null,
          canApprove: true,
          canCancel: false,
        },
      })
    ).toBe("Q-001")
  })

  it("hides dead delete/send permissions from matrix while preserving labels", () => {
    const groups = getPermissionGroups(createModuleMap(MODULE_IDS))
    const keys = new Set(groups.flatMap((g) => g.items.map((i) => i.key)))
    expect(keys.has(PERMISSIONS.LEAD_DELETE)).toBe(false)
    expect(keys.has(PERMISSIONS.QUOTATION_SEND)).toBe(false)
    expect(PERMISSION_LABELS.get(PERMISSIONS.LEAD_DELETE)).toBeTruthy()
    expect(PERMISSION_LABELS.get(PERMISSIONS.QUOTATION_SEND)).toBeTruthy()
    const dev = ROLE_TEMPLATES.find((r) => r.name === "Developer")
    expect(Array.isArray(dev?.permissions)).toBe(true)
    const devPerms = new Set(dev!.permissions as string[])
    expect(devPerms.has(PERMISSIONS.FINANCE_REVERSE)).toBe(false)
    expect(devPerms.has(PERMISSIONS.RECORD_VOID_APPROVE)).toBe(false)
  })

  it("syncs approvals nav permissions with page participation", () => {
    expect(APPROVALS_NAV_PERMISSIONS).toContain(PERMISSIONS.OPPORTUNITY_CREATE)
    expect(APPROVALS_NAV_PERMISSIONS).toContain(PERMISSIONS.SALES_ORDER_APPROVE)
    expect(APPROVALS_NAV_PERMISSIONS).toContain(PERMISSIONS.QUOTATION_ACCEPTANCE_UNDO)
    expect(APPROVALS_NAV_PERMISSIONS).toContain(PERMISSIONS.FINANCE_REVERSE)
    expect(APPROVALS_NAV_PERMISSIONS).not.toContain(PERMISSIONS.PAYMENT_MILESTONE_MANAGE)
  })

  it("allows Sales Admin Step 1 switch to an existing account", () => {
    const reviewed = validateConversionReview(
      {
        leadId: "l1",
        accountMode: "individual",
        newAccount: { registrationNumber: "123456" },
      },
      { existingAccountId: "acct-existing" }
    )
    expect(reviewed.accountMode).toBe("existing")
    expect(reviewed.existingAccountId).toBe("acct-existing")
    expect(reviewed.newAccount).toBeNull()
  })

  it("allows platform superadmin with null memberId to decide void requests", () => {
    expect(
      validateVoidDecision({ status: "pending", requesterMemberId: "m1" }, null, true, "")
    ).toBe("")
    expect(() =>
      validateVoidDecision({ status: "pending", requesterMemberId: "m1" }, "m1", true, "")
    ).toThrow(/own request/)
  })
})
