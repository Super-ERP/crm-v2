"use client"

import * as React from "react"
import {
  AlertTriangleIcon,
  DownloadIcon,
  FolderOpenIcon,
  HardDriveIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"
import { useAppQuery, useDebouncedState } from "@/hooks/use-app-query"

import type { OrgRow } from "@/app/(app)/_shared/entity-actions"
import { EmptyState } from "@/components/empty-state"
import { StatusBadge } from "@/components/status-badge"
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
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { showActionError } from "@/lib/show-action-error"
import type { PlatformStorageSnapshot } from "@/server/services/platform-admin-types"
import {
  deleteOrphanStorageFilesAction,
  getStorageSnapshotAction,
  pruneMissingAttachmentRowsAction,
} from "./actions"
import { formatAdminDate, formatBytes } from "./format-utils"

export function StoragePanel({
  active,
  organizations,
  onChanged,
}: {
  active: boolean
  organizations: OrgRow[]
  onChanged: () => void
}) {
  const [subTab, setSubTab] = React.useState<"orgs" | "orphans" | "missing" | "files">(
    "orgs"
  )
  const [snapshot, setSnapshot] = React.useState<PlatformStorageSnapshot | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [tenantFilter, setTenantFilter] = React.useState<string>("all")
  const { value: search, debouncedValue: debouncedSearch, setValue: setSearch } = useDebouncedState("", 150)

  const [selectedOrphans, setSelectedOrphans] = React.useState<Set<string>>(
    () => new Set()
  )
  const [confirmOrphanDeleteOpen, setConfirmOrphanDeleteOpen] = React.useState(false)
  const [selectedMissing, setSelectedMissing] = React.useState<Set<string>>(
    () => new Set()
  )
  const [confirmMissingDeleteOpen, setConfirmMissingDeleteOpen] = React.useState(false)
  const [mutating, setMutating] = React.useState(false)

  const orgSelectItems = React.useMemo(
    () => [
      { value: "all", label: "All organizations" },
      ...organizations.map((org) => ({ value: org.id, label: org.name })),
    ],
    [organizations]
  )

  const storageQuery = useAppQuery({
    queryKey: ["platform-storage-snapshot", debouncedSearch.trim(), tenantFilter],
    queryFn: async () => {
      const res = await getStorageSnapshotAction({
        search: debouncedSearch.trim() || null,
        tenantId: tenantFilter === "all" ? null : tenantFilter,
      })
      if (!res.ok) {
        showActionError(res)
        throw new Error(res.error)
      }
      setSnapshot(res.data)
      return res.data
    },
    enabled: active,
    staleTime: 0,
    retry: false,
  })
  const loadStorage = React.useCallback(
    async (opts?: { search?: string; tenantId?: string }) => {
      if (opts?.search !== undefined || opts?.tenantId !== undefined) {
        setLoading(true)
        const res = await getStorageSnapshotAction({
          search: (opts?.search ?? search).trim() || null,
          tenantId: (opts?.tenantId ?? tenantFilter) === "all" ? null : (opts?.tenantId ?? tenantFilter),
        })
        setLoading(false)
        if (!res.ok) {
          showActionError(res)
          return
        }
        setSnapshot(res.data)
        return
      }
      const result = await storageQuery.refetch()
      if (result.data) setSnapshot(result.data)
    },
    [search, tenantFilter, storageQuery]
  )

  const eligibleOrphans = React.useMemo(
    () => (snapshot?.orphans ?? []).filter((o) => !o.inGraceWindow),
    [snapshot]
  )

  function toggleOrphanKey(key: string, checked: boolean) {
    setSelectedOrphans((prev) => {
      const next = new Set(prev)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  function toggleAllEligibleOrphans(checked: boolean) {
    setSelectedOrphans(
      checked ? new Set(eligibleOrphans.map((o) => o.storageKey)) : new Set()
    )
  }

  function toggleMissingId(id: string, checked: boolean) {
    setSelectedMissing((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function toggleAllMissing(checked: boolean) {
    setSelectedMissing(
      checked
        ? new Set((snapshot?.missingBlobs ?? []).map((m) => m.attachmentId))
        : new Set()
    )
  }

  async function handleConfirmDeleteOrphans() {
    const keys = [...selectedOrphans]
    if (keys.length === 0) return
    setMutating(true)
    const res = await deleteOrphanStorageFilesAction(keys)
    setMutating(false)
    setConfirmOrphanDeleteOpen(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setSelectedOrphans(new Set())
    toast.success(
      `Deleted ${res.data.deletedKeys.length} orphan file(s) · reclaimed ${formatBytes(res.data.reclaimedBytes)}`
    )
    void loadStorage()
    onChanged()
  }

  async function handleConfirmPruneMissing() {
    const ids = [...selectedMissing]
    if (ids.length === 0) return
    setMutating(true)
    const res = await pruneMissingAttachmentRowsAction(ids)
    setMutating(false)
    setConfirmMissingDeleteOpen(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setSelectedMissing(new Set())
    toast.success(`Removed ${res.data.deletedCount} broken attachment row(s)`)
    void loadStorage()
    onChanged()
  }

  return (
    <div className="grid gap-6">
      {/* Top storage summary strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Disk Footprint</p>
            <p className="mt-1 text-sm font-semibold">
              {snapshot
                ? `${formatBytes(snapshot.totalDiskBytes)} (${snapshot.totalDiskFiles} file${snapshot.totalDiskFiles === 1 ? "" : "s"})`
                : "Loading…"}
            </p>
            <p className="text-xs text-muted-foreground">
              {snapshot?.diskFreeBytes !== null && snapshot?.diskFreeBytes !== undefined
                ? `${formatBytes(snapshot.diskFreeBytes)} / ${formatBytes(snapshot.diskTotalBytes)} free`
                : snapshot?.storageDir ?? "—"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">DB-Tracked Uploads</p>
            <p className="mt-1 text-sm font-semibold">
              {snapshot
                ? `${snapshot.referencedFiles} file${snapshot.referencedFiles === 1 ? "" : "s"} · ${formatBytes(snapshot.referencedBytes)}`
                : "Loading…"}
            </p>
            <p className="text-xs text-muted-foreground">
              Attachments &amp; organization logos
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Orphan Disk Files</p>
            <p className="mt-1 text-sm font-semibold">
              {snapshot
                ? `${snapshot.orphanFilesCount} · ${formatBytes(snapshot.orphanBytes)}`
                : "Loading…"}
            </p>
            <p className="text-xs text-muted-foreground">
              {snapshot
                ? snapshot.recentGraceSkippedCount > 0
                  ? `${snapshot.recentGraceSkippedCount} protected (<10m old)`
                  : "Eligible for safe cleanup"
                : "—"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Missing DB Blobs</p>
            <p className="mt-1 text-sm font-semibold">
              {snapshot ? snapshot.missingBlobsCount : "Loading…"}
            </p>
            <p className="text-xs text-muted-foreground">
              Attachment records missing from disk
            </p>
          </CardContent>
        </Card>
      </div>

      <Tabs
        value={subTab}
        onValueChange={(value) => {
          if (
            value === "orgs" ||
            value === "orphans" ||
            value === "missing" ||
            value === "files"
          ) {
            setSubTab(value)
          }
        }}
        className="gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
          <TabsList variant="line" className="w-auto border-b-0">
            <TabsTrigger value="orgs">
              By Organization ({snapshot?.byOrganization.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="orphans">
              Orphan Files ({snapshot?.orphanFilesCount ?? 0})
            </TabsTrigger>
            <TabsTrigger value="missing">
              Missing Blobs ({snapshot?.missingBlobsCount ?? 0})
            </TabsTrigger>
            <TabsTrigger value="files">
              File Browser ({snapshot?.trackedTotalCount ?? 0})
            </TabsTrigger>
          </TabsList>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadStorage()}
            disabled={loading}
          >
            <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            Scan uploads
          </Button>
        </div>

        {/* Sub-tab 1: By Organization */}
        <TabsContent value="orgs">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <HardDriveIcon className="size-4" />
                Storage Quota &amp; Usage by Organization
              </CardTitle>
              <CardDescription>
                Active attachment and logo storage consumption rooted at{" "}
                <code>{snapshot?.storageDir ?? "/data/uploads"}</code>.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!snapshot || snapshot.byOrganization.length === 0 ? (
                <EmptyState
                  icon={FolderOpenIcon}
                  title="No uploaded files tracked"
                  description="Organization attachments and logos will appear here once uploaded."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Organization</TableHead>
                      <TableHead>Tracked Files</TableHead>
                      <TableHead>Tracked Size</TableHead>
                      <TableHead>Missing Blobs</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapshot.byOrganization.map((org) => (
                      <TableRow key={org.tenantId}>
                        <TableCell>
                          <div className="font-medium">{org.tenantName}</div>
                          <code className="text-xs text-muted-foreground">
                            {org.tenantId}
                          </code>
                        </TableCell>
                        <TableCell>{org.trackedFiles}</TableCell>
                        <TableCell className="font-medium">
                          {formatBytes(org.trackedBytes)}
                        </TableCell>
                        <TableCell>
                          {org.missingFiles > 0 ? (
                            <Badge variant="destructive">{org.missingFiles}</Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setTenantFilter(org.tenantId)
                              setSubTab("files")
                            }}
                          >
                            Browse files
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Sub-tab 2: Orphan Files */}
        <TabsContent value="orphans">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Trash2Icon className="size-4" />
                    Unreferenced Disk Files ({snapshot?.orphanFilesCount ?? 0})
                  </CardTitle>
                  <CardDescription className="mt-1">
                    Files on disk without a matching <code>attachments.storage_key</code>{" "}
                    or <code>tenant_settings.logo_storage_key</code>. Files newer than 10
                    minutes are protected as potential in-flight uploads.
                  </CardDescription>
                </div>
                {selectedOrphans.size > 0 ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={mutating}
                    onClick={() => setConfirmOrphanDeleteOpen(true)}
                  >
                    <Trash2Icon className="size-3.5" />
                    Delete selected ({selectedOrphans.size})
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="grid gap-3">
              {snapshot && snapshot.recentGraceSkippedCount > 0 ? (
                <StatusCallout tone="info">
                  {snapshot.recentGraceSkippedCount} unreferenced file(s) modified within the
                  last 10 minutes are locked against cleanup to prevent deleting in-progress
                  uploads.
                </StatusCallout>
              ) : null}
              {!snapshot || snapshot.orphans.length === 0 ? (
                <EmptyState
                  title="No orphan files detected"
                  description="Every file in uploads matches a tracked CRM attachment or organization logo."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label="Select all eligible orphan files"
                          checked={
                            eligibleOrphans.length > 0 &&
                            selectedOrphans.size === eligibleOrphans.length
                          }
                          disabled={eligibleOrphans.length === 0}
                          onCheckedChange={(checked) =>
                            toggleAllEligibleOrphans(checked === true)
                          }
                        />
                      </TableHead>
                      <TableHead>Storage Key</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Modified</TableHead>
                      <TableHead className="text-right">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapshot.orphans.map((o) => (
                      <TableRow key={o.storageKey}>
                        <TableCell>
                          <Checkbox
                            aria-label={`Select ${o.storageKey}`}
                            checked={selectedOrphans.has(o.storageKey)}
                            disabled={o.inGraceWindow}
                            onCheckedChange={(checked) =>
                              toggleOrphanKey(o.storageKey, checked === true)
                            }
                          />
                        </TableCell>
                        <TableCell className="max-w-md font-mono text-xs break-all">
                          {o.storageKey}
                        </TableCell>
                        <TableCell className="text-xs font-medium">
                          {formatBytes(o.sizeBytes)}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {formatAdminDate(o.modifiedAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          {o.inGraceWindow ? (
                            <Badge variant="outline">Grace (&lt;10m)</Badge>
                          ) : (
                            <Badge variant="secondary">Orphan</Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Sub-tab 3: Missing DB Blobs */}
        <TabsContent value="missing">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <AlertTriangleIcon className="size-4" />
                    Missing Disk Blobs ({snapshot?.missingBlobsCount ?? 0})
                  </CardTitle>
                  <CardDescription className="mt-1">
                    Database <code>attachments</code> rows whose file bytes are missing from
                    the uploads volume.
                  </CardDescription>
                </div>
                {selectedMissing.size > 0 ? (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={mutating}
                    onClick={() => setConfirmMissingDeleteOpen(true)}
                  >
                    <Trash2Icon className="size-3.5" />
                    Prune selected DB rows ({selectedMissing.size})
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent>
              {!snapshot || snapshot.missingBlobs.length === 0 ? (
                <EmptyState
                  title="No missing blobs"
                  description="All database attachment references exist on disk."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label="Select all missing blob rows"
                          checked={
                            snapshot.missingBlobs.length > 0 &&
                            selectedMissing.size === snapshot.missingBlobs.length
                          }
                          onCheckedChange={(checked) =>
                            toggleAllMissing(checked === true)
                          }
                        />
                      </TableHead>
                      <TableHead>File Name</TableHead>
                      <TableHead>Organization</TableHead>
                      <TableHead>Storage Key</TableHead>
                      <TableHead>Expected Size</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapshot.missingBlobs.map((m) => (
                      <TableRow key={m.attachmentId}>
                        <TableCell>
                          <Checkbox
                            aria-label={`Select ${m.fileName}`}
                            checked={selectedMissing.has(m.attachmentId)}
                            onCheckedChange={(checked) =>
                              toggleMissingId(m.attachmentId, checked === true)
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{m.fileName}</div>
                          <div className="text-xs text-muted-foreground">
                            {m.attachableType} · {formatAdminDate(m.createdAt)}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">{m.tenantName}</TableCell>
                        <TableCell className="max-w-xs font-mono text-xs break-all">
                          {m.storageKey}
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatBytes(m.byteSize)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Sub-tab 4: File Browser */}
        <TabsContent value="files">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <FolderOpenIcon className="size-4" />
                    Tracked File Browser ({snapshot?.trackedTotalCount ?? 0})
                  </CardTitle>
                  <CardDescription className="mt-1">
                    Showing up to 150 matching tracked attachment and organization logo
                    files.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={tenantFilter}
                    onValueChange={(value) => setTenantFilter(value ?? "all")}
                    items={orgSelectItems}
                  >
                    <SelectTrigger aria-label="Organization filter" className="w-52">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {orgSelectItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="relative w-56">
                    <SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter file name or key…"
                      className="pl-8"
                    />
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {!snapshot || snapshot.trackedFiles.length === 0 ? (
                <EmptyState
                  title="No matching files"
                  description="Try clearing the organization or search filter."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>File</TableHead>
                      <TableHead>Organization</TableHead>
                      <TableHead>Storage Key</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Disk Status</TableHead>
                      <TableHead className="text-right">Download</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapshot.trackedFiles.map((f) => (
                      <TableRow key={f.id}>
                        <TableCell>
                          <div className="font-medium">{f.fileName}</div>
                          <div className="text-xs text-muted-foreground">
                            {f.source === "tenant_logo"
                              ? "Company logo"
                              : f.attachableType ?? "attachment"}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">{f.tenantName}</TableCell>
                        <TableCell className="max-w-xs font-mono text-xs break-all">
                          {f.storageKey}
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatBytes(f.diskByteSize ?? f.dbByteSize)}
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            status={f.existsOnDisk ? "active" : "rejected"}
                            tone={f.existsOnDisk ? "success" : "danger"}
                            label={f.existsOnDisk ? "On disk" : "Missing"}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          {f.existsOnDisk ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              render={
                                <a
                                  href={`/api/admin/storage/download?key=${encodeURIComponent(f.storageKey)}`}
                                  download={f.fileName}
                                />
                              }
                            >
                              <DownloadIcon className="size-3.5" />
                              Download
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Confirm delete orphan files */}
      <AlertDialog
        open={confirmOrphanDeleteOpen}
        onOpenChange={(open) => !open && !mutating && setConfirmOrphanDeleteOpen(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {selectedOrphans.size} orphan upload file(s)?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Permanently deletes unreferenced files older than 10 minutes from{" "}
              <code>{snapshot?.storageDir ?? "/data/uploads"}</code> and logs the cleanup to{" "}
              <code>audit_log</code>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutating}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={mutating}
              onClick={() => void handleConfirmDeleteOrphans()}
            >
              {mutating ? "Deleting…" : "Delete orphan files"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirm prune broken attachment rows */}
      <AlertDialog
        open={confirmMissingDeleteOpen}
        onOpenChange={(open) => !open && !mutating && setConfirmMissingDeleteOpen(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {selectedMissing.size} broken attachment record(s)?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Deletes <code>public.attachments</code> metadata rows that no longer have a
              corresponding file on disk.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutating}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={mutating}
              onClick={() => void handleConfirmPruneMissing()}
            >
              {mutating ? "Removing…" : "Remove DB records"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
