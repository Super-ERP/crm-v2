"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CopyPlus, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showActionError } from "@/lib/show-action-error"
import type { FunnelClonePrefill } from "@/lib/funnel-clone"
import type { CustomFunnelField } from "@/lib/stage-gate"
import { cloneFunnel, getCloneFunnelPrefill } from "./actions"

export function CloneFunnelDialog({
  sourceFunnelId,
  sourceFunnelName,
  compact = false,
  label = "Clone funnel",
}: {
  sourceFunnelId: string
  sourceFunnelName: string
  compact?: boolean
  /** Trigger text for the full-size button. */
  label?: string
}) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState("")
  const [contacts, setContacts] = React.useState<{ id: string; name: string }[]>([])
  const [projectNatures, setProjectNatures] = React.useState<{ code: string; name: string }[]>([])
  const [currencies, setCurrencies] = React.useState<string[]>([])
  const [customFieldDefs, setCustomFieldDefs] = React.useState<CustomFunnelField[]>([])
  const [draft, setDraft] = React.useState<FunnelClonePrefill | null>(null)

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (!nextOpen) return
    setLoading(true)
    setError("")
    void getCloneFunnelPrefill(sourceFunnelId)
      .then((res) => {
        if (!res.ok) {
          setError(res.error || "Could not load funnel details.")
          return
        }
        setDraft(res.data.prefill)
        setContacts(res.data.contacts)
        setProjectNatures(res.data.projectNatures)
        setCurrencies(res.data.currencies)
        setCustomFieldDefs(res.data.customFieldDefs)
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not load funnel details.")
      })
      .finally(() => {
        setLoading(false)
      })
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!draft) return
    if (!draft.name.trim()) {
      setError("Funnel name is required.")
      return
    }
    if (draft.projectNatures.length === 0) {
      setError("Select a Project Nature.")
      return
    }
    setSubmitting(true)
    setError("")
    const res = await cloneFunnel(sourceFunnelId, {
      name: draft.name.trim(),
      projectNatures: draft.projectNatures,
      projectNatureCode: draft.projectNatures[0] ?? null,
      currency: draft.currency,
      primaryPersonId: draft.primaryPersonId || null,
      projectYear: draft.projectYear.trim() ? Number(draft.projectYear) : null,
      isRenewal: draft.isRenewal,
      recognizedPercent: draft.recognizedPercent.trim() || null,
      description: draft.description.trim() || null,
      customFields: draft.customFields,
    })
    setSubmitting(false)
    if (!res.ok) {
      showActionError(res)
      return
    }
    setOpen(false)
    if (res.data.pending) {
      toast.success("Clone submitted for manager approval", {
        description: "The cloned funnel will be created at stage 0e once approved.",
      })
      router.refresh()
    } else {
      toast.success("Funnel cloned at stage 0e")
      router.push(`/funnel/${res.data.id}`)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          compact ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={`Clone ${sourceFunnelName}`}
              aria-label={`Clone ${sourceFunnelName}`}
            >
              <CopyPlus className="size-4" />
            </Button>
          ) : (
            <Button type="button" variant="outline">
              <CopyPlus className="size-4" />
              {label}
            </Button>
          )
        }
      />
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Clone Funnel</DialogTitle>
          <DialogDescription>
            Creates a new Funnel at stage <strong>0e</strong> under{" "}
            <strong>{draft?.opportunityName ?? "the same Opportunity"}</strong>. Estimated amount,
            expected close date, quotations, products, milestones, and attachments are not copied.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Loading funnel settings…
          </div>
        ) : !draft ? (
          <p className="text-sm text-destructive">{error || "Unable to load funnel."}</p>
        ) : (
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="clone-funnel-name">Funnel name *</Label>
              <Input
                id="clone-funnel-name"
                required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>

            <div className="grid gap-1.5">
              <Label>Project nature *</Label>
              <div className="flex flex-wrap gap-1.5">
                {projectNatures.map((n) => {
                  const selected = draft.projectNatures.includes(n.code)
                  return (
                    <ChoiceChip
                      key={n.code}
                      selected={selected}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          projectNatures: selected ? [] : [n.code],
                          projectNatureCode: selected ? "" : n.code,
                        })
                      }
                    >
                      {n.name}
                    </ChoiceChip>
                  )
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label>Currency</Label>
                <Select
                  value={draft.currency}
                  onValueChange={(value) => value && setDraft({ ...draft, currency: value })}
                >
                  <SelectTrigger width="full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {currencies.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label>Primary contact</Label>
                <Select
                  value={draft.primaryPersonId || "__none__"}
                  onValueChange={(value) =>
                    setDraft({ ...draft, primaryPersonId: !value || value === "__none__" ? "" : value })
                  }
                >
                  <SelectTrigger width="full">
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectItem value="__none__">None</SelectItem>
                    {contacts.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="clone-funnel-year">Project / license year</Label>
                <Input
                  id="clone-funnel-year"
                  type="number"
                  min="1900"
                  max="2100"
                  value={draft.projectYear}
                  onChange={(e) => setDraft({ ...draft, projectYear: e.target.value })}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="clone-funnel-rec">Recognized %</Label>
                <Input
                  id="clone-funnel-rec"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={draft.recognizedPercent}
                  onChange={(e) => setDraft({ ...draft, recognizedPercent: e.target.value })}
                />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <Label htmlFor="clone-funnel-renewal" className="text-sm font-normal">
                Renewal deal
              </Label>
              <Switch
                id="clone-funnel-renewal"
                checked={draft.isRenewal}
                onCheckedChange={(checked) => setDraft({ ...draft, isRenewal: checked })}
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="clone-funnel-desc">Description</Label>
              <Textarea
                id="clone-funnel-desc"
                rows={3}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </div>

            {customFieldDefs.length > 0 ? (
              <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                {customFieldDefs.map((def) => (
                  <div key={def.key} className="grid gap-1">
                    <Label className="text-xs">{def.label}</Label>
                    {def.type === "checkbox" ? (
                      <Switch
                        checked={draft.customFields[def.key] === "true"}
                        onCheckedChange={(checked) =>
                          setDraft({
                            ...draft,
                            customFields: { ...draft.customFields, [def.key]: checked ? "true" : "false" },
                          })
                        }
                      />
                    ) : (
                      <Input
                        value={draft.customFields[def.key] ?? ""}
                        type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            customFields: { ...draft.customFields, [def.key]: e.target.value },
                          })
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : null}

            {error ? <p className="text-sm text-destructive">{error}</p> : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Cloning…" : "Create cloned funnel"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
