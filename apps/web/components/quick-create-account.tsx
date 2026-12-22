"use client"

import * as React from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"

import { usePermissions } from "@/components/command-palette"
import { PERMISSIONS } from "@/lib/permissions"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { showActionError } from "@/lib/show-action-error"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { createAccount } from "@/app/(app)/accounts/actions"

const schema = z.object({
  name: z.string().min(1, "Name is required"),
  code: z.string().regex(/^[A-Za-z0-9]{2,6}$/, "Account code must be 2–6 letters/digits"),
})

type FormValues = z.infer<typeof schema>

/**
 * Minimal "add on the fly" dialog for an Account, opened from an entity picker's
 * inline "+ Create" row. Captures only the required Name (account type defaults
 * to "client" in createAccount); the user fills the rest later on the account
 * page. On success it hands the new {id,name} back so the caller can select it
 * and append it to the picker's options.
 */
export function AccountQuickCreate({
  open,
  onOpenChange,
  defaultName,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultName?: string
  onCreated: (rec: { id: string; name: string; ownerMemberId: string | null }) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const canManageCode = usePermissions().has(PERMISSIONS.ACCOUNT_CODE_MANAGE)

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>New account</DialogTitle>
          <DialogDescription>
            {canManageCode ? "Create an account with a manually assigned unique code." : "Ask Sales Admin to create the account, or submit a Lead conversion for review."}
          </DialogDescription>
        </DialogHeader>

        {canManageCode && open ? (
          <AccountQuickCreateForm
            key={defaultName ?? ""}
            defaultName={defaultName}
            onBusyChange={setBusy}
            onCancel={() => onOpenChange(false)}
            onCreated={(rec) => {
              onCreated(rec)
              onOpenChange(false)
            }}
          />
        ) : (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AccountQuickCreateForm({
  defaultName,
  onBusyChange,
  onCancel,
  onCreated,
}: {
  defaultName?: string
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onCreated: (rec: { id: string; name: string; ownerMemberId: string | null }) => void
}) {
  const formId = React.useId()
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: defaultName ?? "", code: "" },
  })

  async function onSubmit(values: FormValues) {
    onBusyChange(true)
    try {
      const res = await createAccount({ name: values.name, currency: "", code: values.code })
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success("Account created")
      onCreated({ id: res.data.id, name: res.data.name, ownerMemberId: res.data.ownerMemberId })
    } finally {
      onBusyChange(false)
    }
  }

  const busy = form.formState.isSubmitting

  return (
    <>
      <Form {...form}>
        <form id={formId} onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Name</FormLabel>
                <FormControl>
                  <Input placeholder="Acme Corp" autoFocus {...field} disabled={busy} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="code"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Account code</FormLabel>
                <FormControl>
                  <Input {...field} maxLength={6} className="uppercase" disabled={busy} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" form={formId} disabled={busy}>
          {busy ? "Creating…" : "Create account"}
        </Button>
      </DialogFooter>
    </>
  )
}
