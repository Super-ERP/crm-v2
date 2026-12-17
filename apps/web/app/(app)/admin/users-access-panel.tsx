"use client"

import * as React from "react"
import {
  Building2Icon,
  CopyIcon,
  EyeIcon,
  KeyIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailPlusIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldOffIcon,
  Trash2Icon,
  UserCogIcon,
  UserPlusIcon,
} from "lucide-react"
import { toast } from "sonner"

import type { OrgRow } from "@/app/(app)/_shared/entity-actions"
import { EmptyState } from "@/components/empty-state"
import { StatusBadge, statusLabel } from "@/components/status-badge"
import { StatusCallout } from "@/components/status-callout"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { ChoiceChip } from "@/components/ui/choice-chip"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DIALOG_FORM_BODY_CLASS,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { showActionError } from "@/lib/show-action-error"
import type {
  PlatformApiKeyRow,
  PlatformPendingInviteRow,
  PlatformUserMembership,
  PlatformUserRow,
} from "@/server/services/platform-admin"
import type {
  PlatformOrgRoleOption,
  PlatformRateLimitRow,
  PlatformUserSessionRow,
} from "@/server/services/platform-admin-types"
import {
  addPlatformUserToOrgAction,
  clearRateLimitsAction,
  getUserSessionsAction,
  invitePlatformUserAction,
  listRateLimitsAction,
  removePlatformUserFromOrgAction,
  resetUserTwoFactorAction,
  revokePlatformApiKeyAction,
  revokePlatformInvitationAction,
  revokePlatformUserSessions,
  revokeSingleSessionAction,
  setPlatformUserMembershipStatusAction,
  setPlatformUserPasswordAction,
  updatePlatformUserProfileAction,
  updatePlatformUserRolesAction,
} from "./actions"
import { formatAdminDate } from "./format-utils"

function pickDefaultRoleId(roles: PlatformOrgRoleOption[] | undefined): string {
  if (!roles?.length) return ""
  const preferred =
    roles.find((r) => !r.isSystem && r.tierLevel < 100) ??
    roles.find((r) => r.name.toLowerCase() === "member") ??
    roles[roles.length - 1]
  return preferred?.id ?? roles[0]?.id ?? ""
}

function generateStrongPassword(length = 18): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*"
  const bytes = new Uint32Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]!).join("")
}

function sameRoleSelection(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const sortedA = [...new Set(a)].sort()
  const sortedB = [...new Set(b)].sort()
  if (sortedA.length !== sortedB.length) return false
  return sortedA.every((val, idx) => val === sortedB[idx])
}

export function UsersAccessPanel({
  users,
  pendingInvites,
  apiKeys,
  organizations,
  orgRoles,
  currentUserId,
  rateLimitCount,
  onChanged,
}: {
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
  organizations: OrgRow[]
  orgRoles: Record<string, PlatformOrgRoleOption[]>
  currentUserId: string
  rateLimitCount: number
  onChanged: () => void
}) {
  const [query, setQuery] = React.useState("")
  const [inviteQuery, setInviteQuery] = React.useState("")
  const [keyQuery, setKeyQuery] = React.useState("")
  const [busyId, setBusyId] = React.useState<string | null>(null)

  // Per-user session inspector modal
  const [sessionUser, setSessionUser] = React.useState<PlatformUserRow | null>(null)
  const [userSessions, setUserSessions] = React.useState<PlatformUserSessionRow[]>([])
  const [sessionsLoading, setSessionsLoading] = React.useState(false)

  // Reset 2FA confirmation modal
  const [reset2faUser, setReset2faUser] = React.useState<PlatformUserRow | null>(null)

  // Invite / add user modal
  const [inviteOpen, setInviteOpen] = React.useState(false)
  const [inviteEmail, setInviteEmail] = React.useState("")
  const [inviteOrgId, setInviteOrgId] = React.useState("")
  const [inviteRoleId, setInviteRoleId] = React.useState("")

  // Manage user & memberships modal
  const [manageUserId, setManageUserId] = React.useState<string | null>(null)
  const [editName, setEditName] = React.useState("")
  const [editBreakGlass, setEditBreakGlass] = React.useState(false)
  const [newPasswordInput, setNewPasswordInput] = React.useState("")
  const [draftRolesByMember, setDraftRolesByMember] = React.useState<
    Record<string, string[]>
  >({})
  const [addOrgId, setAddOrgId] = React.useState("")
  const [addOrgRoleIds, setAddOrgRoleIds] = React.useState<string[]>([])
  const [removeTarget, setRemoveTarget] = React.useState<{
    user: PlatformUserRow
    membership: PlatformUserMembership
  } | null>(null)

  // Auth rate-limit buckets
  const [rateLimits, setRateLimits] = React.useState<PlatformRateLimitRow[]>([])
  const [rateLimitsLoading, setRateLimitsLoading] = React.useState(false)

  const loadRateLimits = React.useCallback(async () => {
    setRateLimitsLoading(true)
    const res = await listRateLimitsAction()
    setRateLimitsLoading(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setRateLimits(res.data)
  }, [])

  React.useEffect(() => {
    if (rateLimitCount <= 0) return
    let cancelled = false
    void listRateLimitsAction().then((res) => {
      if (cancelled) return
      if (!res.ok) {
        showActionError(res)
        return
      }
      setRateLimits(res.data)
    })
    return () => {
      cancelled = true
    }
  }, [rateLimitCount])

  const visibleRateLimits = rateLimitCount > 0 ? rateLimits : []

  const filteredUsers = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      (u) =>
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.memberships.some((m) =>
          m.organizationName.toLowerCase().includes(q)
        )
    )
  }, [users, query])

  const filteredInvites = React.useMemo(() => {
    const q = inviteQuery.trim().toLowerCase()
    if (!q) return pendingInvites
    return pendingInvites.filter(
      (inv) =>
        inv.email.toLowerCase().includes(q) ||
        inv.tenantName.toLowerCase().includes(q) ||
        (inv.roleName ?? "").toLowerCase().includes(q)
    )
  }, [pendingInvites, inviteQuery])

  const filteredKeys = React.useMemo(() => {
    const q = keyQuery.trim().toLowerCase()
    if (!q) return apiKeys
    return apiKeys.filter(
      (k) =>
        k.name.toLowerCase().includes(q) ||
        k.keyPrefix.toLowerCase().includes(q) ||
        k.tenantName.toLowerCase().includes(q) ||
        k.userEmail.toLowerCase().includes(q)
    )
  }, [apiKeys, keyQuery])

  async function openSessionsModal(target: PlatformUserRow) {
    setSessionUser(target)
    setSessionsLoading(true)
    const res = await getUserSessionsAction(target.id)
    setSessionsLoading(false)
    if (!res.ok) {
      showActionError(res)
      setUserSessions([])
      return
    }
    setUserSessions(res.data)
  }

  async function handleRevokeOneSession(sessionId: string) {
    setBusyId(`single-session:${sessionId}`)
    const res = await revokeSingleSessionAction(sessionId)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Session revoked")
    setUserSessions((prev) => prev.filter((s) => s.id !== sessionId))
    onChanged()
  }

  async function handleRevokeSessions(target: PlatformUserRow) {
    setBusyId(`session:${target.id}`)
    const res = await revokePlatformUserSessions(target.id)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Revoked ${res.data.deletedCount} session(s) for ${target.email}`
    )
    if (sessionUser?.id === target.id) {
      setUserSessions([])
    }
    onChanged()
  }

  async function handleConfirmReset2fa() {
    if (!reset2faUser) return
    setBusyId(`2fa:${reset2faUser.id}`)
    const res = await resetUserTwoFactorAction(reset2faUser.id)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Reset 2FA for ${reset2faUser.email} (${res.data.clearedSessions} session(s) signed out)`
    )
    setReset2faUser(null)
    onChanged()
  }

  async function handleRevokeInvite(invite: PlatformPendingInviteRow) {
    setBusyId(`invite:${invite.id}`)
    const res = await revokePlatformInvitationAction(invite.tenantId, invite.id)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Revoked invitation for ${invite.email}`)
    onChanged()
  }

  async function handleRevokeApiKey(key: PlatformApiKeyRow) {
    setBusyId(`key:${key.id}`)
    const res = await revokePlatformApiKeyAction(key.tenantId, key.id)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Revoked API key "${key.name}"`)
    onChanged()
  }

  async function handleClearRateLimit(id?: string) {
    setBusyId(`rl:${id ?? "all"}`)
    const res = await clearRateLimitsAction(id)
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Cleared ${res.data.deletedCount} rate-limit bucket(s)`)
    void loadRateLimits()
    onChanged()
  }

  function openInviteModal() {
    const activeOrgs = organizations.filter((o) => o.status === "active" && o.tenantStatus === "active")
    const defaultOrg = activeOrgs[0] ?? organizations[0]
    const defaultOrgId = defaultOrg?.id ?? ""
    setInviteEmail("")
    setInviteOrgId(defaultOrgId)
    setInviteRoleId(pickDefaultRoleId(orgRoles[defaultOrgId]))
    setInviteOpen(true)
  }

  function openManageModal(target: PlatformUserRow) {
    const memberOrgIds = new Set(target.memberships.map((m) => m.organizationId))
    const availableOrgs = organizations.filter(
      (o) => o.status === "active" && o.tenantStatus === "active" && !memberOrgIds.has(o.id)
    )
    const firstAvailableOrgId = availableOrgs[0]?.id ?? ""
    const defaultRoleId = pickDefaultRoleId(orgRoles[firstAvailableOrgId])
    setManageUserId(target.id)
    setEditName(target.name)
    setEditBreakGlass(target.isBreakGlass)
    setNewPasswordInput("")
    setDraftRolesByMember(
      Object.fromEntries(target.memberships.map((m) => [m.memberId, [...m.roleIds]]))
    )
    setAddOrgId(firstAvailableOrgId)
    setAddOrgRoleIds(defaultRoleId ? [defaultRoleId] : [])
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!inviteEmail.trim() || !inviteOrgId || !inviteRoleId) return
    setBusyId("invite-user")
    const res = await invitePlatformUserAction({
      email: inviteEmail.trim(),
      organizationId: inviteOrgId,
      roleId: inviteRoleId,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    const orgName =
      organizations.find((o) => o.id === inviteOrgId)?.name ?? "organization"
    toast.success(
      res.data.invited
        ? `Sent invitation to ${inviteEmail.trim()} for ${orgName}`
        : `Added ${inviteEmail.trim()} directly to ${orgName}`
    )
    setInviteOpen(false)
    onChanged()
  }

  async function handleSaveUserProfile(e: React.FormEvent, target: PlatformUserRow) {
    e.preventDefault()
    setBusyId(`profile:${target.id}`)
    const res = await updatePlatformUserProfileAction({
      targetUserId: target.id,
      name: editName.trim(),
      ...(target.isSuperadmin || target.isVendorSupport
        ? {}
        : { isBreakGlass: editBreakGlass }),
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Updated profile for ${target.email}`)
    onChanged()
  }

  async function handleSetUserPassword(e: React.FormEvent, target: PlatformUserRow) {
    e.preventDefault()
    if (newPasswordInput.length < 12) {
      toast.error("Password must be at least 12 characters.")
      return
    }
    setBusyId(`password:${target.id}`)
    const res = await setPlatformUserPasswordAction({
      targetUserId: target.id,
      newPassword: newPasswordInput,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setNewPasswordInput("")
    toast.success(
      `Password updated for ${target.email} (${res.data.clearedSessions} session(s) signed out)`
    )
    onChanged()
  }

  function toggleDraftRole(memberId: string, roleId: string, baseRoleIds: string[]) {
    setDraftRolesByMember((prev) => {
      const current = prev[memberId] ?? baseRoleIds
      const exists = current.includes(roleId)
      const next = exists
        ? current.filter((id) => id !== roleId)
        : [...current, roleId]
      return { ...prev, [memberId]: next }
    })
  }

  async function handleSaveMemberRoles(
    membership: PlatformUserMembership,
    roleIds: string[]
  ) {
    if (roleIds.length === 0) {
      toast.error("Select at least one role.")
      return
    }
    setBusyId(`roles:${membership.memberId}`)
    const res = await updatePlatformUserRolesAction({
      organizationId: membership.organizationId,
      memberId: membership.memberId,
      roleIds,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Updated roles in ${membership.organizationName}`)
    onChanged()
  }

  async function handleToggleMembershipStatus(membership: PlatformUserMembership) {
    const nextStatus = membership.status === "disabled" ? "active" : "disabled"
    setBusyId(`status:${membership.memberId}`)
    const res = await setPlatformUserMembershipStatusAction({
      organizationId: membership.organizationId,
      memberId: membership.memberId,
      status: nextStatus,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `${nextStatus === "disabled" ? "Disabled" : "Activated"} membership in ${membership.organizationName}`
    )
    onChanged()
  }

  async function handleConfirmRemoveMembership() {
    if (!removeTarget) return
    const { membership } = removeTarget
    setBusyId(`remove:${membership.memberId}`)
    const res = await removePlatformUserFromOrgAction({
      organizationId: membership.organizationId,
      memberId: membership.memberId,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Removed membership from ${membership.organizationName}`)
    setRemoveTarget(null)
    onChanged()
  }

  async function handleAddUserToOrg(e: React.FormEvent, target: PlatformUserRow) {
    e.preventDefault()
    if (!addOrgId || addOrgRoleIds.length === 0) return
    setBusyId(`add-org:${target.id}`)
    const res = await addPlatformUserToOrgAction({
      userId: target.id,
      organizationId: addOrgId,
      roleIds: addOrgRoleIds,
    })
    setBusyId(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    const orgName =
      organizations.find((o) => o.id === addOrgId)?.name ?? "organization"
    toast.success(`Added ${target.email} to ${orgName}`)
    const memberOrgIds = new Set([
      ...target.memberships.map((m) => m.organizationId),
      addOrgId,
    ])
    const remaining = organizations.filter(
      (o) => o.status === "active" && o.tenantStatus === "active" && !memberOrgIds.has(o.id)
    )
    const nextOrgId = remaining[0]?.id ?? ""
    const nextDefaultRole = pickDefaultRoleId(orgRoles[nextOrgId])
    setAddOrgId(nextOrgId)
    setAddOrgRoleIds(nextDefaultRole ? [nextDefaultRole] : [])
    onChanged()
  }

  const manageUser = manageUserId
    ? users.find((u) => u.id === manageUserId) ?? null
    : null
  const activeOrgs = organizations.filter((o) => o.status === "active" && o.tenantStatus === "active")
  const inviteOrgItems = activeOrgs.map((o) => ({ value: o.id, label: o.name }))
  const inviteRolesForOrg = orgRoles[inviteOrgId] ?? []
  const inviteRoleItems = inviteRolesForOrg.map((r) => ({
    value: r.id,
    label: `${r.name} (Tier ${r.tierLevel})`,
  }))
  const manageMemberOrgIds = new Set(
    manageUser?.memberships.map((m) => m.organizationId) ?? []
  )
  const availableOrgsForManage = activeOrgs.filter(
    (o) => !manageMemberOrgIds.has(o.id)
  )
  const addOrgItems = availableOrgsForManage.map((o) => ({
    value: o.id,
    label: o.name,
  }))
  const effectiveAddOrgId = availableOrgsForManage.some((o) => o.id === addOrgId)
    ? addOrgId
    : availableOrgsForManage[0]?.id ?? ""
  const addOrgRolesList = orgRoles[effectiveAddOrgId] ?? []

  return (
    <div className="grid gap-6">
      {/* Cross-org Users Directory */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Users &amp; Seats</CardTitle>
              <CardDescription>
                Cross-organization accounts, seat occupancy, roles, passwords, 2FA
                recovery, and active sessions.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by name, email, or org…"
                  className="pl-8"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={activeOrgs.length === 0}
                onClick={openInviteModal}
              >
                <UserPlusIcon className="size-3.5" />
                Invite / Add User
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {filteredUsers.length === 0 ? (
            <EmptyState
              title="No matching users"
              description="Try clearing the search query."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Seat</TableHead>
                  <TableHead>Organizations &amp; Roles</TableHead>
                  <TableHead>Security</TableHead>
                  <TableHead>Sessions</TableHead>
                  <TableHead>Last Login</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUserId
                  return (
                    <TableRow key={u.id}>
                      <TableCell>
                        <div className="font-medium">{u.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {u.email}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {u.isSuperadmin ? (
                            <Badge variant="default">Platform Master</Badge>
                          ) : null}
                          {u.isBreakGlass ? (
                            <Badge variant="secondary">Break Glass</Badge>
                          ) : null}
                          {u.isVendorSupport ? (
                            <Badge variant="outline">Support</Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          status={u.seatConsuming ? "active" : "draft"}
                          label={u.seatConsuming ? "Occupied" : "Exempt"}
                        />
                      </TableCell>
                      <TableCell>
                        {u.memberships.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            No memberships
                          </span>
                        ) : (
                          <div className="grid gap-1">
                            {u.memberships.map((m) => (
                              <div key={m.memberId} className="text-xs">
                                <span className="font-medium">
                                  {m.organizationName}
                                </span>{" "}
                                <span className="text-muted-foreground">
                                  ({m.roleNames.join(", ") || "Member"} ·{" "}
                                  {statusLabel(m.status)})
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={u.twoFactorEnabled ? "secondary" : "outline"}>
                          {u.twoFactorEnabled ? "2FA on" : "2FA off"}
                        </Badge>
                      </TableCell>
                      <TableCell>{u.activeSessions}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatAdminDate(u.lastLoginAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openManageModal(u)}
                          >
                            <UserCogIcon className="size-3.5" />
                            Manage
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={u.activeSessions === 0}
                            onClick={() => void openSessionsModal(u)}
                          >
                            <EyeIcon className="size-3.5" />
                            Sessions
                          </Button>
                          {!isSelf && !u.isSuperadmin && u.twoFactorEnabled ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setReset2faUser(u)}
                            >
                              <ShieldOffIcon className="size-3.5" />
                              Reset 2FA
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={
                              isSelf ||
                              u.activeSessions === 0 ||
                              busyId === `session:${u.id}`
                            }
                            onClick={() => void handleRevokeSessions(u)}
                          >
                            <LogOutIcon className="size-3.5" />
                            Revoke all
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Auth Rate-Limit Lockouts */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ShieldAlertIcon className="size-4" />
                Auth Rate-Limit Lockouts ({visibleRateLimits.length})
              </CardTitle>
              <CardDescription>
                Inspect active sign-in or 2FA throttle counters and unlock stuck accounts
                or IP addresses.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadRateLimits()}
                disabled={rateLimitsLoading}
              >
                <RefreshCwIcon
                  className={`size-3.5 ${rateLimitsLoading ? "animate-spin" : ""}`}
                />
                Load buckets
              </Button>
              {visibleRateLimits.length > 0 ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={busyId === "rl:all"}
                  onClick={() => void handleClearRateLimit()}
                >
                  Clear all lockouts
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {visibleRateLimits.length === 0 ? (
            <EmptyState
              title="No active lockouts"
              description="Authentication rate-limit buckets are clear."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Throttle Key</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Last Request</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRateLimits.map((rl) => (
                  <TableRow key={rl.id}>
                    <TableCell className="font-mono text-xs break-all">
                      {rl.key}
                    </TableCell>
                    <TableCell className="text-xs font-medium">{rl.count}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatAdminDate(rl.lastRequestAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busyId === `rl:${rl.id}`}
                        onClick={() => void handleClearRateLimit(rl.id)}
                      >
                        Clear
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Pending Invitations */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <MailPlusIcon className="size-4" />
                Pending Invitations ({filteredInvites.length})
              </CardTitle>
              <CardDescription>
                Live invitations across all organizations. Unexpired invitations count
                against the deployment seat limit.
              </CardDescription>
            </div>
            {pendingInvites.length > 0 ? (
              <div className="relative w-full sm:w-64">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={inviteQuery}
                  onChange={(e) => setInviteQuery(e.target.value)}
                  placeholder="Filter invites…"
                  className="pl-8"
                />
              </div>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {filteredInvites.length === 0 ? (
            <EmptyState
              title="No pending invitations"
              description="All invited users have joined or expired."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Organization</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredInvites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell className="font-medium">{invite.email}</TableCell>
                    <TableCell>{invite.tenantName}</TableCell>
                    <TableCell>{invite.roleName ?? "Default"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatAdminDate(invite.expiresAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        disabled={busyId === `invite:${invite.id}`}
                        onClick={() => void handleRevokeInvite(invite)}
                      >
                        <Trash2Icon className="size-3.5" />
                        Revoke
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Global API Keys */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <KeyIcon className="size-4" />
                REST API Keys ({filteredKeys.length})
              </CardTitle>
              <CardDescription>
                Active and revoked API keys across all organizations. Key secrets are
                hashed and never viewable.
              </CardDescription>
            </div>
            {apiKeys.length > 0 ? (
              <div className="relative w-full sm:w-64">
                <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  value={keyQuery}
                  onChange={(e) => setKeyQuery(e.target.value)}
                  placeholder="Filter keys…"
                  className="pl-8"
                />
              </div>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {filteredKeys.length === 0 ? (
            <EmptyState
              title="No API keys"
              description="No REST API keys match your filter."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name &amp; Prefix</TableHead>
                  <TableHead>Organization</TableHead>
                  <TableHead>Member</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Last Used</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredKeys.map((k) => {
                  const expired = k.expired
                  const labelText = k.revokedAt
                    ? "Revoked"
                    : expired
                      ? "Expired"
                      : "Active"
                  const statusKey = k.revokedAt
                    ? "disabled"
                    : expired
                      ? "expired"
                      : "active"
                  return (
                    <TableRow key={k.id}>
                      <TableCell>
                        <div className="font-medium">{k.name}</div>
                        <code className="text-xs text-muted-foreground">
                          {k.keyPrefix}…
                        </code>
                      </TableCell>
                      <TableCell>{k.tenantName}</TableCell>
                      <TableCell>
                        <div className="text-xs font-medium">{k.userName}</div>
                        <div className="text-xs text-muted-foreground">
                          {k.userEmail}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={statusKey} label={labelText} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatAdminDate(k.lastUsedAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        {!k.revokedAt ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            disabled={busyId === `key:${k.id}`}
                            onClick={() => void handleRevokeApiKey(k)}
                          >
                            <Trash2Icon className="size-3.5" />
                            Revoke
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Active Sessions Inspector Modal */}
      <Dialog open={sessionUser !== null} onOpenChange={(o) => !o && setSessionUser(null)}>
        <DialogContent size="wide">
          <DialogHeader>
            <DialogTitle>Active Sessions — {sessionUser?.name}</DialogTitle>
            <DialogDescription>{sessionUser?.email}</DialogDescription>
          </DialogHeader>
          {sessionsLoading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Loading sessions…
            </p>
          ) : userSessions.length === 0 ? (
            <EmptyState
              title="No active sessions"
              description="This user currently has no unexpired sessions."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>IP &amp; User Agent</TableHead>
                  <TableHead>Active Organization</TableHead>
                  <TableHead>Created / Expires</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {userSessions.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="max-w-xs text-xs">
                      <div className="font-mono font-medium">
                        {s.ipAddress || "Unknown IP"}
                      </div>
                      <div className="truncate text-muted-foreground">
                        {s.userAgent || "—"}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {s.activeOrganizationName || "Unscoped"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      <div>Created: {formatAdminDate(s.createdAt)}</div>
                      <div>Expires: {formatAdminDate(s.expiresAt)}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        disabled={
                          sessionUser?.id === currentUserId && userSessions.length <= 1
                            ? false
                            : busyId === `single-session:${s.id}`
                        }
                        onClick={() => void handleRevokeOneSession(s.id)}
                      >
                        <LogOutIcon className="size-3.5" />
                        Revoke
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setSessionUser(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset User 2FA Confirmation */}
      <AlertDialog
        open={reset2faUser !== null}
        onOpenChange={(o) => !o && !busyId?.startsWith("2fa:") && setReset2faUser(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset 2FA for {reset2faUser?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              Clears stored TOTP secrets and backup codes, disables two-factor protection
              until re-enrolled, and signs out all active sessions for this user.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(busyId?.startsWith("2fa:"))}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={Boolean(busyId?.startsWith("2fa:"))}
              onClick={() => void handleConfirmReset2fa()}
            >
              {busyId?.startsWith("2fa:") ? "Resetting…" : "Reset 2FA & sign out"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Invite / Add User Dialog */}
      <Dialog
        open={inviteOpen}
        onOpenChange={(open) => {
          if (!open && busyId !== "invite-user") setInviteOpen(false)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Invite or Add User to Organization</DialogTitle>
            <DialogDescription>
              Existing users are added directly with the selected role; new emails receive a
              seat-reserved organization invitation.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleInviteSubmit(e)} className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="platform-invite-email">Email address</Label>
              <Input
                id="platform-invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="user@company.com"
                disabled={busyId === "invite-user"}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="platform-invite-org">Organization</Label>
              <Select
                value={inviteOrgId}
                onValueChange={(val) => {
                  const nextOrg = val ?? ""
                  setInviteOrgId(nextOrg)
                  setInviteRoleId(pickDefaultRoleId(orgRoles[nextOrg]))
                }}
                items={inviteOrgItems}
              >
                <SelectTrigger id="platform-invite-org" width="full">
                  <SelectValue placeholder="Choose organization…" />
                </SelectTrigger>
                <SelectContent>
                  {inviteOrgItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="platform-invite-role">Role</Label>
              <Select
                value={inviteRoleId}
                onValueChange={(val) => setInviteRoleId(val ?? "")}
                items={inviteRoleItems}
              >
                <SelectTrigger id="platform-invite-role" width="full">
                  <SelectValue placeholder="Choose role…" />
                </SelectTrigger>
                <SelectContent>
                  {inviteRoleItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busyId === "invite-user"}
                onClick={() => setInviteOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  busyId === "invite-user" ||
                  !inviteEmail.trim() ||
                  !inviteOrgId ||
                  !inviteRoleId
                }
              >
                {busyId === "invite-user" ? "Submitting…" : "Invite / Add User"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Manage User & Cross-Org Memberships Dialog */}
      <Dialog
        open={manageUser !== null}
        onOpenChange={(open) => {
          if (!open && busyId === null) setManageUserId(null)
        }}
      >
        <DialogContent size="wide">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <UserCogIcon className="size-4" />
              <span>Manage {manageUser?.email ?? "User"}</span>
              {manageUser?.isSuperadmin ? (
                <Badge variant="default">Platform Master</Badge>
              ) : null}
              {manageUser?.isVendorSupport ? (
                <Badge variant="outline">Vendor Support</Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              Edit identity profile, set credentials, and administer cross-organization
              memberships and roles.
            </DialogDescription>
          </DialogHeader>

          {manageUser ? (
            <div className={DIALOG_FORM_BODY_CLASS}>
              {/* Section 1: Profile & Break Glass */}
              <form
                onSubmit={(e) => void handleSaveUserProfile(e, manageUser)}
                className="grid gap-3 rounded-lg border p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">Profile &amp; Access Flags</p>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge
                      variant={manageUser.emailVerified ? "secondary" : "outline"}
                    >
                      {manageUser.emailVerified ? "Email verified" : "Unverified"}
                    </Badge>
                    <Badge
                      variant={manageUser.hasPasswordAccount ? "secondary" : "outline"}
                    >
                      {manageUser.hasPasswordAccount ? "Password enabled" : "SSO only"}
                    </Badge>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor="manage-user-name">Display name</Label>
                    <Input
                      id="manage-user-name"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={100}
                      disabled={busyId === `profile:${manageUser.id}`}
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-md border px-3 py-2">
                    <div className="pr-2">
                      <p className="text-xs font-medium">Break Glass Seat Exemption</p>
                      <p className="text-[11px] text-muted-foreground">
                        Exempt from org seat cap
                      </p>
                    </div>
                    <Switch
                      checked={editBreakGlass}
                      onCheckedChange={setEditBreakGlass}
                      disabled={
                        manageUser.isSuperadmin ||
                        manageUser.isVendorSupport ||
                        manageUser.id === currentUserId ||
                        busyId === `profile:${manageUser.id}`
                      }
                      aria-label="Break Glass Seat Exemption"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!editName.trim() || busyId === `profile:${manageUser.id}`}
                  >
                    {busyId === `profile:${manageUser.id}`
                      ? "Saving…"
                      : "Save profile"}
                  </Button>
                </div>
              </form>

              {/* Section 2: Set / Reset Password */}
              <form
                onSubmit={(e) => void handleSetUserPassword(e, manageUser)}
                className="grid gap-3 rounded-lg border p-3"
              >
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <KeyRoundIcon className="size-4" />
                    Set / Reset Password
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Sets a credential password (12–128 chars) and revokes all active
                    sessions for this user.
                  </p>
                </div>
                {manageUser.id === currentUserId || manageUser.isSuperadmin ? (
                  <StatusCallout tone="info">
                    Platform Master credentials cannot be overwritten from this dialog.
                  </StatusCallout>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="text"
                      autoComplete="new-password"
                      value={newPasswordInput}
                      onChange={(e) => setNewPasswordInput(e.target.value)}
                      placeholder="New password (min 12 characters)…"
                      className="min-w-48 flex-1 font-mono text-xs"
                      disabled={busyId === `password:${manageUser.id}`}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setNewPasswordInput(generateStrongPassword())}
                    >
                      Generate
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!newPasswordInput}
                      onClick={() => {
                        void navigator.clipboard?.writeText(newPasswordInput)
                        toast.success("Password copied")
                      }}
                    >
                      <CopyIcon className="size-3.5" />
                      Copy
                    </Button>
                    <Button
                      type="submit"
                      variant="destructive"
                      size="sm"
                      disabled={
                        newPasswordInput.length < 12 ||
                        busyId === `password:${manageUser.id}`
                      }
                    >
                      {busyId === `password:${manageUser.id}`
                        ? "Updating…"
                        : "Set Password"}
                    </Button>
                  </div>
                )}
              </form>

              {/* Section 3: Organization Memberships */}
              <div className="grid gap-3 rounded-lg border p-3">
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  <Building2Icon className="size-4" />
                  Organization Memberships ({manageUser.memberships.length})
                </p>

                {manageUser.memberships.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    This user has no organization memberships.
                  </p>
                ) : (
                  <div className="grid gap-3">
                    {manageUser.memberships.map((m) => {
                      const availableRoles = orgRoles[m.organizationId] ?? []
                      const selectedRoleIds =
                        draftRolesByMember[m.memberId] ?? m.roleIds
                      const rolesDirty = !sameRoleSelection(selectedRoleIds, m.roleIds)
                      const memberBusy =
                        busyId === `roles:${m.memberId}` ||
                        busyId === `status:${m.memberId}` ||
                        busyId === `remove:${m.memberId}`
                      return (
                        <div
                          key={m.memberId}
                          className="grid gap-2.5 rounded-md border bg-muted/20 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium">
                                {m.organizationName}
                              </span>
                              <StatusBadge
                                status={m.status}
                                label={statusLabel(m.status)}
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={
                                  manageUser.isSuperadmin ||
                                  !rolesDirty ||
                                  selectedRoleIds.length === 0 ||
                                  memberBusy
                                }
                                onClick={() =>
                                  void handleSaveMemberRoles(m, selectedRoleIds)
                                }
                              >
                                {busyId === `roles:${m.memberId}`
                                  ? "Saving…"
                                  : "Save roles"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={manageUser.isSuperadmin || memberBusy}
                                onClick={() => void handleToggleMembershipStatus(m)}
                              >
                                {busyId === `status:${m.memberId}`
                                  ? "Updating…"
                                  : m.status === "disabled"
                                    ? "Activate"
                                    : "Disable"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="text-destructive hover:text-destructive"
                                disabled={manageUser.isSuperadmin || memberBusy}
                                onClick={() =>
                                  setRemoveTarget({ user: manageUser, membership: m })
                                }
                              >
                                <Trash2Icon className="size-3.5" />
                                Remove
                              </Button>
                            </div>
                          </div>
                          {availableRoles.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {availableRoles.map((role) => (
                                <ChoiceChip
                                  key={role.id}
                                  selected={selectedRoleIds.includes(role.id)}
                                  disabled={manageUser.isSuperadmin || memberBusy}
                                  onClick={() =>
                                    toggleDraftRole(m.memberId, role.id, m.roleIds)
                                  }
                                >
                                  {role.name}
                                </ChoiceChip>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}

                {!manageUser.isSuperadmin &&
                !manageUser.isVendorSupport &&
                availableOrgsForManage.length > 0 ? (
                  <form
                    onSubmit={(e) => void handleAddUserToOrg(e, manageUser)}
                    className="grid gap-2.5 border-t pt-3"
                  >
                    <p className="text-xs font-medium text-muted-foreground">
                      Add to Another Organization
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-48 flex-1">
                        <Select
                          value={effectiveAddOrgId}
                          onValueChange={(val) => {
                            const nextOrg = val ?? ""
                            const nextDefault = pickDefaultRoleId(orgRoles[nextOrg])
                            setAddOrgId(nextOrg)
                            setAddOrgRoleIds(nextDefault ? [nextDefault] : [])
                          }}
                          items={addOrgItems}
                        >
                          <SelectTrigger width="full">
                            <SelectValue placeholder="Choose organization…" />
                          </SelectTrigger>
                          <SelectContent>
                            {addOrgItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={
                          !effectiveAddOrgId ||
                          addOrgRoleIds.length === 0 ||
                          busyId === `add-org:${manageUser.id}`
                        }
                      >
                        <PlusIcon className="size-3.5" />
                        {busyId === `add-org:${manageUser.id}`
                          ? "Adding…"
                          : "Add to org"}
                      </Button>
                    </div>
                    {addOrgRolesList.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {addOrgRolesList.map((role) => (
                          <ChoiceChip
                            key={role.id}
                            selected={addOrgRoleIds.includes(role.id)}
                            onClick={() =>
                              setAddOrgRoleIds((prev) =>
                                prev.includes(role.id)
                                  ? prev.filter((id) => id !== role.id)
                                  : [...prev, role.id]
                              )
                            }
                          >
                            {role.name}
                          </ChoiceChip>
                        ))}
                      </div>
                    ) : null}
                  </form>
                ) : null}
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              onClick={() => setManageUserId(null)}
              disabled={busyId !== null}
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm Remove Organization Membership */}
      <AlertDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busyId?.startsWith("remove:")) setRemoveTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {removeTarget?.user.email} from{" "}
              {removeTarget?.membership.organizationName}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Deletes this organization membership and revokes active sessions scoped to{" "}
              <strong>{removeTarget?.membership.organizationName}</strong>. Blocked if the
              user is the sole active Owner or still owns CRM records.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(busyId?.startsWith("remove:"))}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={Boolean(busyId?.startsWith("remove:"))}
              onClick={() => void handleConfirmRemoveMembership()}
            >
              {busyId?.startsWith("remove:") ? "Removing…" : "Remove membership"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
