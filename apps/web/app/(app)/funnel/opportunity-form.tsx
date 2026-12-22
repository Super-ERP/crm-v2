"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { showActionError } from "@/lib/show-action-error"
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
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Combobox } from "@/components/ui/combobox"
import { AccountQuickCreate } from "@/components/quick-create-account"
import { ContactQuickCreate } from "@/components/quick-create-contact"
import { useOpenOnNewParam } from "@/hooks/use-open-on-new-param"
import { useAppQuery } from "@/hooks/use-app-query"
import { getProjectNatureOptions } from "./commit-setup-actions"
import { accountKindLabel, isPureResellerAccount } from "@/lib/account-kind"
import type { Option, MemberOption, FunnelWithStages } from "@/lib/lookups"
import { createOpportunity } from "./actions"

import { DEFAULT_CURRENCIES } from "@/lib/tenant-defaults"

const schema = z.object({
  name: z.string().min(1, "Name is required"),
  projectNatureCode: z.string().optional(),
  accountId: z.string().min(1, "End User Account is required"),
  primaryPersonId: z.string().optional(),
  pipelineId: z.string().min(1, "Funnel is required"),
  currentStageId: z.string().min(1, "Stage is required"),
  currency: z.string().min(1, "Currency is required"),
  expectedCloseDate: z.string().optional(),
  estimatedAmount: z.string().optional(),
  projectYear: z.string().optional(),
  description: z.string().optional(),
})

type FormValues = z.infer<typeof schema>

export function OpportunityForm({
  accounts,
  persons,
  members,
  pipelines,
  currencies = DEFAULT_CURRENCIES,
  opportunityId,
  presetAccountId,
  trigger,
}: {
  mode?: "create"
  accounts: Option[]
  persons: (Option & { accountId: string })[]
  members: MemberOption[]
  pipelines: FunnelWithStages[]
  /** Tenant currency picklist (Settings → General); first = default. */
  currencies?: string[]
  /**
   * Creating a Funnel under an existing Opportunity container (e.g. from its
   * Funnels tab) — account/PPVVC/nature all cascade down from the container,
   * so those fields are locked to it instead of being entered here.
   */
  opportunityId?: string
  /** Default the Account picker (create mode) — e.g. "New funnel" from an
   *  account's detail page. Unlike opportunityId, the picker stays editable. */
  presetAccountId?: string
  trigger?: React.ReactElement
}) {
  const router = useRouter()
  const formId = React.useId()
  const [open, setOpen] = React.useState(false)
  const naturesQuery = useAppQuery({
    queryKey: ["project-nature-options"],
    queryFn: async () => {
      try {
        return await getProjectNatureOptions()
      } catch (err) {
        toast.error("Could not load Project Natures")
        throw err
      }
    },
    enabled: open,
    staleTime: 60_000,
    retry: false,
  })
  const natureOptions = naturesQuery.data ?? []
  useOpenOnNewParam(() => setOpen(true), true)

  // Resolve the default funnel + its first OPEN stage by sortOrder.
  const defaultFunnel =
    pipelines.find((f) => f.isDefault) ?? pipelines[0] ?? null
  const firstOpenStage = defaultFunnel
    ? [...defaultFunnel.stages]
        .filter((s) => s.kind === "OPEN")
        .sort((a, b) => a.sortOrder - b.sortOrder)[0] ?? defaultFunnel.stages[0]
    : undefined
  const presetAccount = !opportunityId && presetAccountId
    ? accounts.find((account) => account.id === presetAccountId)
    : undefined
  const defaultAccountId = opportunityId
    ? (accounts[0]?.id ?? "")
    : presetAccount && !isPureResellerAccount(presetAccount)
      ? presetAccount.id
      : ""
  const initialAccount = accounts.find((account) => account.id === defaultAccountId)

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      projectNatureCode: "",
      accountId: defaultAccountId,
      primaryPersonId: "",
      pipelineId: defaultFunnel?.id ?? "",
      currentStageId: firstOpenStage?.id ?? "",
      currency: initialAccount?.currency ?? currencies[0] ?? "MYR",
      expectedCloseDate: "",
      estimatedAmount: "",
      projectYear: "",
      description: "",
    },
  })

  const selectedAccountId = form.watch("accountId")
  const selectedFunnelId = form.watch("pipelineId")

  // Picker options become local state seeded from props so inline "+ Create"
  // can append the new record and have it be immediately selectable.
  const [accountOptions, setAccountOptions] = React.useState(accounts)
  const selectableAccounts = React.useMemo(
    () => (opportunityId ? accountOptions : accountOptions.filter((a) => !isPureResellerAccount(a))),
    [opportunityId, accountOptions]
  )
  const selectedAccount = accountOptions.find((account) => account.id === selectedAccountId)
  const selectedAccountOwnerId = selectedAccount?.ownerMemberId
  const selectedAccountOwnerName = members.find((member) => member.memberId === selectedAccountOwnerId)?.name ?? "No account owner assigned"
  const [allPersons, setAllPersons] = React.useState(persons)

  // Inline quick-create dialog state for the Account / Contact pickers.
  const [accountCreate, setAccountCreate] = React.useState<{
    open: boolean
    name: string
  }>({ open: false, name: "" })
  const [contactCreate, setContactCreate] = React.useState<{
    open: boolean
    name: string
  }>({ open: false, name: "" })

  const personOptions = React.useMemo(
    () => allPersons.filter((p) => p.accountId === selectedAccountId),
    [allPersons, selectedAccountId]
  )
  const stageOptions = React.useMemo(() => {
    const f = pipelines.find((x) => x.id === selectedFunnelId)
    if (!f) return []
    const sorted = [...f.stages].sort((a, b) => a.sortOrder - b.sortOrder)
    // SF "Only_0E_During_Funnel_Creation": a new Funnel can only start at its
    // pipeline's first OPEN stage — don't offer a choice the server will reject.
    const first = sorted.find((s) => s.kind === "OPEN")
    return first ? [first] : sorted
  }, [pipelines, selectedFunnelId])

  async function onSubmit(values: FormValues) {
    if (!values.projectNatureCode) { form.setError("projectNatureCode", { message: "Project Nature is required" }); return }
    const res = await createOpportunity({
      opportunityId,
      name: values.name,
      projectNatureCode: values.projectNatureCode,
      projectNatures: [values.projectNatureCode],
      accountId: values.accountId,
      primaryPersonId: values.primaryPersonId || null,
      pipelineId: values.pipelineId,
      currentStageId: values.currentStageId,
      currency: values.currency,
      expectedCloseDate: values.expectedCloseDate || null,
      estimatedAmount: values.estimatedAmount || null,
      recognizedPercent: null,
      projectYear: values.projectYear ? Number(values.projectYear) : null,
      description: values.description || null,
      customFields: {},
    })
    if (!res.ok) {
      showActionError(res)
      return
    }
    setOpen(false)
    if (res.data.pending) {
      toast.success("Funnel submitted for manager approval")
      router.push("/approvals?tab=mine")
    } else {
      toast.success("Funnel created")
      router.push(`/funnel/${res.data.id}`)
    }
  }

  const busy = form.formState.isSubmitting

  return (
    <>
    <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <DialogTrigger
        render={trigger ?? <Button>New Funnel</Button>}
      />
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>New Funnel</DialogTitle>
          <DialogDescription>
            Your reporting manager reviews new Funnels before they are created. Managers with no one above them create Funnels directly.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            id={formId}
            onSubmit={form.handleSubmit(onSubmit)}
            className={DIALOG_FORM_BODY_CLASS}
          >
            <FormField control={form.control} name="projectNatureCode" render={({ field }) => <FormItem><FormLabel required>Project Nature</FormLabel><FormControl><Combobox value={field.value ?? ""} onChange={field.onChange} options={natureOptions.map(n => ({ value: n.code, label: n.name }))} placeholder="Select Project Nature" /></FormControl><FormMessage /></FormItem>} />

            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel required>Name</FormLabel>
                  <FormControl>
                    <Input placeholder="Acme renewal" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid gap-4">
              <FormField
                control={form.control}
                name="accountId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel required>End User Account</FormLabel>
                    <FormControl>
                      <Combobox
                        value={field.value}
                        onChange={(v) => {
                          field.onChange(v)
                          form.setValue("primaryPersonId", "")
                          if (!form.formState.dirtyFields.currency) {
                            form.setValue(
                              "currency",
                              accountOptions.find((account) => account.id === v)?.currency ??
                                currencies[0] ??
                                "MYR"
                            )
                          }
                        }}
                        disabled={!!opportunityId}
                        options={selectableAccounts.map((a) => ({
                          value: a.id,
                          label: a.accountType === "reseller" ? `${a.name} (${accountKindLabel(a)})` : a.name,
                        }))}
                        placeholder="Pick an End User account…"
                        searchPlaceholder="Search End User accounts…"
                        emptyMessage="No eligible accounts found."
                        onCreate={(q) =>
                          setAccountCreate({ open: true, name: q })
                        }
                      />
                    </FormControl>
                    {opportunityId ? (
                      <FormDescription>
                        Inherited from the parent Opportunity.
                      </FormDescription>
                    ) : (
                      <FormDescription>
                        Select the End User customer. For reseller deals, choose the Reseller later under Quotation → Bill To.
                      </FormDescription>
                    )}
                    {!opportunityId && selectedAccount?.accountType === "reseller" ? (
                      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                        <span>Marked {accountKindLabel(selectedAccount)} — confirm they are the true End User (for channel deals, pick the End User customer instead).</span>
                      </p>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="primaryPersonId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Primary contact</FormLabel>
                    <FormControl>
                      <Combobox
                        value={field.value || ""}
                        onChange={field.onChange}
                        disabled={!selectedAccountId}
                        options={personOptions.map((p) => ({
                          value: p.id,
                          label: p.name,
                        }))}
                        placeholder={
                          !selectedAccountId
                            ? "Pick an account first"
                            : "Optional"
                        }
                        searchPlaceholder="Search contacts…"
                        emptyMessage="No contacts for this account."
                        onCreate={(q) =>
                          setContactCreate({ open: true, name: q })
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* With a single pipeline there is nothing to choose — the funnel
                and its first stage are already defaulted, so just say so
                instead of showing a one-option picker + a locked stage. */}
            {pipelines.length === 1 ? (
              <p className="text-sm text-muted-foreground">
                Starts in{" "}
                <span className="font-medium text-foreground">
                  {defaultFunnel?.name}
                </span>
                {firstOpenStage ? (
                  <>
                    {" "}at{" "}
                    <span className="font-medium text-foreground">
                      {firstOpenStage.name}
                    </span>
                  </>
                ) : null}
                .
              </p>
            ) : null}

            {pipelines.length > 1 ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="pipelineId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel required>Funnel</FormLabel>
                      <FormControl>
                        <Combobox
                          value={field.value}
                          onChange={(v) => {
                            field.onChange(v)
                            const f = pipelines.find((x) => x.id === v)
                            const first = f
                              ? [...f.stages]
                                  .filter((s) => s.kind === "OPEN")
                                  .sort(
                                    (a, b) => a.sortOrder - b.sortOrder
                                  )[0] ?? f.stages[0]
                              : undefined
                            form.setValue("currentStageId", first?.id ?? "")
                          }}
                          options={pipelines.map((f) => ({
                            value: f.id,
                            label: `${f.name}${f.isDefault ? " (default)" : ""}`,
                          }))}
                          placeholder="Pick a funnel…"
                          searchPlaceholder="Search pipelines…"
                          emptyMessage="No pipelines found."
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="currentStageId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel required>Stage</FormLabel>
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={!selectedFunnelId}
                        items={stageOptions.map((s) => ({
                          value: s.id,
                          label: s.name,
                        }))}
                      >
                        <FormControl>
                          <SelectTrigger width="full">
                            <SelectValue placeholder="Pick a stage…" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {stageOptions.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            ) : null}

            <FormItem>
              <FormLabel>Owner</FormLabel>
              <div className="text-sm">{selectedAccountOwnerName}</div>
              <FormDescription>Inherited from the account owner.</FormDescription>
            </FormItem>

            <FormField
              control={form.control}
              name="currency"
              render={({ field }) => (
                <FormItem>
                  <FormLabel required>Currency</FormLabel>
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    items={currencies.map((c) => ({ value: c, label: c }))}
                  >
                    <FormControl>
                      <SelectTrigger width="full">
                        <SelectValue placeholder="Pick a currency…" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {currencies.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    The manual estimate and primary quotation net each use this currency.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="expectedCloseDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Expected close date</FormLabel>
                  <FormControl>
                    <Input type="date" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="estimatedAmount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Estimated deal value (excl. tax)</FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" min="0" placeholder="0.00" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="projectYear"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Project / license year</FormLabel>
                    <FormControl>
                      <Input type="number" min="2000" max="2100" placeholder="2024" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Funnel description</FormLabel>
                  <FormControl>
                    <Textarea rows={2} placeholder="Optional notes about this deal…" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

          </form>
        </Form>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy ? "Submitting…" : "Submit Funnel"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

      <AccountQuickCreate
        open={accountCreate.open}
        onOpenChange={(o) => setAccountCreate((s) => ({ ...s, open: o }))}
        defaultName={accountCreate.name}
        onCreated={(rec) => {
          setAccountOptions((prev) => [...prev, rec])
          form.setValue("accountId", rec.id)
          form.setValue("primaryPersonId", "")
        }}
      />
      <ContactQuickCreate
        open={contactCreate.open}
        onOpenChange={(o) => setContactCreate((s) => ({ ...s, open: o }))}
        accountId={selectedAccountId}
        defaultName={contactCreate.name}
        onCreated={(rec) => {
          setAllPersons((prev) => [
            ...prev,
            { ...rec, accountId: selectedAccountId },
          ])
          form.setValue("primaryPersonId", rec.id)
        }}
      />
    </>
  )
}
