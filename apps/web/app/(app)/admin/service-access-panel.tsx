"use client"

import * as React from "react"
import {
  ActivityIcon,
  AlertTriangleIcon,
  LockIcon,
  LogOutIcon,
  MailCheckIcon,
  RefreshCwIcon,
  SaveIcon,
  ShieldOffIcon,
  UsersIcon,
} from "lucide-react"
import { toast } from "sonner"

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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { StatusCallout } from "@/components/status-callout"
import type { DeploymentSettings, ServiceMode } from "@/lib/deployment-control"
import type { DeploymentSeatResult } from "@/lib/deployment-seats"
import {
  MODULES,
  RELEASED_MODULE_IDS,
  UNRELEASED_MODULE_IDS,
  getAllowedModuleMap,
  toggleModuleWithDependencies,
  type ModuleId,
} from "@/lib/module-registry"
import { showActionError } from "@/lib/show-action-error"
import type { PlatformSystemDiagnostics } from "@/server/services/platform-admin"
import {
  clearRateLimitsAction,
  drainEmailOutboxNowAction,
  flushAllNonAdminSessions,
  reconcilePlatformInvitations,
  revalidateAppCacheAction,
  savePlatformSettings,
} from "./actions"
import { formatBytes, formatDurationSeconds } from "./format-utils"

const MODE_OPTIONS: Array<{
  value: ServiceMode
  title: string
  description: string
}> = [
  {
    value: "active",
    title: "Active",
    description: "Normal workspace access for all permitted users and API keys.",
  },
  {
    value: "read_only",
    title: "Read-only",
    description:
      "Edit freeze: users can sign in and view records, but business writes and API mutations are blocked.",
  },
  {
    value: "maintenance",
    title: "Maintenance",
    description:
      "Only Platform Master can access the CRM. Non-admin users see the maintenance page and API keys return 503.",
  },
]

export function ServiceAccessPanel({
  settings,
  seatUsage,
  system,
  allowUnreleasedModules,
  activeNonAdminSessionCount,
  onChanged,
}: {
  settings: DeploymentSettings
  seatUsage: DeploymentSeatResult
  system: PlatformSystemDiagnostics
  allowUnreleasedModules: boolean
  activeNonAdminSessionCount: number
  onChanged: () => void
}) {
  const allowedMap = React.useMemo(
    () => getAllowedModuleMap(allowUnreleasedModules),
    [allowUnreleasedModules]
  )

  const [serviceMode, setServiceMode] = React.useState<ServiceMode>(
    settings.serviceMode
  )
  const [maintenanceMessage, setMaintenanceMessage] = React.useState(
    settings.maintenanceMessage ?? ""
  )
  const [enforceSeatLimit, setEnforceSeatLimit] = React.useState(
    settings.seatLimit !== null
  )
  const [seatLimitInput, setSeatLimitInput] = React.useState(
    settings.seatLimit !== null ? String(settings.seatLimit) : "25"
  )
  const hiddenStoredUnreleased = settings.moduleIds.filter((id) => !allowedMap[id])
  const [moduleIds, setModuleIds] = React.useState<ModuleId[]>(() =>
    settings.moduleIds.filter((id) => allowedMap[id])
  )
  const [saving, setSaving] = React.useState(false)
  const [reconciling, setReconciling] = React.useState(false)
  const [flushing, setFlushing] = React.useState(false)
  const [remoteBusy, setRemoteBusy] = React.useState<string | null>(null)
  const [confirmModeOpen, setConfirmModeOpen] = React.useState(false)
  const [confirmFlushOpen, setConfirmFlushOpen] = React.useState(false)
  const [confirmClearLockoutsOpen, setConfirmClearLockoutsOpen] = React.useState(false)

  const totalSeatsInUse =
    seatUsage.occupiedUsers + seatUsage.reservedInvitations

  const parsedSeatLimit = React.useMemo(() => {
    if (!enforceSeatLimit) return null
    const parsed = Number(seatLimitInput)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100_000) {
      return Number.NaN
    }
    return parsed
  }, [enforceSeatLimit, seatLimitInput])

  const seatLimitTooLow =
    typeof parsedSeatLimit === "number" &&
    !Number.isNaN(parsedSeatLimit) &&
    parsedSeatLimit < totalSeatsInUse

  const seatLimitInvalid =
    enforceSeatLimit && (Number.isNaN(parsedSeatLimit) || seatLimitTooLow)

  function handleToggleModule(id: ModuleId, checked: boolean) {
    setModuleIds((prev) =>
      toggleModuleWithDependencies(prev, id, checked, allowedMap)
    )
  }

  async function commitSave() {
    if (seatLimitInvalid) return
    setSaving(true)
    const res = await savePlatformSettings({
      serviceMode,
      maintenanceMessage: maintenanceMessage.trim() || null,
      seatLimit: parsedSeatLimit as number | null,
      moduleIds,
      expectedRevision: settings.revision,
    })
    setSaving(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Platform settings saved")
    onChanged()
  }

  function handleSaveClick(event: React.FormEvent) {
    event.preventDefault()
    if (seatLimitInvalid) return
    const switchingIntoRestrictedMode =
      serviceMode !== settings.serviceMode && serviceMode !== "active"
    if (switchingIntoRestrictedMode) {
      setConfirmModeOpen(true)
      return
    }
    void commitSave()
  }

  async function handleReconcileInvites() {
    setReconciling(true)
    const res = await reconcilePlatformInvitations()
    setReconciling(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      res.data.expiredCount > 0
        ? `Cleared ${res.data.expiredCount} expired invitation(s)`
        : "No expired invitations found"
    )
    onChanged()
  }

  async function handleFlushSessions() {
    setFlushing(true)
    const res = await flushAllNonAdminSessions()
    setFlushing(false)
    setConfirmFlushOpen(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Signed out ${res.data.deletedCount} non-admin session(s)`
    )
    onChanged()
  }

  async function handleRevalidateCache() {
    setRemoteBusy("cache")
    const res = await revalidateAppCacheAction()
    setRemoteBusy(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Application layout & deployment cache revalidated")
    onChanged()
  }

  async function handleDrainOutbox() {
    setRemoteBusy("outbox")
    const res = await drainEmailOutboxNowAction()
    setRemoteBusy(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Outbox sweep complete: ${res.data.sent} sent, ${res.data.failed} failed, ${res.data.claimed} claimed`
    )
    onChanged()
  }

  async function handleClearLockouts() {
    setRemoteBusy("lockouts")
    const res = await clearRateLimitsAction()
    setRemoteBusy(null)
    setConfirmClearLockoutsOpen(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Cleared ${res.data.deletedCount} auth rate-limit record(s)`)
    onChanged()
  }

  function renderModuleRow(id: ModuleId) {
    const meta = MODULES[id]
    const allowed = allowedMap[id]
    const checked = allowed && moduleIds.includes(id)
    const lockedByRelease = !allowUnreleasedModules && meta.releaseStage === "unreleased"
    return (
      <div
        key={id}
        className="flex items-start justify-between gap-4 rounded-lg border px-3 py-2.5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{meta.label}</span>
            {lockedByRelease ? (
              <Badge variant="secondary">
                <LockIcon className="size-3" />
                Locked (Unreleased)
              </Badge>
            ) : null}
            {meta.dependsOn.length > 0 ? (
              <span className="text-xs text-muted-foreground">
                Requires{" "}
                {meta.dependsOn.map((d) => MODULES[d].label).join(" & ")}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {meta.description}
          </p>
        </div>
        <Switch
          checked={checked}
          disabled={!allowed || saving}
          aria-label={`Toggle ${meta.label}`}
          onCheckedChange={(value) => handleToggleModule(id, value)}
        />
      </div>
    )
  }

  return (
    <>
      <form onSubmit={handleSaveClick} className="grid gap-6">
        {/* Live Runtime Telemetry & Remote Operations */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <ActivityIcon className="size-4" />
                  Runtime Health &amp; Remote Controls
                </CardTitle>
                <CardDescription>
                  Live Node runtime metrics, sidecar connectivity, uploads footprint, and
                  immediate operational triggers.
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={remoteBusy !== null}
                  onClick={() => void handleRevalidateCache()}
                >
                  <RefreshCwIcon
                    className={`size-3.5 ${remoteBusy === "cache" ? "animate-spin" : ""}`}
                  />
                  Revalidate cache
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={remoteBusy !== null}
                  onClick={() => void handleDrainOutbox()}
                >
                  <MailCheckIcon className="size-3.5" />
                  {remoteBusy === "outbox" ? "Draining…" : "Drain outbox"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={remoteBusy !== null || system.rateLimitCount === 0}
                  onClick={() => setConfirmClearLockoutsOpen(true)}
                >
                  <ShieldOffIcon className="size-3.5" />
                  Clear lockouts ({system.rateLimitCount})
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 rounded-lg bg-muted/40 p-4 text-xs sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <span className="text-muted-foreground">Uptime &amp; Runtime</span>
              <p className="mt-0.5 text-sm font-semibold">
                {formatDurationSeconds(system.uptimeSeconds)}
              </p>
              <p className="text-muted-foreground">Node {system.nodeVersion}</p>
            </div>
            <div>
              <span className="text-muted-foreground">Memory (RSS / Heap)</span>
              <p className="mt-0.5 text-sm font-semibold">
                {formatBytes(system.memoryRssBytes)}
              </p>
              <p className="text-muted-foreground">
                Heap {formatBytes(system.memoryHeapUsedBytes)} /{" "}
                {formatBytes(system.memoryHeapTotalBytes)}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">PostgreSQL</span>
              <p className="mt-0.5 text-sm font-semibold">
                {system.dbHealthy
                  ? `Connected${system.dbLatencyMs !== null ? ` (${system.dbLatencyMs} ms)` : ""}`
                  : "Unavailable"}
              </p>
              <p className="text-muted-foreground">
                CPU 1m load {system.loadAvg1m.toFixed(2)}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Gotenberg PDF Engine</span>
              <p className="mt-0.5 text-sm font-semibold">
                {system.gotenbergHealthy === true
                  ? `Healthy${system.gotenbergLatencyMs !== null ? ` (${system.gotenbergLatencyMs} ms)` : ""}`
                  : system.gotenbergHealthy === false
                    ? "Unreachable"
                    : "Not configured"}
              </p>
              <p className="text-muted-foreground">
                Lockout keys: {system.rateLimitCount}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Uploads Storage</span>
              <p className="mt-0.5 text-sm font-semibold">
                {formatBytes(system.uploadsBytes)} ({system.uploadsFileCount ?? "—"} files)
              </p>
              <p className="text-muted-foreground">
                Disk free {formatBytes(system.diskFreeBytes)}
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Service Access Mode */}
        <Card>
          <CardHeader>
            <CardTitle>Service Access Mode</CardTitle>
            <CardDescription>
              Control workspace write access or put the server into maintenance mode.
              Your Platform Master account can always sign in and access Platform Admin.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-3 md:grid-cols-3">
              {MODE_OPTIONS.map((option) => {
                const selected = serviceMode === option.value
                return (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors ${
                      selected
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{option.title}</span>
                      <input
                        type="radio"
                        name="serviceMode"
                        value={option.value}
                        checked={selected}
                        onChange={() => setServiceMode(option.value)}
                        className="accent-primary"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {option.description}
                    </p>
                  </label>
                )
              })}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="maintenance-message">
                Notice / maintenance message (optional)
              </Label>
              <Textarea
                id="maintenance-message"
                value={maintenanceMessage}
                onChange={(e) => setMaintenanceMessage(e.target.value)}
                maxLength={500}
                placeholder="e.g. Scheduled release window in progress. Editing will resume at 21:00 MYT."
                disabled={saving}
              />
              <p className="text-xs text-muted-foreground">
                Shown in the read-only banner or on the /maintenance screen (max 500
                characters).
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Seat Management */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <UsersIcon className="size-4" />
                  Seat Limit &amp; Occupancy
                </CardTitle>
                <CardDescription>
                  Enforce an installation-wide user seat cap or leave unlimited.
                </CardDescription>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReconcileInvites}
                disabled={reconciling}
              >
                {reconciling ? "Reconciling…" : "Reconcile expired invites"}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">Enforce seat limit</p>
                <p className="text-xs text-muted-foreground">
                  Off = Unlimited seats. On = cap active users plus pending invitations.
                </p>
              </div>
              <Switch
                checked={enforceSeatLimit}
                aria-label="Enforce seat limit"
                onCheckedChange={setEnforceSeatLimit}
              />
            </div>

            {enforceSeatLimit ? (
              <div className="grid gap-2 sm:max-w-xs">
                <Label htmlFor="seat-limit-input">Maximum seats (1 – 100,000)</Label>
                <Input
                  id="seat-limit-input"
                  type="number"
                  min={1}
                  max={100000}
                  step={1}
                  value={seatLimitInput}
                  onChange={(e) => setSeatLimitInput(e.target.value)}
                  aria-invalid={seatLimitInvalid}
                />
                {seatLimitTooLow ? (
                  <p className="text-xs text-destructive">
                    Cannot be lower than current usage ({totalSeatsInUse} seats occupied
                    or reserved).
                  </p>
                ) : Number.isNaN(parsedSeatLimit) ? (
                  <p className="text-xs text-destructive">
                    Enter a whole number between 1 and 100,000.
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="grid gap-2 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-3">
              <div>
                <span className="text-muted-foreground">Active users</span>
                <p className="mt-0.5 text-sm font-semibold">
                  {seatUsage.occupiedUsers}
                </p>
              </div>
              <div>
                <span className="text-muted-foreground">Reserved invitations</span>
                <p className="mt-0.5 text-sm font-semibold">
                  {seatUsage.reservedInvitations}
                </p>
              </div>
              <div>
                <span className="text-muted-foreground">Total seats counted</span>
                <p className="mt-0.5 text-sm font-semibold">{totalSeatsInUse}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Feature Modules */}
        <Card>
          <CardHeader>
            <CardTitle>Feature Modules</CardTitle>
            <CardDescription>
              Released modules can be toggled in any environment. Unreleased modules are
              locked off in production and unlockable in staging or local development.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            {!allowUnreleasedModules ? (
              <StatusCallout tone="info">
                Production release ceiling is active: unreleased modules are locked off
                to prevent premature rollout.
              </StatusCallout>
            ) : null}
            {hiddenStoredUnreleased.length > 0 ? (
              <StatusCallout tone="warning">
                Stored unreleased module(s) inactive while{" "}
                <code>ALLOW_UNRELEASED_MODULES=false</code>:{" "}
                <span className="font-medium">
                  {hiddenStoredUnreleased.map((id) => MODULES[id].label).join(", ")}
                </span>
                . Saving platform settings now will remove them from stored settings.
              </StatusCallout>
            ) : null}

            <div className="grid gap-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Released Modules
              </p>
              <div className="grid gap-2">
                {RELEASED_MODULE_IDS.map((id) => renderModuleRow(id))}
              </div>
            </div>

            <div className="grid gap-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Unreleased Modules
              </p>
              <div className="grid gap-2">
                {UNRELEASED_MODULE_IDS.map((id) => renderModuleRow(id))}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Session Security & Save Footer */}
        <Card>
          <CardHeader>
            <CardTitle>Emergency Session Control</CardTitle>
            <CardDescription>
              Immediately sign out all non-admin user sessions (useful before maintenance
              or database migration windows).
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              {activeNonAdminSessionCount} active non-admin session
              {activeNonAdminSessionCount === 1 ? "" : "s"} currently open.
            </p>
            <Button
              type="button"
              variant="destructive"
              onClick={() => setConfirmFlushOpen(true)}
              disabled={flushing || activeNonAdminSessionCount === 0}
            >
              <LogOutIcon className="size-4" />
              Force sign-out all users
            </Button>
          </CardContent>
        </Card>

        <div className="flex items-center justify-end gap-3">
          <Button type="submit" disabled={saving || seatLimitInvalid}>
            <SaveIcon className="size-4" />
            {saving ? "Saving…" : "Save platform settings"}
          </Button>
        </div>
      </form>

      <AlertDialog open={confirmModeOpen} onOpenChange={setConfirmModeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangleIcon className="size-5 text-warning" />
              Switch to {serviceMode === "maintenance" ? "Maintenance" : "Read-only"}{" "}
              mode?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {serviceMode === "maintenance"
                ? "All non-admin users will be redirected to the maintenance page and API requests will return 503. Your Platform Master account remains able to sign in and restore active access."
                : "Users will still be able to browse CRM data, but all business edits, imports, and API mutations will be blocked until you restore Active mode."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmModeOpen(false)
                void commitSave()
              }}
            >
              Confirm change
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmFlushOpen} onOpenChange={setConfirmFlushOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out all non-admin users?</AlertDialogTitle>
            <AlertDialogDescription>
              This immediately terminates {activeNonAdminSessionCount} active session(s).
              Users will need to sign in again. Your own Platform Master session stays
              active.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void handleFlushSessions()}
            >
              Sign out users
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confirmClearLockoutsOpen}
        onOpenChange={setConfirmClearLockoutsOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear all auth rate-limit lockouts?</AlertDialogTitle>
            <AlertDialogDescription>
              Removes all {system.rateLimitCount} throttle bucket(s) from{" "}
              <code>rate_limit</code> so locked-out users can sign in or verify 2FA
              immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remoteBusy === "lockouts"}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remoteBusy === "lockouts"}
              onClick={() => void handleClearLockouts()}
            >
              {remoteBusy === "lockouts" ? "Clearing…" : "Clear lockouts"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
