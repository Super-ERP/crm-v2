"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ChevronDownIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { AccountKindToggle } from "@/components/account-kind-toggle"
import { accountKindFields, accountKindLabel, accountKindOf } from "@/lib/account-kind"
import { showActionError } from "@/lib/show-action-error"
import { updateAccount, type AccountInput } from "../actions"

/** Header Account Type badge. Read-only when !editable; 1-click popover toggle when editable. */
export function AccountTypeBadge({
  accountId,
  record,
  editable,
}: {
  accountId: string
  record: AccountInput
  editable: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [optimisticKind, setOptimisticKind] = React.useState<{
    accountType: string | null | undefined
    isCustomer: boolean | null | undefined
    baseType: string | null | undefined
    baseCustomer: boolean | null | undefined
  } | null>(null)

  const currentType =
    optimisticKind &&
    optimisticKind.baseType === record.accountType &&
    optimisticKind.baseCustomer === record.isCustomer
      ? optimisticKind.accountType
      : record.accountType
  const currentIsCustomer =
    optimisticKind &&
    optimisticKind.baseType === record.accountType &&
    optimisticKind.baseCustomer === record.isCustomer
      ? optimisticKind.isCustomer
      : record.isCustomer

  const currentRecord = {
    accountType: currentType ?? "client",
    isCustomer: currentIsCustomer ?? null,
  }
  const label = accountKindLabel(currentRecord)

  if (!editable) {
    return <Badge variant="outline">{label}</Badge>
  }

  async function handleChange(nextKind: ReturnType<typeof accountKindOf>) {
    const fields = accountKindFields(nextKind)
    setOptimisticKind({
      accountType: fields.accountType,
      isCustomer: fields.isCustomer,
      baseType: record.accountType,
      baseCustomer: record.isCustomer,
    })
    setSaving(true)
    try {
      const res = await updateAccount(accountId, {
        ...record,
        ...fields,
        ...(fields.accountType === "client" ? { endUserAccountId: null } : {}),
      })
      if (!res.ok) {
        setOptimisticKind(null)
        showActionError(res)
        return
      }
      router.refresh()
    } catch (cause) {
      setOptimisticKind(null)
      showActionError({
        ok: false,
        error: cause instanceof Error ? cause.message : "Could not update account type.",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            disabled={saving}
            aria-label={`Change account type (${label})`}
            className="group inline-flex items-center gap-1 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Badge
              variant="outline"
              className="cursor-pointer gap-1 transition-colors group-hover:bg-muted/70"
            >
              {label}
              <ChevronDownIcon className="size-3 text-muted-foreground" aria-hidden />
            </Badge>
          </button>
        }
      />
      <PopoverContent align="start" className="w-auto p-3">
        <div className="grid gap-2">
          <p className="text-xs font-medium text-muted-foreground">Account type</p>
          <AccountKindToggle
            value={accountKindOf(currentRecord)}
            disabled={saving}
            onChange={(next) => { void handleChange(next) }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
