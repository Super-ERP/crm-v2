"use client"

import * as React from "react"
import { ChevronsUpDownIcon, PlusIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command"

export type ComboboxOption = {
  value: string
  label: string
}

/** Searchable single-select for high-cardinality entity pickers
 *  (accounts / persons / funnels). API mirrors a controlled Select so forms can
 *  swap a plain Select for this with minimal changes. Keep Select for low-card
 *  enums (status / type / tax).
 *
 *  Pass `onCreate` to enable inline "add on the fly": when the typed query is
 *  non-empty and matches no option's label (case-insensitively), a selectable
 *  "+ Create \"<query>\"" row appears at the bottom of the list. Choosing it
 *  (click or arrow-keys + Enter) closes the list and calls `onCreate(query)`. */
export function Combobox({
  value,
  onChange,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyMessage = "No results.",
  disabled,
  id,
  className,
  onCreate,
  createLabel = (query) => `Create "${query}"`,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-required": ariaRequired,
  "aria-describedby": ariaDescribedBy,
  onSearchChange,
  filterLocally = true,
  statusMessage,
  variant = "default",
  trigger,
}: {
  value: string | null | undefined
  onChange: (value: string) => void
  options: ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyMessage?: string
  disabled?: boolean
  id?: string
  className?: string
  /** Enable an inline "+ Create" row for an unmatched query (e.g. to open a
   *  quick-create dialog). Called with the trimmed typed text. */
  onCreate?: (query: string) => void
  /** Label for the inline create row. Defaults to `Create "<query>"`. */
  createLabel?: (query: string) => string
  statusMessage?: string
  filterLocally?: boolean
  onSearchChange?: (query: string) => void
  /** Visual style: "ghost" renders a borderless click-to-edit property trigger. */
  variant?: "default" | "ghost"
  /** Optional custom trigger element (used when pairing a link with an edit trigger). */
  trigger?: React.ReactElement
  "aria-label"?: string
  "aria-describedby"?: string
  "aria-required"?: React.AriaAttributes["aria-required"]
  "aria-invalid"?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const selected = options.find((o) => o.value === value)

  const trimmed = query.trim()
  const hasExactMatch = options.some(
    (o) => o.label.toLowerCase() === trimmed.toLowerCase()
  )
  // Show the create row only when there's a real query that doesn't already
  // name an existing option. Partial matches still surface it (intentional).
  const showCreate = !!onCreate && trimmed.length > 0 && !hasExactMatch

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) { setQuery(""); onSearchChange?.("") } // reset the search so the next open starts fresh
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          trigger ?? (
            <Button
              id={id}
              type="button"
              variant={variant === "ghost" ? "ghost" : "outline"}
              role="combobox"
              aria-expanded={open}
              aria-label={ariaLabel}
              aria-invalid={ariaInvalid}
              aria-required={ariaRequired}
              aria-describedby={ariaDescribedBy}
              disabled={disabled}
              className={cn(
                variant === "ghost"
                  ? "group/combo -mx-2 h-auto min-h-7 w-[calc(100%+1rem)] justify-between gap-1.5 rounded-md border border-transparent bg-transparent px-2 py-0.5 text-left text-sm font-normal shadow-none hover:bg-muted/60 focus-visible:bg-muted/60 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-transparent dark:hover:bg-muted/50"
                  : "h-8 min-w-0 w-full justify-between gap-1.5 px-2.5 font-normal aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20",
                !selected && "text-muted-foreground",
                className
              )}
            >
              <span className={cn("min-w-0 flex-1 text-left", variant === "ghost" ? "break-words" : "truncate")} title={selected?.label}>
                {selected ? selected.label : placeholder}
              </span>
              <ChevronsUpDownIcon
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground",
                  variant === "ghost" &&
                    "opacity-0 transition-opacity group-hover/combo:opacity-100 group-focus-visible/combo:opacity-100 data-[open]:opacity-100"
                )}
              />
            </Button>
          )
        }
      />
      <PopoverContent
        align="start"
        className={cn(trigger ? "w-64 p-0" : "w-(--anchor-width) min-w-48 p-0")}
      >
        <Command shouldFilter={filterLocally}>
          <CommandInput
            placeholder={searchPlaceholder}
            value={query}
            onValueChange={next => { setQuery(next); onSearchChange?.(next) }}
          />
          <CommandList>
            {statusMessage ? <div role="status" className="px-3 py-2 text-sm text-muted-foreground">{statusMessage}</div> : null}
            {showCreate || statusMessage ? null : <CommandEmpty>{emptyMessage}</CommandEmpty>}
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.label}
                  data-checked={option.value === value}
                  onSelect={() => {
                    onChange(option.value)
                    handleOpenChange(false)
                  }}
                >
                  <span className="min-w-0 break-words">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            {showCreate ? (
              <>
                {options.length > 0 ? <CommandSeparator /> : null}
                {/* forceMount keeps the row visible regardless of cmdk's own
                    filtering; we already gate it with `showCreate`. */}
                <CommandItem
                  forceMount
                  value={trimmed}
                  onSelect={() => {
                    onCreate?.(trimmed)
                    handleOpenChange(false)
                  }}
                >
                  <PlusIcon />
                  {createLabel(trimmed)}
                </CommandItem>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
