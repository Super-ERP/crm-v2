import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"

export type RecordBreadcrumbItem = {
  label: string
  href?: string
}

export function RecordPageHeader({
  breadcrumbs,
  title,
  titleSlot,
  badges,
  meta,
  actions,
  actionsAriaLabel,
  className,
}: {
  breadcrumbs: RecordBreadcrumbItem[]
  title: string
  /** Optional custom heading slot (e.g. click-to-edit InlineTitle). */
  titleSlot?: React.ReactNode
  badges?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  actionsAriaLabel?: string
  className?: string
}) {
  return (
    <div
      data-record-page-header=""
      className={cn("flex flex-col gap-3 border-b pb-4", className)}
    >
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
      >
        {breadcrumbs.map((crumb, index) => {
          const isLast = index === breadcrumbs.length - 1
          return (
            <React.Fragment key={`${crumb.label}-${index}`}>
              {index > 0 ? (
                <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
              ) : null}
              {crumb.href && !isLast ? (
                <Link
                  href={crumb.href}
                  className="truncate hover:text-foreground hover:underline"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span
                  className={cn("truncate", isLast && "text-foreground")}
                  aria-current={isLast ? "page" : undefined}
                >
                  {crumb.label}
                </span>
              )}
            </React.Fragment>
          )
        })}
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {titleSlot ?? (
              <h1 className="text-xl font-semibold tracking-tight break-words">
                {title}
              </h1>
            )}
            {badges ? <span className="contents">{badges}</span> : null}
          </div>
          {meta ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {meta}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div
            className="flex shrink-0 flex-wrap items-center gap-2"
            aria-label={actionsAriaLabel}
          >
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  )
}
