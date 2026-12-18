import { describe, expect, it } from "vitest"
import { PERMISSIONS } from "@/lib/permissions"
import {
  canEditRolePermissions,
  getDefaultPermissionsForSystemRole,
  isLockedOwnerRole,
} from "@/lib/role-permissions-policy"

describe("role-permissions-policy", () => {
  it("always locks the built-in Owner role", () => {
    const ownerRole = { isSystem: true, name: "Owner" }
    expect(isLockedOwnerRole(ownerRole)).toBe(true)
    expect(canEditRolePermissions(ownerRole, { isSuperadmin: true, isOwner: true })).toBe(false)
    expect(canEditRolePermissions({ isSystem: false, name: "Owner" }, { isSuperadmin: false, isOwner: false })).toBe(true)
  })

  it("allows Owner and Platform Admin to edit non-Owner system roles", () => {
    const repRole = { isSystem: true, name: "Rep" }
    const salesAdminRole = { isSystem: true, name: "Sales Admin" }
    expect(canEditRolePermissions(repRole, { isSuperadmin: true, isOwner: false })).toBe(true)
    expect(canEditRolePermissions(repRole, { isSuperadmin: false, isOwner: true })).toBe(true)
    expect(canEditRolePermissions(salesAdminRole, { isSuperadmin: false, isOwner: false })).toBe(false)
  })

  it("allows custom roles for any role manager", () => {
    const customRole = { isSystem: false, name: "Regional Manager" }
    expect(canEditRolePermissions(customRole, { isSuperadmin: false, isOwner: false })).toBe(true)
  })

  it("resolves default permissions for built-in system roles", () => {
    const repDefaults = getDefaultPermissionsForSystemRole("Rep")
    expect(repDefaults).not.toBeNull()
    expect(repDefaults).toContain(PERMISSIONS.QUOTATION_SEND)
    expect(repDefaults).toContain(PERMISSIONS.QUOTATION_ACCEPT)

    const adminDefaults = getDefaultPermissionsForSystemRole("Admin")
    expect(adminDefaults).not.toBeNull()
    expect(adminDefaults?.length).toBe(Object.values(PERMISSIONS).length)

    expect(getDefaultPermissionsForSystemRole("Nonexistent Role")).toBeNull()
  })
})
