"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CopyPlus, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Combobox } from "@/components/ui/combobox"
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
  DIALOG_FORM_BODY_CLASS,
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

const NONE = "__none__"

export function CloneFunnelDialog({
  sourceFunnelId,
  sourceFunnelName,
  compact = false,
  label = "Clone funnel",
  variant = "outline",
}: {
  sourceFunnelId: string
  sourceFunnelName: string
  compact?: boolean
  /** Trigger text for the full-size button. */
  label?: string
  variant?: "outline" | "ghost"
}) {
  const router = useRouter()
  const formId = React.useId()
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

  const contactOptions = React.useMemo(
    () => [
      { value: NONE, label: "None" },
      ...contacts.map((c) => ({ value: c.id, label: c.name })),
    ],
    [contacts]
  )

  const currencyItems = React.useMemo(
    () => currencies.map((c) => ({ value: c, label: c })),
    [currencies]
  )

  const inheritedSummary = React.useMemo(() => {
    if (!draft) return ""
    return [
      draft.currency || null,
      draft.projectYear.trim() || null,
      draft.isRenewal ? "Renewal" : null,
      customFieldDefs.length > 0 ? `${customFieldDefs.length} custom` : null,
    ]
      .filter(Boolean)
      .join(" · ")
  }, [draft, customFieldDefs.length])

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
            <Button type="button" variant={variant}>
              <CopyPlus className="size-4" />
              {label}
            </Button>
          )
        }
      />
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Clone Funnel</DialogTitle>
          <DialogDescription>
            Creates a new Funnel at stage <strong>0e</strong> under{" "}
            <strong>{draft?.opportunityName ?? "the same Opportunity"}</strong>. Estimated amount,
            expected close date, quotations, products, milestones, and attachments are not copied.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <>
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading funnel settings…
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : !draft ? (
          <>
            <p className="text-sm text-destructive">{error || "Unable to load funnel."}</p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <form id={formId} onSubmit={onSubmit} className={DIALOG_FORM_BODY_CLASS}>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${formId}-name`} required>
                  Funnel name
                </Label>
                <Input
                  id={`${formId}-name`}
                  required
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="grid min-w-0 gap-1.5">
                <Label required>Project nature</Label>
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

              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${formId}-contact`}>Primary contact</Label>
                <Combobox
                  id={`${formId}-contact`}
                  value={draft.primaryPersonId || NONE}
                  onChange={(value) =>
                    setDraft({
                      ...draft,
                      primaryPersonId: !value || value === NONE ? "" : value,
                    })
                  }
                  options={contactOptions}
                  placeholder="None"
                  searchPlaceholder="Search contacts…"
                  emptyMessage="No contacts found."
                />
              </div>

              <details className="min-w-0 rounded-lg border px-3 py-2">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
                  <span>More options (inherited)</span>
                  {inheritedSummary ? (
                    <span className="truncate text-xs font-normal text-muted-foreground">
                      {inheritedSummary}
                    </span>
                  ) : null}
                </summary>

                <div className="grid min-w-0 gap-3 pt-3">
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor={`${formId}-currency`}>Currency</Label>
                      <Select
                        value={draft.currency}
                        onValueChange={(value) => value && setDraft({ ...draft, currency: value })}
                        items={currencyItems}
                      >
                        <SelectTrigger id={`${formId}-currency`} width="full">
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

                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor={`${formId}-year`}>Project / license year</Label>
                      <Input
                        id={`${formId}-year`}
                        type="number"
                        min="1900"
                        max="2100"
                        value={draft.projectYear}
                        onChange={(e) => setDraft({ ...draft, projectYear: e.target.value })}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-md border px-3 py-2">
                    <Label htmlFor={`${formId}-renewal`} className="text-sm font-normal">
                      Renewal deal
                    </Label>
                    <Switch
                      id={`${formId}-renewal`}
                      checked={draft.isRenewal}
                      onCheckedChange={(checked) => setDraft({ ...draft, isRenewal: checked })}
                    />
                  </div>

                  <div className="grid min-w-0 gap-1.5">
                    <Label htmlFor={`${formId}-desc`}>Description</Label>
                    <Textarea
                      id={`${formId}-desc`}
                      rows={3}
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                  </div>

                  {customFieldDefs.length > 0 ? (
                    <div className="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-2">
                      {customFieldDefs.map((def) => {
                        const fieldId = `${formId}-cf-${def.key}`
                        const selectItems = [
                          { value: NONE, label: "None" },
                          ...(def.options ?? []).map((o) => ({ value: o, label: o })),
                        ]
                        return (
                          <div key={def.key} className="grid min-w-0 gap-1">
                            <Label htmlFor={fieldId} className="text-xs">
                              {def.label}
                            </Label>
                            {def.type === "checkbox" ? (
                              <Switch
                                id={fieldId}
                                checked={draft.customFields[def.key] === "true"}
                                onCheckedChange={(checked) =>
                                  setDraft({
                                    ...draft,
                                    customFields: {
                                      ...draft.customFields,
                                      [def.key]: checked ? "true" : "false",
                                    },
                                  })
                                }
                              />
                            ) : def.type === "select" ? (
                              <Select
                                value={draft.customFields[def.key] || NONE}
                                onValueChange={(value) =>
                                  setDraft({
                                    ...draft,
                                    customFields: {
                                      ...draft.customFields,
                                      [def.key]: !value || value === NONE ? "" : value,
                                    },
                                  })
                                }
                                items={selectItems}
                              >
                                <SelectTrigger id={fieldId} width="full">
                                  <SelectValue placeholder="None" />
                                </SelectTrigger>
                                <SelectContent alignItemWithTrigger={false}>
                                  {selectItems.map((opt) => (
                                    <SelectItem key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                id={fieldId}
                                value={draft.customFields[def.key] ?? ""}
                                type={def.type === "number" ? "number" : def.type === "date" ? "date" : "text"}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    customFields: {
                                      ...draft.customFields,
                                      [def.key]: e.target.value,
                                    },
                                  })
                                }
                              />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              </details>

              {error ? <p className="text-sm text-destructive">{error}</p> : null}
            </form>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" form={formId} disabled={submitting}>
                {submitting ? "Cloning…" : "Create cloned funnel"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
