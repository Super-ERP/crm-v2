"use client"

import * as React from "react"
import Link from "next/link"
import {
  HashIcon,
  TargetIcon,
  Building2Icon,
  UsersIcon,
  BriefcaseIcon,
  FilterIcon,
  FileTextIcon,
  PackageIcon,
  FolderKanbanIcon,
  ReceiptIcon,
  CreditCardIcon,
  PaperclipIcon,
  ChevronRightIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"

/** The CRM objects that get a Salesforce-style coloured tile. Colours match the
 *  sidebar nav so an object reads the same everywhere it appears. */
export type ObjectKind =
  | "lead"
  | "account"
  | "contact"
  | "opportunity"
  | "funnel"
  | "quotation"
  | "product"
  | "projectCode"
  | "project"
  | "salesOrder"
  | "milestone"
  | "document"

export const OBJECT_TILES: Record<
  ObjectKind,
  {
    label: string
    color: string
    tint: string
    Icon: React.ComponentType<{ className?: string }>
  }
> = {
  lead: {
    label: "Lead",
    color: "bg-cyan-600",
    tint: "bg-cyan-500/15 text-cyan-600 ring-cyan-500/25 dark:text-cyan-400",
    Icon: TargetIcon,
  },
  account: {
    label: "Account",
    color: "bg-orange-500",
    tint: "bg-orange-500/15 text-orange-600 ring-orange-500/25 dark:text-orange-400",
    Icon: Building2Icon,
  },
  contact: {
    label: "Contact",
    color: "bg-violet-600",
    tint: "bg-violet-500/15 text-violet-600 ring-violet-500/25 dark:text-violet-400",
    Icon: UsersIcon,
  },
  opportunity: {
    label: "Opportunity",
    color: "bg-blue-600",
    tint: "bg-blue-500/15 text-blue-600 ring-blue-500/25 dark:text-blue-400",
    Icon: BriefcaseIcon,
  },
  funnel: {
    label: "Funnel",
    color: "bg-rose-500",
    tint: "bg-rose-500/15 text-rose-600 ring-rose-500/25 dark:text-rose-400",
    Icon: FilterIcon,
  },
  quotation: {
    label: "Quotation",
    color: "bg-emerald-600",
    tint: "bg-emerald-500/15 text-emerald-600 ring-emerald-500/25 dark:text-emerald-400",
    Icon: FileTextIcon,
  },
  product: {
    label: "Product",
    color: "bg-sky-500",
    tint: "bg-sky-500/15 text-sky-600 ring-sky-500/25 dark:text-sky-400",
    Icon: PackageIcon,
  },
  projectCode: {
    label: "Project code",
    color: "bg-indigo-500",
    tint: "bg-indigo-500/15 text-indigo-600 ring-indigo-500/25 dark:text-indigo-400",
    Icon: HashIcon,
  },
  project: {
    label: "Project",
    color: "bg-indigo-600",
    tint: "bg-indigo-500/15 text-indigo-600 ring-indigo-500/25 dark:text-indigo-400",
    Icon: FolderKanbanIcon,
  },
  salesOrder: {
    label: "Sales order",
    color: "bg-pink-600",
    tint: "bg-pink-500/15 text-pink-600 ring-pink-500/25 dark:text-pink-400",
    Icon: ReceiptIcon,
  },
  milestone: {
    label: "Payment milestone",
    color: "bg-teal-600",
    tint: "bg-teal-500/15 text-teal-600 ring-teal-500/25 dark:text-teal-400",
    Icon: CreditCardIcon,
  },
  document: {
    label: "Document",
    color: "bg-slate-500",
    tint: "bg-slate-500/15 text-slate-600 ring-slate-500/25 dark:text-slate-400",
    Icon: PaperclipIcon,
  },
}

/** Salesforce-style object glyph: solid white-on-colour or calm tinted tile. */
export function ObjectTile({
  kind,
  variant = "solid",
  className,
  iconClassName,
}: {
  kind: ObjectKind
  variant?: "solid" | "tinted"
  className?: string
  iconClassName?: string
}) {
  const t = OBJECT_TILES[kind]
  const Icon = t.Icon
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-[6px]",
        variant === "tinted"
          ? cn("ring-1 ring-inset", t.tint)
          : cn("text-white", t.color),
        className
      )}
      aria-hidden
    >
      <Icon className={cn("size-5", iconClassName)} />
    </span>
  )
}

export type QuickLink = {
  kind: ObjectKind
  label: string
  /** Optional secondary role caption (e.g. "Funnel", "Opportunity", "Account"). */
  meta?: string
  /** Count badge shown after the label (omit for a plain record link). */
  count?: number
  /** Navigate to a record. Takes precedence over onSelect. */
  href?: string
  /** Switch to the matching tab (these mirror the right-hand related lists). */
  onSelect?: () => void
}

/** Clean single-column "Related" quick-links list with tinted object icons. */
export function RelatedQuickLinks({ items }: { items: QuickLink[] }) {
  return (
    <div data-related-quick-links className="-mx-2 grid gap-1">
      {items.map((it) => {
        const inner = (
          <>
            <ObjectTile
              kind={it.kind}
              variant="tinted"
              className="size-7 rounded-md"
              iconClassName="size-4"
            />
            {it.meta ? (
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground transition-colors group-hover:text-primary">
                  {it.label}
                </div>
                <div className="truncate text-[11px] leading-tight text-muted-foreground">
                  {it.meta}
                </div>
              </div>
            ) : (
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground transition-colors group-hover:text-primary">
                {it.label}
              </span>
            )}
            {it.count != null ? (
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                {it.count}
              </span>
            ) : it.href ? (
              <ChevronRightIcon
                className="size-3.5 shrink-0 text-muted-foreground/45 transition-transform group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                aria-hidden
              />
            ) : null}
          </>
        )
        const key = `${it.kind}:${it.href ?? it.label}`
        const title = it.meta ? `${it.meta}: ${it.label}` : it.label
        const className =
          "group flex min-w-0 items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
        return it.href ? (
          <Link key={key} href={it.href} title={title} className={className}>
            {inner}
          </Link>
        ) : (
          <button
            key={key}
            type="button"
            title={title}
            onClick={it.onSelect}
            className={className}
          >
            {inner}
          </button>
        )
      })}
    </div>
  )
}
