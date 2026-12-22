"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { Pencil } from "lucide-react"
import { useResolvedTheme } from "@/hooks/use-resolved-theme"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { QuotationDescription } from "@/components/quotation-description-view"
import { QUOTATION_CONTENT_LIMITS } from "@/lib/quotation-content"

const MarkdownEditorClient = dynamic(
  () => import("./quotation-description-editor-client"),
  {
    ssr: false,
    loading: () => (
      <Textarea
        disabled
        rows={4}
        placeholder="Loading Markdown editor…"
        className="text-xs"
      />
    ),
  }
)

export function QuotationDescriptionEditor({
  value,
  onChange,
  onBlur,
  label,
  disabled = false,
  defaultExpanded,
  placeholder,
  height = 180,
}: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  label: string
  disabled?: boolean
  defaultExpanded?: boolean
  placeholder?: string
  height?: number
}) {
  const [preview, setPreview] = React.useState(false)
  const [expanded, setExpanded] = React.useState(defaultExpanded ?? !value.trim())
  const resolvedTheme = useResolvedTheme()

  if (disabled) {
    return (
      <div className="min-w-0 rounded-md border bg-muted/20 px-2.5 py-2">
        <QuotationDescription
          value={value || "—"}
          className="text-xs text-muted-foreground"
        />
      </div>
    )
  }

  return (
    <div
      className="quotation-markdown min-w-0"
      data-color-mode={resolvedTheme === "dark" ? "dark" : "light"}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          Description (Markdown)
        </span>
        <div className="flex items-center gap-1">
          {expanded ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => setPreview((prev) => !prev)}
            >
              {preview ? "Edit" : "Preview"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-[11px]"
            aria-label={`${expanded ? "Hide" : "Edit"} ${label}`}
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((prev) => !prev)
              if (expanded) setPreview(false)
            }}
          >
            {expanded ? (
              "Done"
            ) : (
              <>
                <Pencil className="size-3" aria-hidden />
                Edit details
              </>
            )}
          </Button>
        </div>
      </div>
      {!expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="w-full rounded-md border bg-background px-2.5 py-2 text-left transition-colors hover:bg-muted/30"
        >
          {value.trim() ? (
            <QuotationDescription
              value={value}
              className="line-clamp-3 text-xs text-foreground"
            />
          ) : (
            <span className="text-xs text-muted-foreground">
              {placeholder || "Click to add item description (supports Markdown)…"}
            </span>
          )}
        </button>
      ) : preview ? (
        <div className="min-h-32 rounded-lg border bg-background p-3">
          {value.trim() ? (
            <QuotationDescription value={value} className="text-xs text-foreground" />
          ) : (
            <p className="text-xs text-muted-foreground">Nothing to preview yet.</p>
          )}
        </div>
      ) : (
        <div
          data-md-editor
          data-max-length={QUOTATION_CONTENT_LIMITS.lineDescription}
        >
          <MarkdownEditorClient
            value={value}
            onChange={onChange}
            onBlur={onBlur}
            label={label}
            placeholder={placeholder}
            height={height}
          />
        </div>
      )}
    </div>
  )
}
