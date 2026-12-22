"use client"

import { AttachmentUpload } from "@/components/attachments/attachment-upload"


import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { useAppQuery } from "@/hooks/use-app-query"
import { LeadConversionSection } from "@/components/lead-conversion-section"
import { ApprovalProgress } from "@/app/(app)/approvals/approval-review-parts"
import { showActionError } from "@/lib/show-action-error"


import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import { Combobox } from "@/components/ui/combobox"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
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

import type { Option, CountryOption } from "@/lib/lookups"
import { isPureResellerAccount } from "@/lib/account-kind"
import { Checkbox } from "@/components/ui/checkbox"
import { convertLeadAction, listOpportunitiesForAccount, updateLead, type Lead, type LeadInput } from "../../actions"

function matchingAccountId(companyName: string | null, accounts: Option[]): string | null {
  const normalizedCompany = companyName?.trim().toLocaleLowerCase()
  if (!normalizedCompany) return null

  return (
    accounts.find(
      (account) => account.name.trim().toLocaleLowerCase() === normalizedCompany
    )?.id ?? null
  )
}

/**
 * Full-page lead conversion (replaces the old cramped dialog). Supports 3
 * account modes: New individual account, New subaccount under an existing
 * parent, or Existing account — plus creating a new Opportunity on the Parent
 * Account or attaching the Funnel to an existing Parent Opportunity.
 */
export function ConvertForm({
  lead,
  accountOptions,
  countries: _countries = [],
  projectNatures,
}: {
  lead: Lead
  accountOptions: Option[]
  countries?: CountryOption[]
  projectNatures: { code: string; name: string }[]
}) {
  const router = useRouter()
  const matchedExisting = React.useMemo(
    () => matchingAccountId(lead.companyName, accountOptions),
    [lead.companyName, accountOptions]
  )
  const defaultDealName = `${lead.companyName || lead.name} opportunity`
  const [accountMode, setAccountMode] = React.useState<"individual" | "subaccount" | "existing">(
    () => (matchedExisting ? "existing" : "individual")
  )
  const [existingAccountId, setExistingAccountId] = React.useState<string>(() => matchedExisting ?? "")
  const [parentAccountId, setParentAccountId] = React.useState<string>("")
  const [opportunityMode, setOpportunityMode] = React.useState<"new" | "existing">("new")
  const [existingOpportunityId, setExistingOpportunityId] = React.useState<string>("")
  const [opportunityName, setOpportunityName] = React.useState(defaultDealName)
  // Mirrors the Opportunity name until the user deliberately diverges it.
  const [funnelName, setFunnelName] = React.useState(defaultDealName)
  const [funnelNameTouched, setFunnelNameTouched] = React.useState(false)
  const [expectedCloseDate, setExpectedCloseDate] = React.useState("")
  const [projectNatureCode, setProjectNatureCode] = React.useState("")
  const [createOpportunityChoice, setCreateOpportunityChoice] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [emailValue, setEmailValue] = React.useState(lead.email ?? "")
  const [emailSaving, setEmailSaving] = React.useState(false)
  const [emailError, setEmailError] = React.useState("")
  const [confirmOpen, setConfirmOpen] = React.useState(false)

  const targetFamilyAccountId =
    accountMode === "subaccount"
      ? parentAccountId
      : accountMode === "existing"
        ? existingAccountId
        : ""

  const oppsQuery = useAppQuery({
    queryKey: ["opportunities-for-account", targetFamilyAccountId],
    queryFn: () => listOpportunitiesForAccount(targetFamilyAccountId),
    enabled:
      Boolean(targetFamilyAccountId) &&
      typeof listOpportunitiesForAccount === "function",
    staleTime: 15_000,
    retry: false,
  })
  const parentOpportunities = React.useMemo(
    () => (targetFamilyAccountId ? (oppsQuery.data ?? []) : []),
    [targetFamilyAccountId, oppsQuery.data]
  )

  const creatingNew = accountMode === "individual" || accountMode === "subaccount"
  const creatingSubaccount = accountMode === "subaccount"
  const selectedExistingAccount =
    accountMode === "existing"
      ? accountOptions.find((account) => account.id === existingAccountId) ?? null
      : null
  const selectedParentAccount =
    accountMode === "subaccount"
      ? accountOptions.find((account) => account.id === parentAccountId) ?? null
      : null
  const isPureResellerTarget = Boolean(
    (selectedExistingAccount && isPureResellerAccount(selectedExistingAccount)) ||
      (selectedParentAccount && isPureResellerAccount(selectedParentAccount))
  )
  const effectiveCreateOpportunity = !isPureResellerTarget && createOpportunityChoice
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue.trim())
  const missingEmail = !validEmail
  const parentAccountName =
    selectedParentAccount?.name ?? ""
  const existingOpportunity =
    parentOpportunities.find((opp) => opp.id === existingOpportunityId) ?? null
  const selectedAccountName =
    accountMode === "individual"
      ? lead.companyName || lead.name
      : accountMode === "subaccount"
        ? `${lead.companyName || lead.name} (subaccount under ${parentAccountName || "select parent"})`
        : selectedExistingAccount?.name ?? "Selected account"

  function onOpportunityNameChange(next: string) {
    setOpportunityName(next)
    if (!funnelNameTouched) setFunnelName(next)
  }

  // Names every unmet requirement so the disabled Convert button is never a
  // silent dead end — the list renders next to it.
  const usingExistingOpportunity =
    effectiveCreateOpportunity && (!creatingNew || creatingSubaccount)
      ? opportunityMode === "existing"
      : false
  const missing = [
    missingEmail ? "a lead email" : null,
    accountMode === "subaccount" && !parentAccountId ? "Parent Account" : null,
    accountMode === "existing" && !existingAccountId ? "Existing Account" : null,
    effectiveCreateOpportunity && !projectNatureCode ? "Project Nature" : null,
    effectiveCreateOpportunity && usingExistingOpportunity && !existingOpportunityId
      ? "Existing Opportunity"
      : effectiveCreateOpportunity && !usingExistingOpportunity && !opportunityName.trim()
        ? "Opportunity name"
        : null,
    effectiveCreateOpportunity && !funnelName.trim() ? "Funnel name" : null,
  ].filter((m): m is string => m !== null)

  const blocked = submitting || missing.length > 0

  async function saveLeadEmail() {
    const email = emailValue.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError("Enter a valid email address.")
      return
    }

    setEmailSaving(true)
    setEmailError("")
    try {
      const input: LeadInput = {
        name: lead.name,
        companyName: lead.companyName,
        email,
        phone: lead.phone,
        source: lead.source,
        status: lead.status,
      }
      const result = await updateLead(lead.id, input)
      if (!result.ok) {
        showActionError(result)
        return
      }
      setEmailValue(email)
      toast.success("Lead email updated")
    } finally {
      setEmailSaving(false)
    }
  }

  async function handleConvert() {
    setSubmitting(true)
    try {
      const res = await convertLeadAction({
        leadId: lead.id,
        createOpportunity: effectiveCreateOpportunity,
        opportunityName: effectiveCreateOpportunity
          ? (usingExistingOpportunity
              ? existingOpportunity?.name ?? opportunityName
              : opportunityName)
          : null,
        funnelName: effectiveCreateOpportunity ? funnelName : null,
        expectedCloseDate: effectiveCreateOpportunity ? (expectedCloseDate || null) : null,
        projectNatureCode: effectiveCreateOpportunity ? projectNatureCode : null,
        accountMode,
        existingAccountId: accountMode === "existing" ? existingAccountId : null,
        parentAccountId: accountMode === "subaccount" ? parentAccountId : null,
        existingOpportunityId:
          effectiveCreateOpportunity && usingExistingOpportunity && existingOpportunityId
            ? existingOpportunityId
            : null,
        newAccount: null,
      })
      if (!res.ok) {
        showActionError(res)
        return
      }
      if (res.data.pending) {
        toast.success("Conversion submitted for Sales Admin review")
        router.push(`/leads/${lead.id}`)
        router.refresh()
        return
      }
      toast.success("Lead converted", {
        description: !effectiveCreateOpportunity
          ? "Contact added to the account."
          : creatingNew
            ? "Company account, contact, opportunity and funnel created."
            : "Contact, opportunity and funnel added to the existing account.",
      })
      if (res.data.opportunityId) {
        router.push(`/opportunities/${res.data.opportunityId}`)
      } else {
        router.push(`/leads/${lead.id}`)
      }
      router.refresh()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4">
      {missingEmail ? (
        <div className="grid gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm">
          <div className="grid gap-1">
            <p className="font-medium text-destructive">Add a contact email to continue</p>
            <p className="text-muted-foreground">
              The converted contact uses this email. Save it here and continue without leaving conversion.
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-2">
              <Label required htmlFor="convert-lead-email">Lead email</Label>
              <Input
                required id="convert-lead-email"
                type="email"
                autoComplete="email"
                value={emailValue}
                onChange={(event) => {
                  setEmailValue(event.target.value)
                  setEmailError("")
                }}
                aria-invalid={!!emailError}
                aria-describedby={emailError ? "convert-lead-email-error" : undefined}
              />
              {emailError ? (
                <p id="convert-lead-email-error" className="text-xs text-destructive" role="alert">
                  {emailError}
                </p>
              ) : null}
            </div>
            <Button type="button" variant="outline" onClick={saveLeadEmail} disabled={emailSaving}>
              {emailSaving ? "Saving…" : "Save email"}
            </Button>
          </div>
        </div>
      ) : null}

      <LeadConversionSection kind="account" description={`Contact: ${lead.name}`}>
          <div className="grid gap-3">
            <Label required>Account creation mode</Label>
            <div className="grid gap-2 sm:grid-cols-3">
              {[
                {
                  value: "individual" as const,
                  title: `New account — ${lead.companyName || lead.name}`,
                  detail: "Standalone company record",
                },
                {
                  value: "subaccount" as const,
                  title: "New subaccount",
                  detail: "Branch/subsidiary under parent",
                },
                {
                  value: "existing" as const,
                  title: "Existing account",
                  detail: "Add contact to an account",
                },
              ].map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setAccountMode(opt.value)
                    if (opt.value === "individual") {
                      setOpportunityMode("new")
                      setExistingOpportunityId("")
                    }
                  }}
                  aria-pressed={accountMode === opt.value}
                  className={`rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                    accountMode === opt.value
                      ? "border-primary bg-primary/5 font-medium"
                      : "hover:bg-muted/50"
                  }`}
                >
                  <div className="truncate">{opt.title}</div>
                  <div className="text-xs font-normal text-muted-foreground">{opt.detail}</div>
                </button>
              ))}
            </div>

            {accountMode === "subaccount" ? (
              <div className="grid gap-2">
                <Label required htmlFor="convert-parent-account">Parent account</Label>
                <Combobox
                  aria-required="true"
                  id="convert-parent-account"
                  value={parentAccountId}
                  onChange={(v) => {
                    setParentAccountId(v || "")
                    setExistingOpportunityId("")
                    setOpportunityMode("new")
                  }}
                  options={accountOptions.map((a) => ({ value: a.id, label: a.name }))}
                  placeholder="Choose parent company"
                  searchPlaceholder="Search accounts…"
                  emptyMessage="No accounts found."
                />
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>Links under parent account</span>
                  <Popover>
                    <PopoverTrigger
                      render={
                        <button
                          type="button"
                          className="underline underline-offset-2 transition-colors hover:text-foreground"
                        >
                          How subaccount links work
                        </button>
                      }
                    />
                    <PopoverContent align="start" className="w-72 p-3 text-xs text-muted-foreground">
                      Contact lives on this new subaccount; Opportunity &amp; Funnel anchor on the Parent Account. Sales Admin assigns the unique subaccount code and SSM (optional — inherits from parent if left blank).
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
            ) : null}

            {accountMode === "existing" ? (
              <div className="grid gap-2">
                <Label required htmlFor="convert-account">Existing account</Label>
                <Combobox
                  aria-required="true"
                  id="convert-account"
                  value={existingAccountId}
                  onChange={(v) => {
                    setExistingAccountId(v || "")
                    setExistingOpportunityId("")
                    setOpportunityMode("new")
                  }}
                  options={accountOptions.map((a) => ({ value: a.id, label: a.name }))}
                  placeholder="Choose an account"
                  searchPlaceholder="Search accounts…"
                  emptyMessage="No accounts found."
                />
              </div>
            ) : null}

            {accountMode === "individual" ? (
              <p className="text-xs text-muted-foreground">Sales Admin enters the SSM number, Account Code and billing address during account review.</p>
            ) : null}
          </div>

          <div className="grid gap-2 border-t pt-4">
            <div className="grid gap-0.5">
              <h3 className="text-sm font-medium">Supporting documents</h3>
              <p className="text-xs text-muted-foreground">Attach the SSM certificate, PO or a photo. Reviewers can open these files.</p>
            </div>
            <AttachmentUpload attachableType="lead" attachableId={lead.id} allowCamera />
          </div>

      </LeadConversionSection>

      <LeadConversionSection kind="opportunity" description="Created together in the Sales Funnel at its first stage.">
          {isPureResellerTarget ? (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              Pure Reseller accounts hold contacts only — an Opportunity and Funnel will not be created for this conversion.
            </p>
          ) : (
            <label className="flex items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={createOpportunityChoice}
                onCheckedChange={(checked) => setCreateOpportunityChoice(Boolean(checked))}
              />
              Create Opportunity &amp; first Funnel
            </label>
          )}
          {effectiveCreateOpportunity ? (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2"><Label required htmlFor="conversion-nature">Project Nature</Label><Combobox aria-required="true" id="conversion-nature" value={projectNatureCode} onChange={setProjectNatureCode} options={projectNatures.map(n => ({ value: n.code, label: n.name }))} placeholder="Select Project Nature" /></div>
            <div className="grid gap-2">
              <Label htmlFor="opp-close">Expected close date</Label>
              <Input
                id="opp-close"
                type="date"
                value={expectedCloseDate}
                onChange={(e) => setExpectedCloseDate(e.target.value)}
              />
            </div>
            {(accountMode === "subaccount" || accountMode === "existing") && parentOpportunities.length > 0 ? (
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor="convert-existing-opp">Parent Opportunity</Label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={opportunityMode === "new" ? "default" : "outline"}
                    onClick={() => {
                      setOpportunityMode("new")
                      setExistingOpportunityId("")
                    }}
                  >
                    Create new Opportunity
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={opportunityMode === "existing" ? "default" : "outline"}
                    onClick={() => setOpportunityMode("existing")}
                  >
                    Attach to existing Opportunity ({parentOpportunities.length})
                  </Button>
                </div>
                {opportunityMode === "existing" ? (
                  <Combobox
                    id="convert-existing-opp"
                    value={existingOpportunityId}
                    onChange={(v) => setExistingOpportunityId(v || "")}
                    options={parentOpportunities.map((o) => ({
                      value: o.id,
                      label: o.code ? `${o.code} — ${o.name}` : o.name,
                    }))}
                    placeholder="Choose existing parent Opportunity"
                    searchPlaceholder="Search opportunities…"
                  />
                ) : null}
              </div>
            ) : null}
            {!usingExistingOpportunity ? (
              <div className="grid gap-2 sm:col-span-2">
                <Label required htmlFor="opp-name">Opportunity name</Label>
                <Input
                  required id="opp-name"
                  value={opportunityName}
                  onChange={(e) => onOpportunityNameChange(e.target.value)}
                  placeholder={defaultDealName}
                />
              </div>
            ) : null}
            <div className="grid gap-2 sm:col-span-2">
              <Label required htmlFor="funnel-name">Funnel name</Label>
              <Input
                required id="funnel-name"
                value={funnelName}
                onChange={(e) => {
                  setFunnelNameTouched(true)
                  setFunnelName(e.target.value)
                }}
                placeholder={opportunityName || defaultDealName}
              />

            </div>

          </div>
          ) : null}
      </LeadConversionSection>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {missing.length > 0 && !submitting ? (
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  role="status"
                  data-convert-readiness-hint
                  className="mr-auto inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                  {missing.length} required
                </button>
              }
            />
            <PopoverContent align="start" className="grid w-64 gap-1.5 p-3 text-xs">
              <p className="font-medium text-foreground">Missing to continue</p>
              <ul className="grid gap-1 text-muted-foreground">
                {missing.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : null}
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={`/leads/${lead.id}`} />}
        >
          Cancel
        </Button>
        <Button type="button" onClick={() => setConfirmOpen(true)} disabled={blocked}>
          Review conversion
        </Button>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Submit this conversion?</AlertDialogTitle>
            <AlertDialogDescription>
              Nothing is created until your Sales Manager approves. You can cancel the request while it is in review.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="grid gap-3 rounded-md border p-3 text-sm">
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">Account</dt>
              <dd className="font-medium break-words">{selectedAccountName}</dd>
              <dd className="text-xs text-muted-foreground">
                {creatingNew ? "Sales Admin completes the new account during review." : "The contact will be added to this account."}
              </dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">Contact</dt>
              <dd className="font-medium break-words">{lead.name}</dd>
              <dd className="break-all text-xs text-muted-foreground">{emailValue.trim()}</dd>
            </div>
            {effectiveCreateOpportunity ? (
              <>
                <div className="grid gap-0.5"><dt className="text-muted-foreground">Project Nature</dt><dd className="font-medium">{projectNatures.find(nature=>nature.code===projectNatureCode)?.name}</dd></div>
                <div className="grid gap-0.5">
                  <dt className="text-muted-foreground">Opportunity</dt>
                  <dd className="font-medium break-words">
                    {usingExistingOpportunity
                      ? `${existingOpportunity?.name ?? "Existing Opportunity"} (existing on parent)`
                      : opportunityName}
                  </dd>
                </div>
                <div className="grid gap-0.5">
                  <dt className="text-muted-foreground">First funnel</dt>
                  <dd className="font-medium break-words">{funnelName}</dd>
                </div>
              </>
            ) : (
              <div className="grid gap-0.5">
                <dt className="text-muted-foreground">Opportunity &amp; Funnel</dt>
                <dd className="text-xs text-muted-foreground">None — contact only.</dd>
              </div>
            )}
          </dl>
          <ApprovalProgress label="What happens next" steps={[
            { label: "You submit", state: "current" },
            { label: "Sales Admin confirms account", state: "upcoming" },
            { label: "Sales Manager approves", state: "upcoming" },
          ]} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Back to edit</AlertDialogCancel>
            <AlertDialogAction onClick={handleConvert} disabled={blocked}>
              {submitting ? "Submitting…" : "Submit conversion"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
