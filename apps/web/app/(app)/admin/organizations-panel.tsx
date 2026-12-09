"use client"

import * as React from "react"
import { EditIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import {
  archiveOrganization,
  updateOrganization,
  type OrgRow,
} from "@/app/(app)/_shared/entity-actions"
import { CreateEntityDialog } from "@/components/create-entity-dialog"
import { EmptyState } from "@/components/empty-state"
import { StatusBadge } from "@/components/status-badge"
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
import { Label } from "@/components/ui/label"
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
import type { ServiceMode } from "@/lib/deployment-control"
import { toggleDemoWorkspaceAction } from "./actions"

function EditOrgModal({
  org,
  onClose,
  onSaved,
}: {
  org: OrgRow
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = React.useState(org.name)
  const [entityCode, setEntityCode] = React.useState(org.entityCode ?? "")
  const [suspended, setSuspended] = React.useState(
    org.tenantStatus === "suspended"
  )
  const [busy, setBusy] = React.useState(false)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    const res = await updateOrganization(org.id, {
      name: name.trim(),
      entityCode: entityCode.trim() || null,
      suspended,
    })
    setBusy(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`"${name.trim()}" updated`)
    onSaved()
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit organization</DialogTitle>
          <DialogDescription>{org.slug}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="admin-org-name">Customer name</Label>
            <Input
              id="admin-org-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="admin-org-code">Entity code</Label>
            <Input
              id="admin-org-code"
              value={entityCode}
              onChange={(e) => setEntityCode(e.target.value.toUpperCase())}
              maxLength={16}
              className="uppercase"
            />
            <p className="text-xs text-muted-foreground">
              Used in project codes. Max 16 characters.
            </p>
          </div>
          <div className="flex items-center justify-between rounded-md border px-3 py-2">
            <div className="grid gap-0.5">
              <span className="text-sm font-medium">Suspended</span>
              <span className="text-xs text-muted-foreground">
                Suspended organizations lock all members out.
              </span>
            </div>
            <Switch checked={suspended} onCheckedChange={setSuspended} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OrganizationsPanel({
  organizations,
  demoTenantId,
  serviceMode,
  onChanged,
}: {
  organizations: OrgRow[]
  demoTenantId: string
  serviceMode: ServiceMode
  onChanged: () => void
}) {
  const [createOpen, setCreateOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<OrgRow | null>(null)
  const [archiving, setArchiving] = React.useState<OrgRow | null>(null)
  const [busy, setBusy] = React.useState(false)
  const creationBlocked = serviceMode !== "active"

  const demoOrg = organizations.find((org) => org.id === demoTenantId) ?? null
  const demoActive = demoOrg ? demoOrg.tenantStatus === "active" : false

  async function confirmArchive() {
    if (!archiving) return
    setBusy(true)
    const res = await archiveOrganization(archiving.id)
    setBusy(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(`"${archiving.name}" archived`)
    setArchiving(null)
    onChanged()
  }

  async function handleDemoToggle(nextActive: boolean) {
    setBusy(true)
    const res = await toggleDemoWorkspaceAction(nextActive)
    setBusy(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    toast.success(
      nextActive ? "Demo workspace enabled" : "Demo workspace suspended"
    )
    onChanged()
  }

  return (
    <div className="grid gap-6">
      {demoOrg ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-4">
            <div>
              <p className="text-sm font-medium">
                Demo Workspace ({demoOrg.name})
              </p>
              <p className="text-xs text-muted-foreground">
                Quickly enable or suspend the seeded sample tenant ({demoOrg.id}).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge
                status={demoActive ? "active" : "disabled"}
                label={demoActive ? "Active" : "Suspended"}
              />
              <Switch
                checked={demoActive}
                disabled={busy}
                aria-label="Toggle demo workspace"
                onCheckedChange={(checked) => void handleDemoToggle(checked)}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Organizations</CardTitle>
              <CardDescription>
                Manage customer organizations, entity codes, suspension, and archival.
              </CardDescription>
              {creationBlocked ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Switch service mode to Active to create new organizations.
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setCreateOpen(true)}
              disabled={creationBlocked}
            >
              <PlusIcon className="size-4" />
              Create organization
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {organizations.length === 0 ? (
            <EmptyState
              title="No organizations yet"
              description="Create your first customer organization to get started."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Organization</TableHead>
                  <TableHead>Entity Code</TableHead>
                  <TableHead>Members</TableHead>
                  <TableHead>Access</TableHead>
                  <TableHead>Record State</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {organizations.map((org) => (
                  <TableRow key={org.id}>
                    <TableCell>
                      <div className="font-medium">{org.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {org.slug}
                      </div>
                    </TableCell>
                    <TableCell>
                      {org.entityCode ? (
                        <Badge variant="outline">{org.entityCode}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>{org.memberCount}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={
                          org.tenantStatus === "suspended" ? "disabled" : "active"
                        }
                        label={
                          org.tenantStatus === "suspended" ? "Suspended" : "Active"
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <StatusBadge
                        status={org.status === "archived" ? "draft" : "active"}
                        label={org.status === "archived" ? "Archived" : "Live"}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditing(org)}
                        >
                          <EditIcon className="size-3.5" />
                          Edit
                        </Button>
                        {org.status === "active" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setArchiving(org)}
                          >
                            <Trash2Icon className="size-3.5" />
                            Archive
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <CreateEntityDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={onChanged}
      />

      {editing ? (
        <EditOrgModal
          org={editing}
          onClose={() => setEditing(null)}
          onSaved={onChanged}
        />
      ) : null}

      <AlertDialog
        open={archiving !== null}
        onOpenChange={(open) => !open && setArchiving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive &quot;{archiving?.name}&quot;?</AlertDialogTitle>
            <AlertDialogDescription>
              Archived organizations are hidden from the organization picker, while all
              records and history are retained.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => void confirmArchive()}
            >
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
