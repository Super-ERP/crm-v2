"use client"

import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import { RecordReference } from "@/components/record-reference"
import { FieldRow } from "@/components/detail-page"
import { InlineComboboxField, InlineTextField } from "@/components/inline-field"
import { formatDate, formatMoney } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { OpportunityContainerDetail, OpportunityContainerUpdateInput } from "@/app/(app)/opportunities/actions"

type Opportunity = OpportunityContainerDetail["opportunity"]

function AnalysisSection({
  title,
  children,
  defaultOpen = true,
}: {
  title: string
  children: React.ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = React.useState(defaultOpen)

  return (
    <section className="grid gap-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex items-center gap-2 text-left text-sm font-semibold"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground transition-transform",
            !open && "-rotate-90"
          )}
        />
        {title}
      </button>
      {open ? (
        <div className="grid gap-3">{children}</div>
      ) : null}
    </section>
  )
}

function AnalysisRow({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <FieldRow inline label={label}>
      {children}
    </FieldRow>
  )
}

export function OpportunityAnalysis({
  opportunity,
  contact,
  contactCanView = false,
  ownerContact,
  ownerContactCanView = false,
  showOpportunityOwner = false,
  headerNotice,
  headerActions,
  contactOptions,
  canEdit,
  onSave,
}: {
  opportunity: Opportunity
  contact?: OpportunityContainerDetail["powerSponsorContact"]
  contactCanView?: boolean
  ownerContact?: OpportunityContainerDetail["ownerContact"]
  ownerContactCanView?: boolean
  showOpportunityOwner?: boolean
  headerNotice?: React.ReactNode
  headerActions?: React.ReactNode
  contactOptions: { value: string; label: string }[]
  canEdit: boolean
  onSave: (patch: OpportunityContainerUpdateInput) => Promise<unknown> | void
}) {
  const o = opportunity
  const contactDisplay = contact ? (
    <RecordReference href={`/persons/${contact.id}`} label={contact.name} available={contactCanView} />
  ) : (
    "—"
  )
  const ownerContactDisplay = ownerContact ? (
    <>
      <RecordReference href={`/persons/${ownerContact.id}`} label={ownerContact.name} available={ownerContactCanView} />
      {ownerContact.designation ? (
        <span className="text-muted-foreground"> · {ownerContact.designation}</span>
      ) : null}
    </>
  ) : (
    "—"
  )

  return (
    <div className="grid gap-5">
      {headerNotice || headerActions ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          {headerNotice ? (
            <div className="text-xs text-muted-foreground">{headerNotice}</div>
          ) : (
            <div />
          )}
          {headerActions ? (
            <div className="flex flex-wrap items-center gap-2">{headerActions}</div>
          ) : null}
        </div>
      ) : null}

      {showOpportunityOwner ? (
        <AnalysisSection title="Opportunity Owner">
          <AnalysisRow label="Opportunity Owner Contact">
            <InlineComboboxField
              value={o.ownerContactId ?? ""}
              display={ownerContactDisplay}
              hasLink={Boolean(ownerContact)}
              editable={canEdit}
              options={[{ value: "", label: "None" }, ...contactOptions]}
              onSave={(next) => onSave({ ownerContactId: next || null })}
              placeholder="—"
              searchPlaceholder="Search contacts…"
              emptyMessage="No contacts for this account."
              label="Opportunity owner contact"
            />
          </AnalysisRow>
          <AnalysisRow label="Opportunity Owner Budget Limit">
            <InlineTextField
              value={o.ownerBudgetLimit ?? ""}
              display={o.ownerBudgetLimit === null ? "Not set" : formatMoney(o.ownerBudgetLimit, o.currency)}
              editable={canEdit}
              label="opportunity owner budget limit"
              type="number"
              emptyText="Not set"
              onSave={(next) => onSave({ ownerBudgetLimit: next || null })}
            />
          </AnalysisRow>
        </AnalysisSection>
      ) : null}

      <AnalysisSection title="1-P: Power Sponsor (PS)">
        <AnalysisRow label="Power Sponsor Contact">
          <InlineComboboxField
            value={o.powerSponsorContactId ?? ""}
            display={contactDisplay}
            hasLink={Boolean(contact)}
            editable={canEdit}
            options={[{ value: "", label: "None" }, ...contactOptions]}
            onSave={(next) => onSave({ powerSponsorContactId: next || null })}
            placeholder="—"
            searchPlaceholder="Search contacts…"
            emptyMessage="No contacts for this account."
            label="Power sponsor contact"
          />
        </AnalysisRow>
        <AnalysisRow label="Power Sponsor Designation">
          {contact?.designation || "—"}
        </AnalysisRow>
        <AnalysisRow label="Power Sponsor Budget Limit">
          <InlineTextField
            value={o.powerSponsorBudgetLimit ?? ""}
            display={o.powerSponsorBudgetLimit === null ? "Not set" : formatMoney(o.powerSponsorBudgetLimit, o.currency)}
            editable={canEdit}
            label="power sponsor budget limit"
            type="number"
            emptyText="Not set"
            onSave={(next) => onSave({ powerSponsorBudgetLimit: next || null })}
          />
        </AnalysisRow>
      </AnalysisSection>

      <AnalysisSection title="2-P: Pain (Objective)">
        <AnalysisRow label="Objective">
          <InlineTextField
            value={o.pain ?? ""}
            editable={canEdit}
            label="objective"
            type="text"
            onSave={(next) => onSave({ pain: next || null })}
          />
        </AnalysisRow>
      </AnalysisSection>

      <AnalysisSection title="3-V: Vision">
        <AnalysisRow label="Vision">
          <InlineTextField
            value={o.vision ?? ""}
            editable={canEdit}
            label="vision"
            type="text"
            onSave={(next) => onSave({ vision: next || null })}
          />
        </AnalysisRow>
      </AnalysisSection>

      <AnalysisSection title="4-V: Value">
        <AnalysisRow label="Value">
          <InlineTextField
            value={o.value ?? ""}
            editable={canEdit}
            label="value"
            type="text"
            onSave={(next) => onSave({ value: next || null })}
          />
        </AnalysisRow>
      </AnalysisSection>

      <AnalysisSection title="5-C: Control">
        <AnalysisRow label="Control">
          <InlineTextField
            value={o.control ?? ""}
            editable={canEdit}
            label="control"
            type="text"
            onSave={(next) => onSave({ control: next || null })}
          />
        </AnalysisRow>
        <AnalysisRow label="Estimated Budget">
          <InlineTextField
            value={o.estimatedBudget ?? ""}
            display={o.estimatedBudget === null ? "Not set" : formatMoney(o.estimatedBudget, o.currency)}
            editable={canEdit}
            label="estimated budget"
            type="number"
            emptyText="Not set"
            onSave={(next) => onSave({ estimatedBudget: next || null })}
          />
        </AnalysisRow>
        <AnalysisRow label="Estimated Close Date">
          <InlineTextField
            value={o.estimatedCloseDate ?? ""}
            display={formatDate(o.estimatedCloseDate)}
            editable={canEdit}
            label="estimated close date"
            type="date"
            onSave={(next) => onSave({ estimatedCloseDate: next || null })}
          />
        </AnalysisRow>
      </AnalysisSection>
    </div>
  )
}
