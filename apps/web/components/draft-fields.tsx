"use client"

import * as React from "react"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Combobox, type ComboboxOption } from "@/components/ui/combobox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

/** Controlled scalar draft input rendered live in Edit mode (single click to edit).
 *  Use commitMode="blur" when onChange persists directly to the server (so typing never spams saves). */
export function DraftField({
  value,
  display,
  editing = true,
  type = "text",
  multiline = false,
  rows = 3,
  step,
  placeholder,
  maxLength,
  label,
  title,
  className,
  commitMode = "change",
  onChange,
}: {
  value: string
  display?: React.ReactNode
  editing?: boolean
  type?: "text" | "number" | "date" | "email" | "url"
  multiline?: boolean
  rows?: number
  step?: string | number
  placeholder?: string
  maxLength?: number
  label?: string
  title?: string
  className?: string
  commitMode?: "change" | "blur"
  onChange: (next: string) => void
}) {
  const [draft, setDraft] = React.useState<string | null>(null)
  if (!editing) return <>{display ?? (value || "—")}</>
  const ariaLabel = label ?? title?.replace(/^Click to (edit|change) /, "")
  const currentValue = commitMode === "blur" ? (draft ?? value) : value

  function commitBlur() {
    if (draft === null) return
    const next = draft.trim()
    setDraft(null)
    if (next === value.trim()) return
    if (type === "date" && next) {
      const year = Number(next.slice(0, 4))
      if (!/^\d{4}-\d{2}-\d{2}$/.test(next) || year < 1900 || year > 2100) return
    }
    onChange(next)
  }

  function handleChange(next: string) {
    if (commitMode === "blur") setDraft(next)
    else onChange(next)
  }

  if (multiline) {
    return (
      <Textarea
        value={currentValue}
        rows={rows}
        placeholder={placeholder}
        maxLength={maxLength}
        aria-label={ariaLabel}
        className={className}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={commitMode === "blur" ? commitBlur : undefined}
        onKeyDown={
          commitMode === "blur"
            ? (event) => {
                if (event.key === "Escape") {
                  event.preventDefault()
                  setDraft(null)
                }
              }
            : undefined
        }
      />
    )
  }
  return (
    <Input
      value={currentValue}
      type={type}
      step={type === "number" ? (step ?? "0.01") : undefined}
      placeholder={placeholder}
      maxLength={maxLength}
      aria-label={ariaLabel}
      className={className}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={commitMode === "blur" ? commitBlur : undefined}
      onKeyDown={
        commitMode === "blur"
          ? (event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                commitBlur()
              } else if (event.key === "Escape") {
                event.preventDefault()
                setDraft(null)
              }
            }
          : undefined
      }
    />
  )
}

/** Controlled Base UI Select rendered live in Edit mode (single click to edit). */
export function DraftSelect({
  value,
  display,
  editing = true,
  options,
  placeholder = "Select…",
  label,
  disabled,
  className,
  onChange,
}: {
  value: string
  display?: React.ReactNode
  editing?: boolean
  options: { value: string; label: string }[]
  placeholder?: string
  label?: string
  disabled?: boolean
  className?: string
  onChange: (next: string) => void
}) {
  if (!editing) return <>{display ?? (options.find((opt) => opt.value === value)?.label || "—")}</>
  const hasMatch = options.some((opt) => opt.value === value)
  const selectedLabel = options.find((opt) => opt.value === value)?.label ?? placeholder
  return (
    <Select
      value={hasMatch ? value : null}
      items={options}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next)
      }}
    >
      <SelectTrigger width="full" aria-label={label} className={className}>
        <SelectValue>{selectedLabel}</SelectValue>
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

/** Controlled searchable Combobox rendered live in Edit mode (single click to edit). */
export function DraftCombobox({
  value,
  display,
  editing = true,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyMessage = "No results.",
  label,
  disabled,
  className,
  onChange,
}: {
  value: string | null | undefined
  display?: React.ReactNode
  editing?: boolean
  options: ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyMessage?: string
  label?: string
  disabled?: boolean
  className?: string
  onChange: (next: string) => void
}) {
  if (!editing) return <>{display ?? (options.find((opt) => opt.value === value)?.label || "—")}</>
  return (
    <Combobox
      value={value}
      options={options}
      onChange={onChange}
      placeholder={placeholder}
      searchPlaceholder={searchPlaceholder}
      emptyMessage={emptyMessage}
      aria-label={label}
      disabled={disabled}
      className={className}
    />
  )
}
