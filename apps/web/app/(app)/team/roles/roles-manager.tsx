"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Plus, ShieldCheck, Users, Trash2, Pencil, RotateCcw } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { showActionError } from "@/lib/show-action-error"
import type { PermissionGroup } from "@/lib/permissions"
import {
  setRolePermissions,
  resetSystemRolePermissions,
  createRole,
  updateRole,
  deleteRole,
  type RoleWithPermissions,
} from "../actions"
import { canEditRolePermissions, isLockedOwnerRole } from "@/lib/role-permissions-policy"

// Group the permission catalog into tabbed areas.
const AREAS: { id: string; label: string; groups: string[] }[] = [
  { id: "crm", label: "CRM", groups: ["Leads", "Accounts", "Contacts"] },
  {
    id: "sales",
    label: "Sales",
    groups: ["Funnel", "Quotations & Tax", "Products", "Projects", "Sales Orders"],
  },
  {
    id: "finance",
    label: "Finance & Insights",
    groups: ["Billing & Purchasing", "Forecast", "Intercompany"],
  },
  {
    id: "admin",
    label: "Administration",
    groups: ["Record access", "Administration", "Audit", "Documentation"],
  },
]

function areaGroups(areaId: string, permissionGroups: PermissionGroup[]): PermissionGroup[] {
  const area = AREAS.find((a) => a.id === areaId)!
  const inArea = permissionGroups.filter((g) => area.groups.includes(g.group))
  // Anything the AREAS map missed lands in Administration so nothing is hidden.
  if (areaId === "admin") {
    const known = new Set(AREAS.flatMap((a) => a.groups))
    return [...inArea, ...permissionGroups.filter((g) => !known.has(g.group))]
  }
  return inArea
}

// Only areas that actually have visible permission groups. Areas whose every
// group lacks entitlement drop out entirely rather than showing an empty tab.
export function RolesManager({
  roles,
  initialRoleId,
  permissionGroups,
  canEditSystemRoles = false,
}: {
  roles: RoleWithPermissions[]
  initialRoleId?: string
  permissionGroups: PermissionGroup[]
  canEditSystemRoles?: boolean
}) {
  const router = useRouter()
  const [selectedId, setSelectedId] = React.useState(
    (initialRoleId && roles.some((r) => r.id === initialRoleId)
      ? initialRoleId
      : roles[0]?.id) ?? ""
  )
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0]

  const [checked, setChecked] = React.useState<Set<string>>(
    () => new Set(selected?.permissions ?? [])
  )
  const visibleAreas = React.useMemo(
    () => AREAS.filter((item) => areaGroups(item.id, permissionGroups).length > 0),
    [permissionGroups]
  )
  const [area, setArea] = React.useState(visibleAreas[0]?.id ?? "crm")
  const [saving, setSaving] = React.useState(false)
  const [resetting, setResetting] = React.useState(false)
  const [createOpen, setCreateOpen] = React.useState(false)
  const [editOpen, setEditOpen] = React.useState(false)
  const [confirmDelete, setConfirmDelete] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)

  // Reset the working set whenever the selected role changes
  // (adjust-during-render — no effect, matches the app's set-state convention).
  const [lastSelectedId, setLastSelectedId] = React.useState(selectedId)
  if (selectedId !== lastSelectedId) {
    setLastSelectedId(selectedId)
    setChecked(new Set(selected?.permissions ?? []))
  }

  const baseline = React.useMemo(
    () => [...(selected?.permissions ?? [])].sort().join(","),
    [selected]
  )
  const dirty = [...checked].sort().join(",") !== baseline

  function toggle(key: string, on: boolean | "indeterminate") {
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  }
  function toggleGroup(keys: string[], on: boolean | "indeterminate") {
    setChecked((prev) => {
      const next = new Set(prev)
      for (const k of keys) {
        if (on) next.add(k)
        else next.delete(k)
      }
      return next
    })
  }

  async function onSave() {
    if (!selected) return
    setSaving(true)
    const res = await setRolePermissions(selected.id, [...checked])
    setSaving(false)
    if (!res.ok) return showActionError(res)
    toast.success(`${selected.name} permissions saved`)
    router.refresh()
  }

  async function onResetDefaults() {
    if (!selected) return
    setResetting(true)
    const res = await resetSystemRolePermissions(selected.id)
    setResetting(false)
    if (!res.ok) return showActionError(res)
    setChecked(new Set(res.data))
    toast.success(`${selected.name} permissions reset to defaults`)
    router.refresh()
  }

  if (!selected) return null

  const isOwnerRole = isLockedOwnerRole(selected)
  const canEditSelected = canEditRolePermissions(selected, {
    isSuperadmin: canEditSystemRoles,
    isOwner: canEditSystemRoles,
  })
  const readOnly = !canEditSelected

  return (
    <div className="grid gap-4 lg:grid-cols-[17rem_1fr]">
      {/* Role list */}
      <div className="grid h-fit gap-3 lg:sticky lg:top-4 lg:self-start">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-muted-foreground">
            {roles.length} role{roles.length === 1 ? "" : "s"}
          </span>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New role
          </Button>
        </div>
        <div className="grid gap-1.5">
          {roles.map((r) => (
            <button
              key={r.id}
              onClick={() => setSelectedId(r.id)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-accent",
                r.id === selectedId && "border-primary/40 bg-accent"
              )}
            >
              <span className="flex items-center gap-2 font-medium">
                {r.name}
                {r.isSystem ? (
                  <Badge variant="outline" className="font-normal">
                    System
                  </Badge>
                ) : null}
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Users className="size-3" />
                  {r.memberCount}
                </span>
                <span className="flex items-center gap-1">
                  <ShieldCheck className="size-3" />
                  {r.permissionCount} perms
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Selected role — permission grid */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <div className="grid gap-0.5">
            <CardTitle className="flex items-center gap-2 text-base">
              {selected.name}
              {selected.isSystem ? (
                <Badge variant="outline" className="font-normal">
                  System
                </Badge>
              ) : null}
            </CardTitle>
            <span className="text-sm text-muted-foreground">
              {selected.description ??
                (selected.isSystem ? "Built-in role" : "Custom role")}{" "}
              · {selected.memberCount} member
              {selected.memberCount === 1 ? "" : "s"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={selected.isSystem} onClick={() => setEditOpen(true)}>
              <Pencil className="size-3.5" />
              Rename
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={selected.isSystem}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="size-3.5" />
              Delete
            </Button>
            {selected.isSystem && !isOwnerRole && canEditSystemRoles ? (
              <Button
                variant="outline"
                size="sm"
                disabled={saving || resetting}
                onClick={onResetDefaults}
              >
                <RotateCcw className="size-3.5" />
                {resetting ? "Resetting…" : "Reset to defaults"}
              </Button>
            ) : null}
            {readOnly ? null : (
              <Button onClick={onSave} disabled={!dirty || saving || resetting}>
                {saving ? "Saving…" : dirty ? "Save changes" : "Saved"}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {isOwnerRole ? (
            <p className="mb-3 text-sm text-muted-foreground">
              The Owner role always holds full permissions and can&apos;t be edited.
            </p>
          ) : selected.isSystem && !canEditSystemRoles ? (
            <p className="mb-3 text-sm text-muted-foreground">
              Only Owner or Platform Admin can edit system roles&apos; permissions. Create a custom role to customize permissions.
            </p>
          ) : selected.isSystem ? (
            <p className="mb-3 text-sm text-muted-foreground">
              Built-in system role — Owner and Platform Admin can customize its permissions or reset them to defaults.
            </p>
          ) : null}
          <Tabs value={area} onValueChange={setArea}>
            <TabsList variant="line">
              {visibleAreas.map((a) => (
                <TabsTrigger key={a.id} value={a.id}>
                  {a.label}
                </TabsTrigger>
              ))}
            </TabsList>

            {visibleAreas.map((a) => (
              <TabsContent key={a.id} value={a.id} className="mt-4 grid gap-3">
                {areaGroups(a.id, permissionGroups).map((group) => {
                  const keys = group.items.map((i) => i.key)
                  const allOn = keys.every((k) => checked.has(k))
                  const someOn = keys.some((k) => checked.has(k))
                  return (
                    <div key={group.group} className="rounded-lg border p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <span className="text-sm font-semibold">{group.group}</span>
                        <label className={cn("flex items-center gap-2 text-xs text-muted-foreground", readOnly ? "cursor-not-allowed" : "cursor-pointer")}>
                          <Checkbox
                            disabled={readOnly || saving || resetting}
                            checked={allOn}
                            indeterminate={!allOn && someOn}
                            onCheckedChange={(v) => toggleGroup(keys, v)}
                          />
                          Select all
                        </label>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {group.items.map((item) => (
                          <label
                            key={item.key}
                            className={cn("flex items-center gap-2 rounded-md px-1 py-1 text-sm", readOnly ? "cursor-not-allowed" : "cursor-pointer hover:bg-muted/50")}
                          >
                            <Checkbox
                              disabled={readOnly || saving || resetting}
                              checked={checked.has(item.key)}
                              onCheckedChange={(v) => toggle(item.key, v)}
                            />
                            {item.label}
                          </label>
                        ))}
                      </div>
                    </div>
                  )
                })}
                {areaGroups(a.id, permissionGroups).length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No permissions in this area (its module may be disabled).
                  </p>
                ) : null}
              </TabsContent>
            ))}
          </Tabs>
        </CardContent>
      </Card>

      <RoleFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onDone={() => router.refresh()}
      />
      <RoleFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        role={selected}
        onDone={() => router.refresh()}
      />

      <AlertDialog open={confirmDelete} onOpenChange={(next) => !deleting && setConfirmDelete(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{selected.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the role. Roles assigned to a member can’t
              be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true)
                try {
                  const res = await deleteRole(selected.id)
                  if (!res.ok) return showActionError(res)
                  setConfirmDelete(false)
                  toast.success("Role deleted")
                  setSelectedId(roles[0]?.id ?? "")
                  router.refresh()
                } finally {
                  setDeleting(false)
                }
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function RoleFormDialog({
  open,
  onOpenChange,
  role,
  onDone,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  role?: RoleWithPermissions
  onDone: () => void
}) {
  const [name, setName] = React.useState("")
  const [busy, setBusy] = React.useState(false)

  // Reset to the role's name each time the dialog opens (adjust-during-render).
  const [wasOpen, setWasOpen] = React.useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setName(role?.name ?? "")
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    const res = role
      ? await updateRole(role.id, { name: name.trim() })
      : await createRole({ name: name.trim() })
    setBusy(false)
    if (!res.ok) return showActionError(res)
    toast.success(role ? "Role updated" : "Role created")
    onOpenChange(false)
    onDone()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{role ? "Rename role" : "New role"}</DialogTitle>
        </DialogHeader>
        <form id="roles-mgr-form" onSubmit={submit} className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="role-name" required>Name</Label>
            <Input
              id="role-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sales Manager"
              disabled={busy}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              Choose what this role can do from the permission grid below. A
              member&apos;s access is the union of all the roles they hold.
            </p>
          </div>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="roles-mgr-form" disabled={busy || !name.trim()}>
            {busy ? "Saving…" : role ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
