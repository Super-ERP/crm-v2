"use client"

import * as React from "react"
import { Bookmark, Copy, Pencil, Plus, RotateCcw, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"
import {
  deleteView,
  duplicateView,
  listSavedViews,
  renameView,
  saveView,
  setDefaultView,
  updateView,
} from "@/app/(app)/_shared/saved-view-actions"
import { useAppQuery, useAppQueryClient } from "@/hooks/use-app-query"
import type { SavedView, SavedViewPayload } from "@/lib/saved-views"
import { showActionError } from "@/lib/show-action-error"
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
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

type DialogMode = "save" | "rename" | "duplicate"

export function SavedViewMenu({
  listKey,
  currentPayload,
  currentStateValid=true,
  applyDefault,
  onApply,
  onReset,
}: {
  listKey: string
  currentStateValid?: boolean
  currentPayload: SavedViewPayload
  applyDefault: boolean
  onApply: (payload: SavedViewPayload) => void
  onReset: () => void
}) {
  const formId = React.useId()
  const queryClient = useAppQueryClient()
  const [selectedId, setSelectedId] = React.useState("")
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [dialogMode, setDialogMode] = React.useState<DialogMode | null>(null)
  const [dialogName, setDialogName] = React.useState("")
  const [deleteConfirmOpen, setDeleteConfirmOpen] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const defaultAppliedKeyRef = React.useRef<string | null>(null)

  const viewsQueryKey = React.useMemo(() => ["saved-views", listKey] as const, [listKey])
  const viewsQuery = useAppQuery<SavedView[]>({
    queryKey: viewsQueryKey,
    queryFn: async () => {
      const next = await listSavedViews(listKey)
      if (applyDefault && defaultAppliedKeyRef.current !== listKey) {
        defaultAppliedKeyRef.current = listKey
        const defaultView = next.find((view) => view.isDefault)
        if (defaultView) {
          setSelectedId(defaultView.id)
          onApply(defaultView.payload)
        }
      }
      return next
    },
    staleTime: 60_000,
    retry: false,
  })
  const views = viewsQuery.data ?? []
  const selected = views.find((view) => view.id === selectedId)

  const setViews = React.useCallback(
    (updater: (current: SavedView[]) => SavedView[]) => {
      queryClient.setQueryData<SavedView[]>(viewsQueryKey, (prev) => updater(prev ?? []))
    },
    [queryClient, viewsQueryKey]
  )

  function openDialog(mode: DialogMode, view?: SavedView) {
    setMenuOpen(false)
    setDialogMode(mode)
    setDialogName(mode === "save" ? "" : view?.name ?? "")
  }

  async function submitDialog(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dialogMode || !dialogName.trim()) return
    if(dialogMode==="save"&&!currentStateValid){toast.error("Resolve the filter error before saving this view.");return}
    setBusy(true)
    try {
      const result =
        dialogMode === "save"
          ? await saveView({ listKey, name: dialogName, payload: currentPayload })
          : dialogMode === "rename" && selected
            ? await renameView(selected.id, dialogName)
            : selected
              ? await duplicateView(selected.id, dialogName)
              : null
      if (!result) {
        toast.error("Select a view first")
        return
      }
      if (!result.ok) {
        showActionError(result)
        return
      }
      setViews((current) => {
        if (dialogMode === "save" || dialogMode === "duplicate") return [...current, result.data]
        return current.map((view) => (view.id === result.data.id ? result.data : view))
      })
      setSelectedId(result.data.id)
      setDialogMode(null)
      toast.success(dialogMode === "rename" ? "View renamed" : "View saved")
    } catch {
      toast.error("Could not save view. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  async function updateSelected() {
    if (!selected || !currentStateValid) return
    setBusy(true)
    try {
      const result = await updateView(selected.id, currentPayload)
      if (!result.ok) { showActionError(result); return }
      setViews(current => current.map(view => view.id === result.data.id ? result.data : view))
      toast.success("View updated")
    } catch { toast.error("Could not update view. Please try again.") }
    finally { setBusy(false) }
  }

  async function makeDefault() {
    if (!selected) return
    setBusy(true)
    try {
      const result = await setDefaultView(selected.id)
      if (!result.ok) {
        showActionError(result)
        return
      }
      setViews((current) =>
        current.map((view) => ({ ...view, isDefault: view.id === result.data.id }))
      )
      toast.success("Default view updated")
    } finally {
      setBusy(false)
    }
  }

  async function removeSelected() {
    if (!selected) return
    setBusy(true)
    try {
      const result = await deleteView(selected.id)
      if (!result.ok) {
        showActionError(result)
        return
      }
      setViews((current) => current.filter((view) => view.id !== selected.id))
      setSelectedId("")
      setDeleteConfirmOpen(false)
      toast.success("View deleted")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" aria-label="Saved views">
              <Bookmark className="size-4" />
              <span className="hidden sm:inline">Views</span>
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Saved views</DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuRadioGroup
            value={selectedId}
            onValueChange={(id) => {
              const view = views.find((candidate) => candidate.id === id)
              if (!view) return
              setSelectedId(id)
              onApply(view.payload)
            }}
          >
            {views.map((view) => (
              <DropdownMenuRadioItem key={view.id} value={view.id}>
                {view.name}
                {view.isDefault ? <Star className="ml-auto size-3 text-amber-500" /> : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {views.length ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem disabled={!currentStateValid} onClick={() => openDialog("save")}>
            <Plus /> Save current view
          </DropdownMenuItem>
          {selected ? (
            <>
              <DropdownMenuItem disabled={busy||!currentStateValid} onClick={() => void updateSelected()}>
                <Bookmark /> Update with current settings
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openDialog("rename", selected)}>
                <Pencil /> Rename
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openDialog("duplicate", selected)}>
                <Copy /> Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy || selected.isDefault} onClick={() => void makeDefault()}>
                <Star /> Set as default
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  setMenuOpen(false)
                  setDeleteConfirmOpen(true)
                }}
              >
                <Trash2 /> Delete
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setSelectedId("")
              onReset()
            }}
          >
            <RotateCcw /> Reset to base view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={dialogMode !== null} onOpenChange={(open) => !open && !busy && setDialogMode(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dialogMode === "rename" ? "Rename view" : dialogMode === "duplicate" ? "Duplicate view" : "Save view"}
            </DialogTitle>
            <DialogDescription>Give this table configuration a name.</DialogDescription>
          </DialogHeader>
          <form id={formId} onSubmit={submitDialog} className="grid gap-2">
            <Label htmlFor={`${formId}-name`} required>View name</Label>
            <Input
              id={`${formId}-name`}
              autoFocus
              value={dialogName}
              onChange={(event) => setDialogName(event.target.value)}
              placeholder="e.g. Open accounts"
              maxLength={100}
              disabled={busy}
            />
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDialogMode(null)}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={busy || !dialogName.trim()}>
              {busy
                ? dialogMode === "duplicate" ? "Duplicating…" : "Saving…"
                : dialogMode === "duplicate" ? "Duplicate" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteConfirmOpen && !!selected}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleteConfirmOpen(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete saved view?</AlertDialogTitle>
            <AlertDialogDescription>
              {selected ? `“${selected.name}” will be permanently removed.` : "This view will be removed."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => void removeSelected()}
            >
              {busy ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
