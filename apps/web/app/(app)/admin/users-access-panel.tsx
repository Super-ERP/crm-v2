"use client"

import * as React from "react"
import { KeyIcon, LogOutIcon, MailPlusIcon, SearchIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge } from "@/components/status-badge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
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
import {
  revokePlatformApiKeyAction,
  revokePlatformInvitationAction,
  revokePlatformUserSessions,
} from "./actions"

function formatDate(value: Date | string | null): string {
  if (!value) return "Never"
  return new Date(value).toLocaleString()
}

export function UsersAccessPanel({
  users,
  pendingInvites,
  apiKeys,
  currentUserId,
  onChanged,
}: {
  users: PlatformUserRow[]
  pendingInvites: PlatformPendingInviteRow[]
  apiKeys: PlatformApiKeyRow[]
  currentUserId: string
  onChanged: () => void
}) {
  const [query, setQuery] = React.useState("")
  const [busyId, setBusyId] = React.useState<string | null>(null)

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

  return (
    <div className="grid gap-6">
      {/* Cross-org Users Directory */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Users &amp; Seats</CardTitle>
              <CardDescription>
                Cross-organization accounts, seat occupancy, roles, 2FA, and active
                sessions.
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
                                  {m.status})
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
                        {formatDate(u.lastLoginAt)}
                      </TableCell>
                      <TableCell className="text-right">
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
                          Revoke sessions
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Pending Invitations */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MailPlusIcon className="size-4" />
            Pending Invitations ({pendingInvites.length})
          </CardTitle>
          <CardDescription>
            Live invitations across all organizations. Unexpired invitations count
            against the deployment seat limit.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {pendingInvites.length === 0 ? (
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
                {pendingInvites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell className="font-medium">{invite.email}</TableCell>
                    <TableCell>{invite.tenantName}</TableCell>
                    <TableCell>{invite.roleName ?? "Default"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatDate(invite.expiresAt)}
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
          <CardTitle className="flex items-center gap-2">
            <KeyIcon className="size-4" />
            REST API Keys ({apiKeys.length})
          </CardTitle>
          <CardDescription>
            Active and revoked API keys across all organizations. Key secrets are
            hashed and never viewable.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {apiKeys.length === 0 ? (
            <EmptyState
              title="No API keys"
              description="No REST API keys have been issued."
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
                {apiKeys.map((k) => {
                  const expired = k.expired
                  const statusLabel = k.revokedAt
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
                        <StatusBadge status={statusKey} label={statusLabel} />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatDate(k.lastUsedAt)}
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
    </div>
  )
}
