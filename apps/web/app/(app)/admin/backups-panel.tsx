"use client"

import * as React from "react"
import {
  CheckCircle2Icon,
  DownloadIcon,
  HardDriveIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react"
import { toast } from "sonner"

import { EmptyState } from "@/components/empty-state"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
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
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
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
  BackupStatusSnapshot,
  BackupVerifyResult,
} from "@/server/services/platform-admin-types"
import {
  deleteBackupArchiveAction,
  getBackupSnapshotAction,
  triggerBackupNowAction,
  triggerBackupPruneAction,
  triggerRestoreTestAction,
  verifyBackupChecksumAction,
} from "./actions"
import { formatAdminDate, formatBytes } from "./format-utils"

const HEALTH_META: Record<
  BackupStatusSnapshot["health"],
  { label: string; tone: StatusTone }
> = {
  healthy: { label: "Healthy", tone: "success" },
  pending: { label: "Waiting first run", tone: "info" },
  stale: { label: "Stale", tone: "warning" },
  error: { label: "Failed", tone: "danger" },
  unmounted: { label: "Not mounted", tone: "neutral" },
}

export function BackupsPanel({
  initialSnapshot,
  onChanged,
}: {
  initialSnapshot: BackupStatusSnapshot
  onChanged: () => void
}) {
  const [polledState, setPolledState] = React.useState<{
    base: BackupStatusSnapshot
    data: BackupStatusSnapshot
  } | null>(null)
  const snapshot =
    polledState && polledState.base === initialSnapshot
      ? polledState.data
      : initialSnapshot
  const [refreshing, setRefreshing] = React.useState(false)
  const [busyKey, setBusyKey] = React.useState<string | null>(null)
  const [verifiedMap, setVerifiedMap] = React.useState<
    Record<string, BackupVerifyResult>
  >({})
  const [restoreConfirmTarget, setRestoreConfirmTarget] = React.useState<
    string | "latest" | null
  >(null)
  const [deleteTarget, setDeleteTarget] = React.useState<string | null>(null)
  const [confirmDeleteLast, setConfirmDeleteLast] = React.useState(false)
  const [pruneOpen, setPruneOpen] = React.useState(false)
  const [retentionDaysInput, setRetentionDaysInput] = React.useState("35")

  const reload = React.useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true)
      const res = await getBackupSnapshotAction()
      if (!silent) setRefreshing(false)
      if (!res.ok) {
        if (!silent) showActionError(res)
        return
      }
      setPolledState({ base: initialSnapshot, data: res.data })
    },
    [initialSnapshot]
  )

  // Auto-poll every 3s while backup/restore/prune daemon operation is active.
  const isOperationRunning = snapshot.operation.state !== "idle"
  React.useEffect(() => {
    if (!isOperationRunning) return
    const timer = setInterval(() => {
      void reload(true)
    }, 3000)
    return () => clearInterval(timer)
  }, [isOperationRunning, reload])

  async function handleBackupNow() {
    setBusyKey("backup_now")
    const res = await triggerBackupNowAction()
    setBusyKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success("Backup queued — sidecar will start within 5 seconds")
    void reload(true)
    onChanged()
  }

  async function handleConfirmRestoreTest() {
    if (restoreConfirmTarget === null) return
    const targetFile =
      restoreConfirmTarget === "latest" ? null : restoreConfirmTarget
    setBusyKey("restore_test")
    const res = await triggerRestoreTestAction(targetFile)
    setBusyKey(null)
    setRestoreConfirmTarget(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      `Restore test queued${res.data.target ? ` for ${res.data.target}` : ""}`
    )
    void reload(true)
    onChanged()
  }

  async function handleVerify(filename: string) {
    setBusyKey(`verify:${filename}`)
    const res = await verifyBackupChecksumAction(filename)
    setBusyKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setVerifiedMap((prev) => ({ ...prev, [filename]: res.data }))
    if (res.data.matched) {
      toast.success(
        `${filename} SHA-256 verified (${res.data.durationMs} ms)`
      )
    } else {
      toast.error(`${filename} checksum mismatch or missing .sha256 file`)
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return
    const isOnly = snapshot.archives.length <= 1
    setBusyKey(`delete:${deleteTarget}`)
    const res = await deleteBackupArchiveAction(deleteTarget, isOnly && confirmDeleteLast)
    setBusyKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`Deleted archive ${res.data.deleted}`)
    setDeleteTarget(null)
    setConfirmDeleteLast(false)
    void reload(true)
    onChanged()
  }

  async function handlePruneSubmit(e: React.FormEvent) {
    e.preventDefault()
    const days = Number(retentionDaysInput)
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      toast.error("Enter retention days between 1 and 3650")
      return
    }
    setBusyKey("prune")
    const res = await triggerBackupPruneAction(days)
    setBusyKey(null)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setPruneOpen(false)
    toast.success(`Prune queued (> ${res.data.retentionDays}d old, keeping newest)`)
    void reload(true)
    onChanged()
  }

  const healthMeta = HEALTH_META[snapshot.health]
  const controlsDisabled =
    !snapshot.mounted || !snapshot.writable || isOperationRunning || busyKey !== null

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2">
                  <HardDriveIcon className="size-4" />
                  Database &amp; Uploads Backups
                </CardTitle>
                <StatusBadge
                  status={snapshot.health}
                  tone={healthMeta.tone}
                  label={healthMeta.label}
                />
                {snapshot.mounted && !snapshot.writable ? (
                  <Badge variant="outline">Read-only volume</Badge>
                ) : null}
              </div>
              <CardDescription className="mt-1">
                Inspect PostgreSQL + uploads backup archives mounted at{" "}
                <code>{snapshot.backupDir ?? "/backups"}</code>, run checksum/restore checks,
                and trigger on-demand snapshots.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void reload(false)}
                disabled={refreshing}
              >
                <RefreshCwIcon className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
                Refresh
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={controlsDisabled || snapshot.archives.length === 0}
                onClick={() => setPruneOpen(true)}
              >
                <WrenchIcon className="size-3.5" />
                Prune old
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={controlsDisabled || snapshot.archives.length === 0}
                onClick={() => setRestoreConfirmTarget("latest")}
              >
                <RotateCcwIcon className="size-3.5" />
                Restore test latest
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={controlsDisabled}
                onClick={() => void handleBackupNow()}
              >
                <PlayIcon className="size-3.5" />
                Backup now
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="grid gap-4">
          {!snapshot.mounted ? (
            <StatusCallout tone="warning">
              Backup storage is not mounted on this server ({snapshot.errorMessage ?? "BACKUP_DIR unset"}).
              In Docker deployments, <code>compose.yaml</code> mounts <code>backups:/backups</code> onto <code>web</code>.
            </StatusCallout>
          ) : null}

          {snapshot.health === "error" && snapshot.failureReason ? (
            <StatusCallout tone="danger">
              Last backup failed: <code>{snapshot.failureReason}</code>
            </StatusCallout>
          ) : null}

          {isOperationRunning ? (
            <StatusCallout tone="info">
              <span className="flex items-center gap-2">
                <RefreshCwIcon className="size-3.5 animate-spin" />
                <span>
                  <strong>Operation in progress:</strong>{" "}
                  {snapshot.operation.message ?? snapshot.operation.state}
                  {snapshot.operation.target ? ` (${snapshot.operation.target})` : ""}
                </span>
              </span>
            </StatusCallout>
          ) : snapshot.operation.message ? (
            <p className="text-xs text-muted-foreground">
              Last daemon note: {snapshot.operation.message}
              {snapshot.operation.updatedAt
                ? ` (${formatAdminDate(snapshot.operation.updatedAt)})`
                : ""}
            </p>
          ) : null}

          <div className="grid gap-3 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <span className="text-muted-foreground">Last Success</span>
              <p className="mt-0.5 text-sm font-medium">
                {formatAdminDate(snapshot.lastSuccessAt)}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Last Restore Test</span>
              <p className="mt-0.5 text-sm font-medium">
                {formatAdminDate(snapshot.lastRestoreTestAt)}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Offsite Sync</span>
              <p className="mt-0.5 text-sm font-medium">
                {snapshot.remoteVerified ? "Verified" : "Local volume only"}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Archive Footprint</span>
              <p className="mt-0.5 text-sm font-medium">
                {formatBytes(snapshot.totalArchiveBytes)} ({snapshot.archives.length} file
                {snapshot.archives.length === 1 ? "" : "s"})
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Volume Free Space</span>
              <p className="mt-0.5 text-sm font-medium">
                {snapshot.diskFreeBytes !== null
                  ? `${formatBytes(snapshot.diskFreeBytes)} / ${formatBytes(snapshot.diskTotalBytes)}`
                  : "—"}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Backup Archives ({snapshot.archives.length})</CardTitle>
          <CardDescription>
            Each <code>.tar</code> archive bundles a custom-format PostgreSQL dump and uploaded files.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {snapshot.archives.length === 0 ? (
            <EmptyState
              icon={HardDriveIcon}
              title="No backup archives found"
              description={
                snapshot.mounted
                  ? "Click Backup now to generate and verify the first snapshot."
                  : "Attach the /backups volume to inspect and download archives."
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Archive</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>SHA-256</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {snapshot.archives.map((archive) => {
                  const verified = verifiedMap[archive.filename]
                  const verifyBusy = busyKey === `verify:${archive.filename}`
                  return (
                    <TableRow key={archive.filename}>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="text-xs font-medium">{archive.filename}</code>
                          {archive.isLatest ? <Badge variant="secondary">Latest</Badge> : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatAdminDate(archive.createdAt)}
                      </TableCell>
                      <TableCell className="text-xs font-medium">
                        {formatBytes(archive.sizeBytes)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="text-xs text-muted-foreground">
                            {archive.sha256Expected
                              ? `${archive.sha256Expected.slice(0, 12)}…`
                              : "Missing .sha256"}
                          </code>
                          {verified ? (
                            <StatusBadge
                              status={verified.matched ? "active" : "rejected"}
                              label={verified.matched ? "Verified" : "Mismatch"}
                              className="gap-1"
                            />
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleVerify(archive.filename)}
                            disabled={verifyBusy}
                          >
                            {verified?.matched ? (
                              <CheckCircle2Icon className="size-3.5 text-success" />
                            ) : (
                              <ShieldCheckIcon className="size-3.5" />
                            )}
                            {verifyBusy ? "Checking…" : "Verify"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={controlsDisabled}
                            onClick={() => setRestoreConfirmTarget(archive.filename)}
                          >
                            <RotateCcwIcon className="size-3.5" />
                            Restore test
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            render={
                              <a
                                href={`/api/admin/backups/download?file=${encodeURIComponent(archive.filename)}`}
                                download={archive.filename}
                              />
                            }
                          >
                            <DownloadIcon className="size-3.5" />
                            Download
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            disabled={!snapshot.writable || busyKey !== null}
                            onClick={() => {
                              setConfirmDeleteLast(false)
                              setDeleteTarget(archive.filename)
                            }}
                          >
                            <Trash2Icon className="size-3.5" />
                            Delete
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

      <AlertDialog
        open={restoreConfirmTarget !== null}
        onOpenChange={(open) => {
          if (!open && busyKey !== "restore_test") setRestoreConfirmTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Run PostgreSQL restore test?</AlertDialogTitle>
            <AlertDialogDescription>
              Creates a temporary throwaway database on PostgreSQL, restores{" "}
              <code>
                {restoreConfirmTarget === "latest"
                  ? snapshot.latestArtifact ?? "the latest archive"
                  : restoreConfirmTarget}
              </code>{" "}
              into it, verifies table integrity and uploads tarball readability, and drops the
              temporary database without affecting live data.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyKey === "restore_test"}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busyKey === "restore_test"}
              onClick={() => void handleConfirmRestoreTest()}
            >
              {busyKey === "restore_test" ? "Queuing…" : "Queue restore test"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busyKey?.startsWith("delete:")) {
            setDeleteTarget(null)
            setConfirmDeleteLast(false)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete backup archive?</AlertDialogTitle>
            <AlertDialogDescription>
              Permanently removes <code>{deleteTarget}</code> and its checksum from{" "}
              <code>{snapshot.backupDir ?? "/backups"}</code>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {snapshot.archives.length <= 1 ? (
            <label className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
              <Checkbox
                checked={confirmDeleteLast}
                onCheckedChange={(checked) => setConfirmDeleteLast(checked === true)}
                className="mt-0.5"
              />
              <span>
                This is the only local backup archive on disk. Check to confirm deleting the last
                remaining snapshot.
              </span>
            </label>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(busyKey?.startsWith("delete:"))}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={
                Boolean(busyKey?.startsWith("delete:")) ||
                (snapshot.archives.length <= 1 && !confirmDeleteLast)
              }
              onClick={() => void handleConfirmDelete()}
            >
              {busyKey?.startsWith("delete:") ? "Deleting…" : "Delete archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={pruneOpen} onOpenChange={setPruneOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Prune old backups</DialogTitle>
            <DialogDescription>
              Deletes backup archives older than the retention window while always preserving the
              newest archive.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePruneSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="prune-retention-days">Retention window (days)</Label>
              <Input
                id="prune-retention-days"
                type="number"
                min={1}
                max={3650}
                value={retentionDaysInput}
                onChange={(e) => setRetentionDaysInput(e.target.value)}
                disabled={busyKey === "prune"}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPruneOpen(false)}
                disabled={busyKey === "prune"}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busyKey === "prune"}>
                {busyKey === "prune" ? "Queuing…" : "Prune archives"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
