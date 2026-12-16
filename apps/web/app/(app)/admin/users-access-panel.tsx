"use client"

import * as React from "react"
import {
  EyeIcon,
  KeyIcon,
  LogOutIcon,
  MailPlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldOffIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge, statusLabel } from "@/components/status-badge"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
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
  PlatformUserRow,
} from "@/server/services/platform-admin"
import type {
  PlatformRateLimitRow,
  PlatformUserSessionRow,
} from "@/server/services/platform-admin-types"
import {
  clearRateLimitsAction,
  getUserSessionsAction,
  listRateLimitsAction,
  resetUserTwoFactorAction,
  revokePlatformApiKeyAction,
  revokePlatformInvitationAction,
  revokePlatformUserSessions,
  revokeSingleSessionAction,
} from "./actions"
import { formatAdminDate } from "./format-utils"

export function UsersAccessPanel({
  users,
  pendingInvites,
  apiKeys,
  currentUserId,
  rateLimitCount,
  onChanged,
}: {
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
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

  return (
    <div className="grid gap-6">
      {/* Cross-org Users Directory */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Users &amp; Seats</CardTitle>
              <CardDescription>
                Cross-organization accounts, seat occupancy, roles, 2FA recovery, and
                active sessions.
              </CardDescription>
            </div>
            <div className="relative w-full sm:w-64">
              <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter by name, email, or org…"
                className="pl-8"
              />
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
    </div>
  )
}
