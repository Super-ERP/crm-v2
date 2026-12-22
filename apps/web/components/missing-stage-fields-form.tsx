"use client"

import * as React from "react"
import { toast } from "sonner"
import { showActionError } from "@/lib/show-action-error"
import { useAppQuery } from "@/hooks/use-app-query"
import { OPPORTUNITY_STAGE_FIELD_KEYS, REQUIRABLE_FIELDS, type CustomFunnelField } from "@/lib/stage-gate"
import { getStageMissingFieldsData, type StageMissingFieldsData } from "@/app/(app)/funnel/commit-setup-actions"
import { updateOpportunity, type OpportunityInput } from "@/app/(app)/funnel/actions"
import type { OpportunityContainerUpdateInput } from "@/app/(app)/opportunities/actions"
import { Button } from "@/components/ui/button"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Combobox } from "@/components/ui/combobox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { StatusCallout } from "@/components/status-callout"

const INVOICE_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const

const PROCUREMENT_STAGE_OPTIONS = [
  "RFI",
  "RFQ",
  "RFP",
  "Direct Award",
  "E-Bidding",
] as const

function yearOptions(currentValue: string): string[] {
  const baseYear = new Date().getFullYear()
  const years = new Set<number>()
  for (let y = baseYear - 2; y <= baseYear + 5; y++) years.add(y)
  const parsed = Number(currentValue)
  if (Number.isInteger(parsed) && parsed > 1900 && parsed < 9999) years.add(parsed)
  return [...years].sort((a, b) => a - b).map(String)
}

function procurementOptions(currentValue: string): string[] {
  const options: string[] = [...PROCUREMENT_STAGE_OPTIONS]
  if (currentValue && !options.includes(currentValue)) options.unshift(currentValue)
  return options
}

type DraftValues = {
  estimatedAmount?: string
  expectedCloseDate?: string
  primaryPersonId?: string
  projectNatures?: string[]
  procurementStage?: string
  negotiationDone?: boolean
  negotiationDate?: string
  expectedInvoiceMonth?: string
  expectedInvoiceYear?: string
  projectYear?: string
  awardDate?: string
  purchaseOrderNumber?: string
  contract?: string
  vision?: string
  pain?: string
  value?: string
  control?: string
  ownerContactId?: string
  ownerBudgetLimit?: string
  estimatedBudget?: string
  estimatedCloseDate?: string
  powerSponsorContactId?: string
  powerSponsorBudgetLimit?: string
  customFields?: Record<string, string>
}

export function MissingStageFieldsForm({
  funnelId,
  missingKeys,
  labels = {},
  onSaved,
  submitLabel = "Save & continue",
  footer,
}: {
  funnelId: string
  missingKeys: string[]
  labels?: Record<string, string>
  onSaved: () => void | Promise<void>
  submitLabel?: string
  footer?: (ctx: { saving: boolean; canSubmit: boolean; submit: () => void }) => React.ReactNode
}) {
  const keys = React.useMemo(
    () => missingKeys.filter((k) => k !== "quote"),
    [missingKeys]
  )
  const [draft, setDraft] = React.useState<DraftValues>({})
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState("")

  const dataQuery = useAppQuery<StageMissingFieldsData>({
    queryKey: ["stage-missing-fields", funnelId],
    queryFn: () => getStageMissingFieldsData(funnelId),
    staleTime: 0,
    retry: false,
  })
  const data = dataQuery.data ?? null

  function setField<K extends keyof DraftValues>(key: K, value: DraftValues[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  function setCustom(key: string, value: string) {
    setDraft((prev) => ({
      ...prev,
      customFields: { ...(prev.customFields ?? {}), [key]: value },
    }))
  }

  const labelFor = (key: string, customDef?: CustomFunnelField) =>
    labels[key] ??
    customDef?.label ??
    (REQUIRABLE_FIELDS as Record<string, { label: string } | undefined>)[key]?.label ??
    key

  function currentVal<T extends string | boolean | string[]>(
    key: keyof DraftValues,
    fallback: T
  ): T {
    return (draft[key] !== undefined ? draft[key] : fallback) as T
  }

  async function submit() {
    if (!data || saving) return
    setError("")

    const funnelPatch: Partial<OpportunityInput> = {}
    const oppPatch: OpportunityContainerUpdateInput = {}
    const customPatch: Record<string, string> = {}

    for (const key of keys) {
      switch (key) {
        case "estimate":
          funnelPatch.estimatedAmount = currentVal("estimatedAmount", data.estimatedAmount).trim() || null
          break
        case "closeDate":
          funnelPatch.expectedCloseDate = currentVal("expectedCloseDate", data.expectedCloseDate).trim() || null
          break
        case "contact":
          funnelPatch.primaryPersonId = currentVal("primaryPersonId", data.primaryPersonId).trim() || null
          break
        case "nature":
          funnelPatch.projectNatures = currentVal("projectNatures", data.projectNatures)
          break
        case "procurementStage":
          funnelPatch.procurementStage = currentVal("procurementStage", data.procurementStage).trim() || null
          break
        case "negotiationDone":
          funnelPatch.negotiationDone = currentVal("negotiationDone", data.negotiationDone)
          break
        case "negotiationDate":
          funnelPatch.negotiationDate = currentVal("negotiationDate", data.negotiationDate).trim() || null
          break
        case "expectedInvoice": {
          funnelPatch.expectedInvoiceMonth = currentVal("expectedInvoiceMonth", data.expectedInvoiceMonth).trim() || null
          const yearRaw = currentVal("expectedInvoiceYear", data.expectedInvoiceYear).trim()
          funnelPatch.expectedInvoiceYear = yearRaw ? Number(yearRaw) : null
          break
        }
        case "projectYear": {
          const yearRaw = currentVal("projectYear", data.projectYear).trim()
          funnelPatch.projectYear = yearRaw ? Number(yearRaw) : null
          break
        }
        case "awardDate":
          funnelPatch.awardDate = currentVal("awardDate", data.awardDate).trim() || null
          break
        case "purchaseOrderNumber":
          funnelPatch.purchaseOrderNumber = currentVal("purchaseOrderNumber", data.purchaseOrderNumber).trim() || null
          break
        case "contract":
          funnelPatch.contract = currentVal("contract", data.contract).trim() || null
          break
        case "vision":
          oppPatch.vision = currentVal("vision", data.opportunity.vision).trim() || null
          break
        case "objective":
          oppPatch.pain = currentVal("pain", data.opportunity.pain).trim() || null
          break
        case "value":
          oppPatch.value = currentVal("value", data.opportunity.value).trim() || null
          break
        case "control":
          oppPatch.control = currentVal("control", data.opportunity.control).trim() || null
          break
        case "ownerContact":
          oppPatch.ownerContactId = currentVal("ownerContactId", data.opportunity.ownerContactId).trim() || null
          break
        case "ownerBudgetLimit":
          oppPatch.ownerBudgetLimit = currentVal("ownerBudgetLimit", data.opportunity.ownerBudgetLimit).trim() || null
          break
        case "oppEstimatedBudget":
          oppPatch.estimatedBudget = currentVal("estimatedBudget", data.opportunity.estimatedBudget).trim() || null
          break
        case "oppEstimatedCloseDate":
          oppPatch.estimatedCloseDate = currentVal("estimatedCloseDate", data.opportunity.estimatedCloseDate).trim() || null
          break
        case "powerSponsorContact":
          oppPatch.powerSponsorContactId = currentVal("powerSponsorContactId", data.opportunity.powerSponsorContactId).trim() || null
          break
        case "powerSponsorBudgetLimit":
          oppPatch.powerSponsorBudgetLimit = currentVal("powerSponsorBudgetLimit", data.opportunity.powerSponsorBudgetLimit).trim() || null
          break
        default: {
          const customDef = data.customFieldDefs.find((f) => f.key === key)
          if (customDef) {
            const val = draft.customFields?.[key] ?? data.customFields[key] ?? ""
            customPatch[key] = val
          }
          break
        }
      }
    }

    if (Object.keys(customPatch).length > 0) {
      funnelPatch.customFields = { ...data.customFields, ...customPatch }
    }

    setSaving(true)
    try {
      const res = await updateOpportunity(funnelId, {
        ...funnelPatch,
        ...(Object.keys(oppPatch).length > 0 ? { opportunityFields: oppPatch } : {}),
      })
      if (!res.ok) {
        showActionError(res)
        setError(res.error)
        return
      }
      toast.success("Required fields saved")
      setDraft({})
      await onSaved()
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not save required fields."
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  function isFieldFilled(key: string): boolean {
    if (!data) return false
    const nonEmpty = (v: string) => v.trim().length > 0
    const posNum = (v: string) => nonEmpty(v) && Number(v) > 0
    switch (key) {
      case "estimate": return posNum(currentVal("estimatedAmount", data.estimatedAmount))
      case "closeDate": return nonEmpty(currentVal("expectedCloseDate", data.expectedCloseDate))
      case "contact": return nonEmpty(currentVal("primaryPersonId", data.primaryPersonId))
      case "nature": return currentVal("projectNatures", data.projectNatures).length > 0
      case "procurementStage": return nonEmpty(currentVal("procurementStage", data.procurementStage))
      case "negotiationDone": return currentVal("negotiationDone", data.negotiationDone)
      case "negotiationDate": return nonEmpty(currentVal("negotiationDate", data.negotiationDate))
      case "expectedInvoice":
        return (
          nonEmpty(currentVal("expectedInvoiceMonth", data.expectedInvoiceMonth)) &&
          nonEmpty(currentVal("expectedInvoiceYear", data.expectedInvoiceYear))
        )
      case "projectYear": return nonEmpty(currentVal("projectYear", data.projectYear))
      case "awardDate": return nonEmpty(currentVal("awardDate", data.awardDate))
      case "purchaseOrderNumber": return nonEmpty(currentVal("purchaseOrderNumber", data.purchaseOrderNumber))
      case "contract": return nonEmpty(currentVal("contract", data.contract))
      case "vision": return nonEmpty(currentVal("vision", data.opportunity.vision))
      case "objective": return nonEmpty(currentVal("pain", data.opportunity.pain))
      case "value": return nonEmpty(currentVal("value", data.opportunity.value))
      case "control": return nonEmpty(currentVal("control", data.opportunity.control))
      case "ownerContact": return nonEmpty(currentVal("ownerContactId", data.opportunity.ownerContactId))
      case "ownerBudgetLimit": return posNum(currentVal("ownerBudgetLimit", data.opportunity.ownerBudgetLimit))
      case "oppEstimatedBudget": return posNum(currentVal("estimatedBudget", data.opportunity.estimatedBudget))
      case "oppEstimatedCloseDate": return nonEmpty(currentVal("estimatedCloseDate", data.opportunity.estimatedCloseDate))
      case "powerSponsorContact": return nonEmpty(currentVal("powerSponsorContactId", data.opportunity.powerSponsorContactId))
      case "powerSponsorBudgetLimit": return posNum(currentVal("powerSponsorBudgetLimit", data.opportunity.powerSponsorBudgetLimit))
      default: {
        const def = data.customFieldDefs.find((f) => f.key === key)
        const val = (draft.customFields?.[key] ?? data.customFields[key] ?? "").trim()
        return def?.type === "checkbox" ? val === "true" : nonEmpty(val)
      }
    }
  }

  const allFilled = !!data && keys.every(isFieldFilled)
  const canSubmit = !!data && !saving && keys.length > 0 && allFilled

  if (dataQuery.isError) {
    const message = dataQuery.error instanceof Error ? dataQuery.error.message : "Could not load missing fields."
    return <StatusCallout tone="danger">{message}</StatusCallout>
  }
  if (!data) {
    return <p role="status" className="py-4 text-sm text-muted-foreground">Loading required fields…</p>
  }

  const contactOptions = data.contacts.map((c) => ({ value: c.id, label: c.label }))
  const hasOppFields = keys.some((k) => OPPORTUNITY_STAGE_FIELD_KEYS.has(k))
  const filledCount = keys.filter(isFieldFilled).length

  function renderField(key: string): React.ReactNode {
    if (!data) return null
    const id = `stage-missing-${key}`
    switch (key) {
      case "estimate": {
        const value = currentVal("estimatedAmount", data.estimatedAmount)
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)} ({data.currency})</Label>
            <Input
              id={id}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              value={value}
              onChange={(e) => setField("estimatedAmount", e.target.value)}
            />
          </div>
        )
      }
      case "closeDate":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              type="date"
              value={currentVal("expectedCloseDate", data.expectedCloseDate)}
              onChange={(e) => setField("expectedCloseDate", e.target.value)}
            />
          </div>
        )
      case "contact":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Combobox
              id={id}
              value={currentVal("primaryPersonId", data.primaryPersonId)}
              onChange={(v) => setField("primaryPersonId", v)}
              options={contactOptions}
              placeholder="Select contact…"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts in this account family."
            />
          </div>
        )
      case "nature": {
        const selected = currentVal("projectNatures", data.projectNatures)
        return (
          <div key={key} className="grid gap-1.5">
            <Label required>{labelFor(key)}</Label>
            <div className="flex flex-wrap gap-1.5">
              {data.projectNaturesCatalog.map((item) => {
                const active = selected.includes(item.code)
                return (
                  <ChoiceChip
                    key={item.code}
                    selected={active}
                    onClick={() => {
                      const next = active
                        ? selected.filter((c) => c !== item.code)
                        : [...selected, item.code]
                      setField("projectNatures", next)
                    }}
                  >
                    {item.name}
                  </ChoiceChip>
                )
              })}
            </div>
          </div>
        )
      }
      case "procurementStage": {
        const val = currentVal("procurementStage", data.procurementStage)
        const opts = procurementOptions(val)
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Select
              value={val}
              onValueChange={(v) => setField("procurementStage", (v as string) ?? "")}
              items={opts.map((o) => ({ value: o, label: o }))}
            >
              <SelectTrigger id={id} width="full">
                <SelectValue placeholder="Select procurement stage…" />
              </SelectTrigger>
              <SelectContent>
                {opts.map((o) => (
                  <SelectItem key={o} value={o}>{o}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )
      }
      case "negotiationDone": {
        const checked = currentVal("negotiationDone", data.negotiationDone)
        return (
          <div key={key} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
            <Label htmlFor={id} required className="cursor-pointer">{labelFor(key)}</Label>
            <Switch
              id={id}
              checked={checked}
              onCheckedChange={(v) => setField("negotiationDone", v === true)}
            />
          </div>
        )
      }
      case "negotiationDate":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              type="date"
              value={currentVal("negotiationDate", data.negotiationDate)}
              onChange={(e) => setField("negotiationDate", e.target.value)}
            />
          </div>
        )
      case "expectedInvoice": {
        const month = currentVal("expectedInvoiceMonth", data.expectedInvoiceMonth)
        const year = currentVal("expectedInvoiceYear", data.expectedInvoiceYear)
        const years = yearOptions(year)
        return (
          <div key={key} className="grid gap-1.5">
            <Label required>{labelFor(key)}</Label>
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={month}
                onValueChange={(v) => setField("expectedInvoiceMonth", (v as string) ?? "")}
                items={INVOICE_MONTHS.map((m) => ({ value: m, label: m }))}
              >
                <SelectTrigger id={`${id}-month`} width="full" aria-label="Expected invoice month">
                  <SelectValue placeholder="Month…" />
                </SelectTrigger>
                <SelectContent>
                  {INVOICE_MONTHS.map((m) => (
                    <SelectItem key={m} value={m}>{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={year}
                onValueChange={(v) => setField("expectedInvoiceYear", (v as string) ?? "")}
                items={years.map((y) => ({ value: y, label: y }))}
              >
                <SelectTrigger id={`${id}-year`} width="full" aria-label="Expected invoice year">
                  <SelectValue placeholder="Year…" />
                </SelectTrigger>
                <SelectContent>
                  {years.map((y) => (
                    <SelectItem key={y} value={y}>{y}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )
      }
      case "projectYear": {
        const year = currentVal("projectYear", data.projectYear)
        const years = yearOptions(year)
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Select
              value={year}
              onValueChange={(v) => setField("projectYear", (v as string) ?? "")}
              items={years.map((y) => ({ value: y, label: y }))}
            >
              <SelectTrigger id={id} width="full">
                <SelectValue placeholder="Select year…" />
              </SelectTrigger>
              <SelectContent>
                {years.map((y) => (
                  <SelectItem key={y} value={y}>{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )
      }
      case "awardDate":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              type="date"
              value={currentVal("awardDate", data.awardDate)}
              onChange={(e) => setField("awardDate", e.target.value)}
            />
          </div>
        )
      case "purchaseOrderNumber":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              value={currentVal("purchaseOrderNumber", data.purchaseOrderNumber)}
              onChange={(e) => setField("purchaseOrderNumber", e.target.value)}
            />
          </div>
        )
      case "contract":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              value={currentVal("contract", data.contract)}
              onChange={(e) => setField("contract", e.target.value)}
            />
          </div>
        )
      case "vision":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Textarea
              id={id}
              rows={2}
              value={currentVal("vision", data.opportunity.vision)}
              onChange={(e) => setField("vision", e.target.value)}
            />
          </div>
        )
      case "objective":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Textarea
              id={id}
              rows={2}
              value={currentVal("pain", data.opportunity.pain)}
              onChange={(e) => setField("pain", e.target.value)}
            />
          </div>
        )
      case "value":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Textarea
              id={id}
              rows={2}
              value={currentVal("value", data.opportunity.value)}
              onChange={(e) => setField("value", e.target.value)}
            />
          </div>
        )
      case "control":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Textarea
              id={id}
              rows={2}
              value={currentVal("control", data.opportunity.control)}
              onChange={(e) => setField("control", e.target.value)}
            />
          </div>
        )
      case "ownerContact":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Combobox
              id={id}
              value={currentVal("ownerContactId", data.opportunity.ownerContactId)}
              onChange={(v) => setField("ownerContactId", v)}
              options={contactOptions}
              placeholder="Select contact…"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts in this account family."
            />
          </div>
        )
      case "ownerBudgetLimit":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)} ({data.currency})</Label>
            <Input
              id={id}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              value={currentVal("ownerBudgetLimit", data.opportunity.ownerBudgetLimit)}
              onChange={(e) => setField("ownerBudgetLimit", e.target.value)}
            />
          </div>
        )
      case "oppEstimatedBudget":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)} ({data.currency})</Label>
            <Input
              id={id}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              value={currentVal("estimatedBudget", data.opportunity.estimatedBudget)}
              onChange={(e) => setField("estimatedBudget", e.target.value)}
            />
          </div>
        )
      case "oppEstimatedCloseDate":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Input
              id={id}
              type="date"
              value={currentVal("estimatedCloseDate", data.opportunity.estimatedCloseDate)}
              onChange={(e) => setField("estimatedCloseDate", e.target.value)}
            />
          </div>
        )
      case "powerSponsorContact":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)}</Label>
            <Combobox
              id={id}
              value={currentVal("powerSponsorContactId", data.opportunity.powerSponsorContactId)}
              onChange={(v) => setField("powerSponsorContactId", v)}
              options={contactOptions}
              placeholder="Select contact…"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts in this account family."
            />
          </div>
        )
      case "powerSponsorBudgetLimit":
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key)} ({data.currency})</Label>
            <Input
              id={id}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              value={currentVal("powerSponsorBudgetLimit", data.opportunity.powerSponsorBudgetLimit)}
              onChange={(e) => setField("powerSponsorBudgetLimit", e.target.value)}
            />
          </div>
        )
      default: {
        const def = data.customFieldDefs.find((f) => f.key === key)
        if (!def) return null
        const val = draft.customFields?.[key] ?? data.customFields[key] ?? ""
        const type = def.type ?? "text"
        if (type === "checkbox") {
          return (
            <div key={key} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
              <div className="grid gap-0.5">
                <Label htmlFor={id} required className="cursor-pointer">{labelFor(key, def)}</Label>
                {def.description ? <p className="text-xs text-muted-foreground">{def.description}</p> : null}
              </div>
              <Switch
                id={id}
                checked={val === "true"}
                onCheckedChange={(v) => setCustom(key, v === true ? "true" : "false")}
              />
            </div>
          )
        }
        if (type === "select") {
          const opts = def.options ?? []
          return (
            <div key={key} className="grid gap-1.5">
              <Label htmlFor={id} required>{labelFor(key, def)}</Label>
              <Select
                value={val}
                onValueChange={(v) => setCustom(key, (v as string) ?? "")}
                items={opts.map((o) => ({ value: o, label: o }))}
              >
                <SelectTrigger id={id} width="full">
                  <SelectValue placeholder="Select…" />
                </SelectTrigger>
                <SelectContent>
                  {opts.map((o) => (
                    <SelectItem key={o} value={o}>{o}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {def.description ? <p className="text-xs text-muted-foreground">{def.description}</p> : null}
            </div>
          )
        }
        return (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={id} required>{labelFor(key, def)}</Label>
            <Input
              id={id}
              type={type === "number" ? "number" : type === "date" ? "date" : "text"}
              value={val}
              onChange={(e) => setCustom(key, e.target.value)}
            />
            {def.description ? <p className="text-xs text-muted-foreground">{def.description}</p> : null}
          </div>
        )
      }
    }
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {hasOppFields && data.opportunityName
            ? `Saves directly to this Funnel and ${data.opportunityName}.`
            : "Saves directly to this Funnel."}
        </span>
        <span className="tabular-nums font-medium text-foreground">
          {filledCount} / {keys.length} ready
        </span>
      </div>

      <div className="grid gap-3">
        {keys.map((key) => renderField(key))}
      </div>

      {error ? <StatusCallout tone="danger">{error}</StatusCallout> : null}

      {footer ? (
        footer({ saving, canSubmit, submit: () => void submit() })
      ) : (
        <div className="flex justify-end">
          <Button type="submit" disabled={!canSubmit}>
            {saving ? "Saving…" : submitLabel}
          </Button>
        </div>
      )}
    </form>
  )
}
