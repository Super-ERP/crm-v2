"use client"

import * as React from "react"
import { Check } from "lucide-react"

import { ChoiceChip } from "@/components/ui/choice-chip"
import { cn } from "@/lib/utils"
import {
  accountKindParts,
  toggleAccountKind,
  type AccountKind,
  type AccountKindRole,
} from "@/lib/account-kind"

/**
 * Interactive 2-facet Account Type selector:
 * - Client / Prospect (mutually exclusive) + Reseller (independent toggle).
 * - Clicking Client + Reseller or Prospect + Reseller lights both buttons up together.
 */
export function AccountKindToggle({
  value,
  onChange,
  disabled = false,
  className,
  id,
  title,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: {
  value: AccountKind
  onChange: (next: AccountKind) => void
  disabled?: boolean
  className?: string
  id?: string
  title?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean | "true" | "false"
}) {
  const parts = accountKindParts(value)

  function handleClick(role: AccountKindRole) {
    const next = toggleAccountKind(value, role)
    if (next !== value) onChange(next)
  }

  return (
    <div
      id={id}
      title={title}
      role="group"
      aria-label="Account type"
      aria-describedby={ariaDescribedBy}
      data-invalid={ariaInvalid ? "" : undefined}
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      <ChoiceChip
        selected={parts.client}
        disabled={disabled}
        onClick={() => handleClick("client")}
      >
        {parts.client ? <Check className="mr-1 size-3 shrink-0" /> : null}
        Client
      </ChoiceChip>
      <ChoiceChip
        selected={parts.prospect}
        disabled={disabled}
        onClick={() => handleClick("prospect")}
      >
        {parts.prospect ? <Check className="mr-1 size-3 shrink-0" /> : null}
        Prospect
      </ChoiceChip>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      <ChoiceChip
        selected={parts.reseller}
        disabled={disabled}
        onClick={() => handleClick("reseller")}
      >
        {parts.reseller ? <Check className="mr-1 size-3 shrink-0" /> : null}
        Reseller
      </ChoiceChip>
    </div>
  )
}
