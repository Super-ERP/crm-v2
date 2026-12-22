import * as React from "react"
import Link from "next/link"

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"

export type Crumb = { label: string; href?: string }

const DASHBOARD_ROOT: Crumb = { label: "Dashboard", href: "/dashboard" }

/** Compact in-page title and breadcrumb bar. Global chrome lives in <AppTopBar />. */
export function SiteHeader({
  title,
  breadcrumbs,
}: {
  title: string
  breadcrumbs?: Crumb[]
}) {
  const crumbs =
    breadcrumbs && breadcrumbs.length
      ? breadcrumbs[0]?.href === DASHBOARD_ROOT.href
        ? breadcrumbs
        : [DASHBOARD_ROOT, ...breadcrumbs]
      : breadcrumbs

  return (
    <div data-site-header className="flex min-w-0 items-center gap-2 border-b px-4 py-3 lg:px-6">
      {crumbs && crumbs.length ? (
        <>
          <h1 className="sr-only">{title}</h1>
          <Breadcrumb className="min-w-0 flex-1">
            <BreadcrumbList>
              {crumbs.map((c, i) => (
                <React.Fragment key={`${c.label}-${i}`}>
                  <BreadcrumbItem>
                    {c.href && i < crumbs.length - 1 ? (
                      <BreadcrumbLink render={<Link href={c.href} />}>
                        {c.label}
                      </BreadcrumbLink>
                    ) : (
                      <BreadcrumbPage>{c.label}</BreadcrumbPage>
                    )}
                  </BreadcrumbItem>
                  {i < crumbs.length - 1 ? <BreadcrumbSeparator /> : null}
                </React.Fragment>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
        </>
      ) : (
        <h1 className="min-w-0 flex-1 font-heading text-lg font-semibold tracking-tight break-words">
          {title}
        </h1>
      )}
    </div>
  )
}
