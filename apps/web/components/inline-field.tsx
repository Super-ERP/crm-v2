"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, ChevronDownIcon, PencilIcon, XIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChoiceChip } from "@/components/ui/choice-chip"
import { Combobox, type ComboboxOption } from "@/components/ui/combobox"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { PhoneNumberDisplay } from "@/components/phone-input"
import { RecordPhoneField } from "@/components/record-phone-field"
import { showActionError } from "@/lib/show-action-error"

type SaveFailure = { ok: false; error: string; contact?: { name: string; role: string } }
type SaveOutcome =
  | { ok: boolean; error?: string; contact?: { name: string; role: string } }
  | boolean
  | void
  | unknown

function isFailedOutcome(result: SaveOutcome): result is false | SaveFailure {
  return (
    result === false ||
    (typeof result === "object" &&
      result !== null &&
      "ok" in result &&
      (result as { ok?: unknown }).ok === false)
  )
}

function handleOptimisticSave(
  result: SaveOutcome | Promise<SaveOutcome>,
  onFail: () => void,
  onOk?: () => void
) {
  if (
    result &&
    typeof result === "object" &&
    "then" in result &&
    typeof (result as PromiseLike<SaveOutcome>).then === "function"
  ) {
    ;(result as Promise<SaveOutcome>).then(
      (resolved) => {
        if (isFailedOutcome(resolved)) {
          onFail()
          if (typeof resolved === "object" && resolved !== null) {
            showActionError(resolved)
          }
        } else {
          onOk?.()
        }
      },
      (cause) => {
        onFail()
        showActionError({
          ok: false,
          error: cause instanceof Error ? cause.message : "Could not save changes.",
        })
      }
    )
    return
  }
  if (isFailedOutcome(result)) {
    onFail()
    if (typeof result === "object" && result !== null) {
      showActionError(result)
    }
  } else {
    onOk?.()
  }
}

export function InlineSaveIndicator({
  saving,
  className,
}: {
  saving: boolean
  className?: string
}) {
  if (!saving) return null
  return (
    <span
      aria-live="polite"
      className={cn("text-xs text-muted-foreground", className)}
    >
      Saving…
    </span>
  )
}

/** Attio-style click-to-edit page heading (<h1>). Enter or blur saves; Escape cancels. */
export function InlineTitle({
  value,
  editable = true,
  label = "name",
  className,
  onSave,
}: {
  value: string
  editable?: boolean
  label?: string
  className?: string
  onSave: (next: string) => Promise<SaveOutcome> | SaveOutcome
}) {
  const router = useRouter()
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value)
  const [committed, setCommitted] = React.useState<{ value: string; baseProp: string } | null>(null)
  const closingRef = React.useRef(false)

  const displayValue =
    committed && committed.baseProp === value ? committed.value : value

  if (!editable) {
    return (
      <h1 className={cn("text-xl font-semibold tracking-tight break-words", className)}>
        {displayValue}
      </h1>
    )
  }

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Edit ${label}`}
        onClick={() => {
          closingRef.current = false
          setDraft(displayValue)
          setEditing(true)
        }}
        className={cn(
          "group/title -mx-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          className
        )}
      >
        <h1 className="text-xl font-semibold tracking-tight break-words">
          {displayValue}
        </h1>
        <PencilIcon
          className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100"
          aria-hidden
        />
      </button>
    )
  }

  function commit() {
    if (closingRef.current) return
    closingRef.current = true
    const next = draft.trim()
    setEditing(false)
    if (!next || next === displayValue.trim()) return
    setCommitted({ value: next, baseProp: value })
    handleOptimisticSave(
      onSave(next),
      () => setCommitted((prev) => (prev && prev.value === next ? null : prev)),
      () => router.refresh()
    )
  }

  function cancel() {
    if (closingRef.current) return
    closingRef.current = true
    setEditing(false)
  }

  return (
    <Input
      autoFocus
      value={draft}
      aria-label={label}
      className={cn(
        "-mx-1.5 h-8 min-w-[12rem] max-w-md px-1.5 text-xl font-semibold tracking-tight",
        className
      )}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()
        } else if (event.key === "Escape") {
          event.preventDefault()
          cancel()
        }
      }}
    />
  )
}

/** Attio-style click-to-edit scalar field. Clean text at rest; 1 click edits in place;
 *  Enter (or Cmd/Ctrl+Enter for multiline) / blur auto-saves; Escape cancels. */
export function InlineTextField({
  value,
  display,
  editable = true,
  type = "text",
  multiline = false,
  rows = 3,
  step,
  placeholder,
  emptyText = "—",
  maxLength,
  label,
  href,
  external = false,
  allowEmpty = true,
  className,
  displayClassName,
  onSave,
}: {
  value: string
  display?: React.ReactNode
  editable?: boolean
  type?: "text" | "number" | "date" | "email" | "url"
  multiline?: boolean
  rows?: number
  step?: string | number
  placeholder?: string
  emptyText?: string
  maxLength?: number
  label: string
  href?: string
  external?: boolean
  allowEmpty?: boolean
  className?: string
  displayClassName?: string
  onSave: (next: string) => Promise<SaveOutcome> | SaveOutcome
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value)
  const [committed, setCommitted] = React.useState<{ value: string; baseProp: string } | null>(null)
  const closingRef = React.useRef(false)

  const effectiveCommitted =
    committed && committed.baseProp === value ? committed.value : null
  const currentValue = effectiveCommitted ?? value

  const startEdit = () => {
    closingRef.current = false
    setDraft(currentValue)
    setEditing(true)
  }

  const renderedValue =
    effectiveCommitted !== null
      ? effectiveCommitted || emptyText
      : (display ?? (currentValue || emptyText))
  const isEmpty = !currentValue

  if (!editable) {
    if (href && currentValue) {
      return (
        <a
          href={href}
          target={external ? "_blank" : undefined}
          rel={external ? "noreferrer" : undefined}
          className={cn("link break-words", displayClassName)}
        >
          {renderedValue}
        </a>
      )
    }
    return <span className={displayClassName}>{renderedValue}</span>
  }

  if (!editing) {
    if (href && currentValue) {
      return (
        <div className={cn("group/inline flex min-w-0 items-start gap-1.5", className)}>
          <a
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noreferrer" : undefined}
            className={cn("link min-w-0 break-words", displayClassName)}
          >
            {renderedValue}
          </a>
          <button
            type="button"
            aria-label={`Edit ${label}`}
            title={`Edit ${label}`}
            onClick={startEdit}
            className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted/80 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/inline:opacity-100"
          >
            <PencilIcon className="size-3" aria-hidden />
          </button>
        </div>
      )
    }

    return (
      <button
        type="button"
        aria-label={`Edit ${label}`}
        onClick={startEdit}
        className={cn(
          "group/inline -mx-2 inline-flex min-h-7 w-[calc(100%+1rem)] items-center justify-between gap-1.5 rounded-md px-2 py-0.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          className
        )}
      >
        <span
          className={cn(
            "min-w-0 break-words",
            multiline && "whitespace-pre-wrap",
            isEmpty && display === undefined && "text-muted-foreground",
            displayClassName
          )}
        >
          {renderedValue}
        </span>
        <PencilIcon
          className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/inline:opacity-100 group-focus-visible/inline:opacity-100"
          aria-hidden
        />
      </button>
    )
  }

  function commit() {
    if (closingRef.current) return
    closingRef.current = true
    const next = draft.trim()
    setEditing(false)
    if (!allowEmpty && !next) return
    if (next === currentValue.trim()) return
    if (type === "date" && next) {
      const year = Number(next.slice(0, 4))
      if (!/^\d{4}-\d{2}-\d{2}$/.test(next) || year < 1900 || year > 2100) return
    }
    setCommitted({ value: next, baseProp: value })
    handleOptimisticSave(onSave(next), () =>
      setCommitted((prev) => (prev && prev.value === next ? null : prev))
    )
  }

  function cancel() {
    if (closingRef.current) return
    closingRef.current = true
    setEditing(false)
  }

  if (multiline) {
    return (
      <Textarea
        autoFocus
        value={draft}
        rows={rows}
        placeholder={placeholder}
        maxLength={maxLength}
        aria-label={label}
        className={cn("-mx-2 w-[calc(100%+1rem)] px-2 text-sm", className)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            commit()
          } else if (event.key === "Escape") {
            event.preventDefault()
            cancel()
          }
        }}
      />
    )
  }

  return (
    <Input
      autoFocus
      value={draft}
      type={type}
      step={type === "number" ? (step ?? "0.01") : undefined}
      placeholder={placeholder}
      maxLength={maxLength}
      aria-label={label}
      className={cn("-mx-2 h-7 w-[calc(100%+1rem)] px-2 text-sm", className)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()
        } else if (event.key === "Escape") {
          event.preventDefault()
          cancel()
        }
      }}
    />
  )
}

/** 1-click borderless Select that auto-saves on selection. */
export function InlineSelectField({
  value,
  display,
  editable = true,
  options,
  placeholder = "—",
  label,
  disabled,
  className,
  onSave,
}: {
  value: string
  display?: React.ReactNode
  editable?: boolean
  options: { value: string; label: string }[]
  placeholder?: string
  label: string
  disabled?: boolean
  className?: string
  onSave: (next: string) => Promise<SaveOutcome> | SaveOutcome
}) {
  const matched = options.find((opt) => opt.value === value)
  if (!editable) return <>{display ?? (matched?.label || placeholder)}</>
  const selectedLabel = matched?.label ?? placeholder
  return (
    <Select
      value={matched ? value : null}
      items={options}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== value) void onSave(next)
      }}
    >
      <SelectTrigger
        width="full"
        aria-label={label}
        className={cn(
          "group/select -mx-2 h-auto min-h-7 w-[calc(100%+1rem)] rounded-md border-transparent bg-transparent px-2 py-0.5 text-sm shadow-none hover:bg-muted/60 focus-visible:bg-muted/60 dark:bg-transparent dark:hover:bg-muted/50 [&_svg]:opacity-0 [&_svg]:transition-opacity hover:[&_svg]:opacity-100 focus-visible:[&_svg]:opacity-100",
          !matched && "text-muted-foreground",
          className
        )}
      >
        <SelectValue>{display ?? selectedLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** 1-click borderless searchable Combobox. When `link` is supplied, keeps the
 *  link clickable and puts a compact hover-reveal edit button beside it. */
export function InlineComboboxField({
  value,
  display,
  editable = true,
  options,
  placeholder = "—",
  searchPlaceholder = "Search…",
  emptyMessage = "No results.",
  label,
  disabled,
  hasLink = false,
  className,
  onSave,
}: {
  value: string | null | undefined
  display?: React.ReactNode
  editable?: boolean
  options: ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyMessage?: string
  label: string
  disabled?: boolean
  hasLink?: boolean
  className?: string
  onSave: (next: string) => Promise<SaveOutcome> | SaveOutcome
}) {
  const matched = options.find((opt) => opt.value === value)
  if (!editable) return <>{display ?? (matched?.label || placeholder)}</>

  if (hasLink && value && display) {
    return (
      <div className={cn("group/inline flex min-w-0 items-center gap-1.5", className)}>
        <span className="min-w-0 break-words">{display}</span>
        <Combobox
          value={value}
          options={options}
          onChange={(next) => {
            if (next !== (value ?? "")) void onSave(next)
          }}
          placeholder={placeholder}
          searchPlaceholder={searchPlaceholder}
          emptyMessage={emptyMessage}
          disabled={disabled}
          aria-label={`Change ${label}`}
          trigger={
            <button
              type="button"
              aria-label={`Change ${label}`}
              title={`Change ${label}`}
              disabled={disabled}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted/80 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/inline:opacity-100"
            >
              <ChevronDownIcon className="size-3.5" aria-hidden />
            </button>
          }
        />
      </div>
    )
  }

  return (
    <Combobox
      variant="ghost"
      value={value}
      options={options}
      onChange={(next) => {
        if (next !== (value ?? "")) void onSave(next)
      }}
      placeholder={placeholder}
      searchPlaceholder={searchPlaceholder}
      emptyMessage={emptyMessage}
      aria-label={label}
      disabled={disabled}
      className={className}
    />
  )
}

/** Attio-style click-to-edit phone field using the shared RecordPhoneField. */
export function InlinePhoneField({
  value,
  defaultCountry,
  editable = true,
  label = "phone",
  onSave,
}: {
  value?: string | null
  defaultCountry?: string | null
  editable?: boolean
  label?: string
  onSave: (next: string | null) => Promise<SaveOutcome> | SaveOutcome
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value ?? "")
  const [committed, setCommitted] = React.useState<{ value: string | null; baseProp: string | null | undefined } | null>(null)
  const wrapperRef = React.useRef<HTMLDivElement>(null)
  const closingRef = React.useRef(false)

  const currentValue =
    committed && committed.baseProp === value ? committed.value : (value ?? null)

  if (!editable) return <PhoneNumberDisplay value={currentValue} />

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Edit ${label}`}
        onClick={() => {
          closingRef.current = false
          setDraft(currentValue ?? "")
          setEditing(true)
        }}
        className="group/inline -mx-2 inline-flex min-h-7 w-[calc(100%+1rem)] items-center justify-between gap-1.5 rounded-md px-2 py-0.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <PhoneNumberDisplay value={currentValue} />
        <PencilIcon
          className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/inline:opacity-100 group-focus-visible/inline:opacity-100"
          aria-hidden
        />
      </button>
    )
  }

  function commit() {
    if (closingRef.current) return
    closingRef.current = true
    const next = draft.trim() || null
    setEditing(false)
    if ((next ?? "") === (currentValue ?? "")) return
    setCommitted({ value: next, baseProp: value })
    handleOptimisticSave(onSave(next), () =>
      setCommitted((prev) => (prev && prev.value === next ? null : prev))
    )
  }

  function cancel() {
    if (closingRef.current) return
    closingRef.current = true
    setEditing(false)
  }

  return (
    <div
      ref={wrapperRef}
      className="flex min-w-0 items-center gap-1"
      onKeyDown={(event) => {
        if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault()
          commit()
        } else if (event.key === "Escape") {
          event.preventDefault()
          cancel()
        }
      }}
      onBlur={(event) => {
        const nextFocus = event.relatedTarget as HTMLElement | null
        if (!nextFocus) return
        if (wrapperRef.current?.contains(nextFocus)) return
        if (
          nextFocus.closest(
            '[role="menu"], [data-slot="dropdown-menu-content"], [role="listbox"], [data-base-ui-portal]'
          )
        ) {
          return
        }
        commit()
      }}
    >
      <div className="min-w-0 flex-1">
        <RecordPhoneField
          value={draft}
          defaultCountry={defaultCountry}
          onChange={setDraft}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Save ${label}`}
        onClick={commit}
        className="size-7 shrink-0 text-primary hover:bg-primary/10"
      >
        <CheckIcon className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Cancel ${label}`}
        onClick={cancel}
        className="size-7 shrink-0 text-muted-foreground"
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  )
}

/** At rest shows clean Badge pills; 1 click opens a popover of ChoiceChips that auto-save immediately. */
export function InlineChoiceChipsField({
  values,
  options,
  editable = true,
  multiple = false,
  label,
  emptyText = "—",
  emptyCatalogMessage = "No options configured.",
  onSave,
}: {
  values: string[]
  options: { code: string; name: string }[]
  editable?: boolean
  multiple?: boolean
  label: string
  emptyText?: string
  emptyCatalogMessage?: string
  onSave: (nextCodes: string[]) => Promise<SaveOutcome> | SaveOutcome
}) {
  const [open, setOpen] = React.useState(false)
  const displayLabels = values.map((code) => {
    const match = options.find((opt) => opt.code === code)
    return match ? `(${match.code}) - ${match.name}` : code
  })

  const badges = displayLabels.length > 0 ? (
    <span className="flex flex-wrap gap-1">
      {displayLabels.map((text) => (
        <Badge key={text} variant="outline">
          {text}
        </Badge>
      ))}
    </span>
  ) : (
    <span className="text-muted-foreground">{emptyText}</span>
  )

  if (!editable) return badges

  function handleToggle(code: string) {
    const selected = values.includes(code)
    const next = multiple
      ? selected
        ? values.filter((c) => c !== code)
        : [...values, code]
      : selected
        ? []
        : [code]
    void onSave(next)
    if (!multiple) setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Edit ${label}`}
            className="group/inline -mx-2 inline-flex min-h-7 w-[calc(100%+1rem)] items-center justify-between gap-1.5 rounded-md px-2 py-0.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {badges}
            <PencilIcon
              className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/inline:opacity-100 group-focus-visible/inline:opacity-100"
              aria-hidden
            />
          </button>
        }
      />
      <PopoverContent align="start" className="w-64 p-3">
        {options.length === 0 ? (
          <p className="text-xs text-muted-foreground">{emptyCatalogMessage}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {options.map((opt) => (
              <ChoiceChip
                key={opt.code}
                selected={values.includes(opt.code)}
                onClick={() => handleToggle(opt.code)}
              >
                ({opt.code}) - {opt.name}
              </ChoiceChip>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
