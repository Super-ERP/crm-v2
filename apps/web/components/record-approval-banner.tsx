import * as React from "react"
import Link from "next/link"
import { StatusCallout } from "@/components/status-callout"
import type { StatusTone } from "@/components/status-badge"
import { cn } from "@/lib/utils"

const DOT_CLASSES: Record<Exclude<StatusTone, "danger">, string> = {
  warning: "bg-warning",
  info: "bg-info",
  success: "bg-success",
  neutral: "bg-muted-foreground",
}

/** Shared strip for pending approvals, reversal requests, and rejection notices. */
export function RecordApprovalBanner({
  tone = "warning",
  icon,
  title,
  description,
  meta,
  actions,
  href,
  linkLabel = "View in Approvals",
  footer,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  tone?: StatusTone
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  href?: string
  linkLabel?: string
  footer?: React.ReactNode
}) {
  const inner = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {icon ? (
            <span className="mt-0.5 shrink-0">{icon}</span>
          ) : tone !== "danger" ? (
            <span
              className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT_CLASSES[tone])}
              aria-hidden
            />
          ) : null}
          <div className="min-w-0 space-y-1">
            <div className="text-sm leading-snug">{title}</div>
            {description ? (
              <div className="text-xs text-muted-foreground">{description}</div>
            ) : null}
            {meta ? (
              <div className="text-xs text-muted-foreground">{meta}</div>
            ) : null}
          </div>
        </div>
        {actions || href ? (
          <div className="flex flex-wrap items-center gap-2">
            {actions}
            {href ? (
              <Link
                href={href}
                className="shrink-0 text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                {linkLabel}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
      {footer}
    </>
  )

  if (tone === "danger") {
    return (
      <StatusCallout tone="danger" className={cn("grid gap-2.5 p-3.5", className)} {...props}>
        {inner}
      </StatusCallout>
    )
  }

  return (
    <div
      role="status"
      className={cn(
        "grid gap-2.5 rounded-lg border border-border bg-card/80 px-3.5 py-2.5 text-sm",
        className
      )}
      {...props}
    >
      {inner}
    </div>
  )
}
