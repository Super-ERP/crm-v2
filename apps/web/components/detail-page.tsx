"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsTrigger } from "@/components/ui/tabs"
import {
  ObjectTile,
  RelatedQuickLinks,
  type ObjectKind,
  type QuickLink,
} from "@/components/object-tile"
import type { ActionResult } from "@/lib/action-result"
import { cn } from "@/lib/utils"
import { useInlineSave } from "@/hooks/use-inline-save"

/**
 * Shared building blocks for the Salesforce-style record detail template
 * (sticky highlights column on the left, tabbed related lists on the right).
 * Every *-detail-body composes these instead of hand-copying the shell.
 */

/** Sticky left column of a record detail page. */
export function DetailAside({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "grid h-fit gap-4 lg:sticky lg:top-4 lg:self-start",
        className
      )}
    >
      {children}
    </div>
  )
}

/** ObjectTile header of the highlights card ("Account / Details"). */
export function DetailCardHeader({
  kind,
  eyebrow,
  title = "Details",
  actions,
}: {
  kind: ObjectKind
  eyebrow: string
  title?: string
  actions?: React.ReactNode
}) {
  return (
    <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <ObjectTile kind={kind} />
      <div className="grid min-w-0">
        <span className="text-xs text-muted-foreground">{eyebrow}</span>
        <CardTitle className="text-base">{title}</CardTitle>
      </div>
      </div>
      {actions ? <span className="contents">{actions}</span> : null}
    </CardHeader>
  )
}

/** "Related" quick-links card for the left column. */
export function RelatedCard({ items }: { items: QuickLink[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Related</CardTitle>
      </CardHeader>
      <CardContent>
        <RelatedQuickLinks items={items} />
      </CardContent>
    </Card>
  )
}

/** The Card>CardContent>Tabs shell of the right column (no grid placement). */
export function TabsCard({
  value,
  onValueChange,
  children,
}: {
  value: string
  onValueChange: (value: string) => void
  children: React.ReactNode
}) {
  return (
    <Card className="gap-0 py-0">
      <CardContent className="min-h-[26rem] p-0">
        <Tabs
          value={value}
          onValueChange={onValueChange}
          className={cn(
            "gap-0",
            // Flush underline tab header along the top edge of every record card
            "[&>[data-slot=tabs-list]]:w-full [&>[data-slot=tabs-list]]:gap-1 [&>[data-slot=tabs-list]]:rounded-none [&>[data-slot=tabs-list]]:border-b [&>[data-slot=tabs-list]]:bg-transparent [&>[data-slot=tabs-list]]:px-4 [&>[data-slot=tabs-list]]:py-0",
            "[&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:h-auto [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:rounded-none [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-0 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-b-2 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:border-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:bg-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:px-3 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:py-3 [&>[data-slot=tabs-list]_[data-slot=tabs-trigger]]:shadow-none",
            "[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:border-primary [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:bg-transparent [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:text-foreground [&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:shadow-none",
            "dark:[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:border-primary dark:[&>[data-slot=tabs-list]_[data-slot=tabs-trigger][data-active]]:bg-transparent",
            // Consistent panel padding directly below the tab underline (overrides legacy mt-4)
            "[&>[data-slot=tabs-content]]:mt-0 [&>[data-slot=tabs-content]]:p-4 sm:[&>[data-slot=tabs-content]]:p-5"
          )}
        >
          {children}
        </Tabs>
      </CardContent>
    </Card>
  )
}

/** TabsCard placed as the standard two-thirds right column. */
export function DetailTabs(props: React.ComponentProps<typeof TabsCard>) {
  return (
    <div className="min-w-0 lg:col-span-2">
      <TabsCard {...props} />
    </div>
  )
}

/** Tab trigger with the standard count badge (badge omitted when no count). */
export function CountTab({
  value,
  count,
  children,
}: {
  value: string
  count?: number
  children: React.ReactNode
}) {
  return (
    <TabsTrigger value={value}>
      {children}
      {count != null ? (
        <Badge
          variant="secondary"
          className="ml-1.5 h-5 min-w-5 rounded-full px-1.5 text-[11px] tabular-nums"
        >
          {count}
        </Badge>
      ) : null}
    </TabsTrigger>
  )
}

/** One label/value row in the highlights card. Default is stacked
 *  (small label above value); `inline` renders the 9rem two-column shape.
 *  min-w-0 lets inline editors (combobox + cancel) shrink instead of
 *  overflowing the neighboring column. */
export function FieldRow({
  label,
  inline,
  required,
  className,
  children,
}: {
  label: string
  inline?: boolean
  /** Shows the red required marker, matching FormLabel `required`. */
  required?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)] items-start gap-x-4 gap-y-1",
        "max-sm:grid-cols-1 max-sm:gap-1",
        inline && "grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)]",
        className
      )}
    >
      <span className="text-sm leading-5 text-muted-foreground">
        {label}
        {required ? <span aria-hidden="true" className="text-destructive"> *</span> : null}
      </span>
      <span className="min-w-0 text-sm leading-5 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}

/** Titled group of FieldRows ("Account Information", "Address Information"). */
export function FieldSection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="grid gap-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

/** Inline-edit save handler: run the update action, toast on failure
 *  (with the permission-denial contact), refresh on success. */
export function useSaveField<TPatch>(
  action: (patch: TPatch) => Promise<ActionResult<unknown>>
) {
  const router = useRouter()
  const { save } = useInlineSave(action, { onSuccess: () => router.refresh() })
  return async (patch: TPatch) => {
    await save(patch)
  }
}
