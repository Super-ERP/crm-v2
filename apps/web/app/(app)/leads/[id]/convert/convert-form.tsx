"use client"

import { AttachmentUpload } from "@/components/attachments/attachment-upload"


import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { LeadConversionSection } from "@/components/lead-conversion-section"
import { ApprovalProgress } from "@/app/(app)/approvals/approval-review-parts"
import { showActionError } from "@/lib/show-action-error"


import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import { Combobox } from "@/components/ui/combobox"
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
import { convertLeadAction, updateLead, type Lead, type LeadInput } from "../../actions"

const NEW_ACCOUNT = "__new__"

function matchingAccountId(companyName: string | null, accounts: Option[]): string {
  const normalizedCompany = companyName?.trim().toLocaleLowerCase()
  if (!normalizedCompany) return NEW_ACCOUNT

  return (
    accounts.find(
      (account) => account.name.trim().toLocaleLowerCase() === normalizedCompany
    )?.id ?? NEW_ACCOUNT
  )
}

/**
 * Full-page lead conversion (replaces the old cramped dialog). Converting is
 * always the full cascade — Account + Contact + Opportunity + Funnel — seeded
 * into the (only) sales pipeline at its first stage, so there is nothing to
 * pick about pipelines here.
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
  const defaultDealName = `${lead.companyName || lead.name} opportunity`
  const [opportunityName, setOpportunityName] = React.useState(defaultDealName)
  // Mirrors the Opportunity name until the user deliberately diverges it.
  const [funnelName, setFunnelName] = React.useState(defaultDealName)
  const [funnelNameTouched, setFunnelNameTouched] = React.useState(false)
  const [expectedCloseDate, setExpectedCloseDate] = React.useState("")
  const [accountId, setAccountId] = React.useState<string>(() =>
    matchingAccountId(lead.companyName, accountOptions)
  )
  const [projectNatureCode, setProjectNatureCode] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [emailValue, setEmailValue] = React.useState(lead.email ?? "")
  const [emailSaving, setEmailSaving] = React.useState(false)
  const [emailError, setEmailError] = React.useState("")
  const [confirmOpen, setConfirmOpen] = React.useState(false)

  const creatingNew = accountId === NEW_ACCOUNT
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue.trim())
  const missingEmail = !validEmail
  const selectedAccountName = creatingNew
    ? lead.companyName || lead.name
    : accountOptions.find((account) => account.id === accountId)?.name ?? "Selected account"

  function onOpportunityNameChange(next: string) {
    setOpportunityName(next)
    if (!funnelNameTouched) setFunnelName(next)
  }

  // Names every unmet requirement so the disabled Convert button is never a
  // silent dead end — the list renders next to it.
  const missing = [
    missingEmail ? "a lead email" : null,
    !accountId ? "Account" : null,
    !projectNatureCode ? "Project Nature" : null,
    !opportunityName.trim() ? "Opportunity name" : null,
    !funnelName.trim() ? "Funnel name" : null,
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
        createOpportunity: true,
        opportunityName,
        funnelName,
        expectedCloseDate: expectedCloseDate || null,
        projectNatureCode,
        existingAccountId: creatingNew ? null : accountId,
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
        description: creatingNew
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
          <div className="grid gap-2">
            <Label required htmlFor="convert-account">Account</Label>
            <Combobox
              aria-required="true" id="convert-account"
              value={accountId}
              onChange={(v) => setAccountId(v || "")}
              options={[
                { value: NEW_ACCOUNT, label: `New account — ${lead.companyName || lead.name}` },
                ...accountOptions.map((a) => ({ value: a.id, label: a.name })),
              ]}
              placeholder="Choose an account"
              searchPlaceholder="Search accounts…"
              emptyMessage="No accounts found."
            />
            {creatingNew ? <p className="text-xs text-muted-foreground">Sales Admin enters the SSM number, Account Code and billing address during account review.</p> : null}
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
          <div className="grid gap-4 sm:grid-cols-2">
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
            <div className="grid gap-2 sm:col-span-2">
              <Label required htmlFor="opp-name">Opportunity name</Label>
              <Input
                required id="opp-name"
                value={opportunityName}
                onChange={(e) => onOpportunityNameChange(e.target.value)}
                placeholder={defaultDealName}
              />
            </div>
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
      </LeadConversionSection>

      <div className="flex items-center justify-end gap-2">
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
      {missing.length > 0 && !submitting ? (
        <p className="text-right text-xs text-muted-foreground" role="status">
          Required fields: {missing.join(" · ")}
        </p>
      ) : null}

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
            <div className="grid gap-0.5"><dt className="text-muted-foreground">Project Nature</dt><dd className="font-medium">{projectNatures.find(nature=>nature.code===projectNatureCode)?.name}</dd></div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">Opportunity</dt>
              <dd className="font-medium break-words">{opportunityName}</dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-muted-foreground">First funnel</dt>
              <dd className="font-medium break-words">{funnelName}</dd>
            </div>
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
