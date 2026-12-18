import { PERMISSIONS, ROLE_TEMPLATES, type PermissionKey } from "./permissions"

export function isLockedOwnerRole(role: { isSystem: boolean; name: string }): boolean {
  return role.isSystem && role.name.trim().toLowerCase() === "owner"
}

export function canEditRolePermissions(
  role: { isSystem: boolean; name: string },
  actor: { isSuperadmin: boolean; isOwner: boolean }
): boolean {
  if (isLockedOwnerRole(role)) return false
  if (role.isSystem) return actor.isSuperadmin || actor.isOwner
  return true
}

export function getDefaultPermissionsForSystemRole(roleName: string): PermissionKey[] | null {
  const normalized = roleName.trim().toLowerCase()
  const template = ROLE_TEMPLATES.find((t) => t.name.trim().toLowerCase() === normalized)
  if (!template) return null
  if (template.permissions === "*") return Object.values(PERMISSIONS)
  return [...template.permissions]
}
