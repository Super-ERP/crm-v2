import { CRM_TERMS } from "@/lib/crm-terminology"
import type { ModuleId } from "@/lib/module-registry"
import { PERMISSIONS } from "@/lib/permissions"

export type SettingsNavItem = {
  label: string
  href: string
  permission?: string
  module?: ModuleId
  hideForSuperadmin?: boolean
}

/** A labelled group of {@link SettingsNavItem}s, rendered as a header + items. */
export type SettingsNavGroup = {
  label: string
  items: SettingsNavItem[]
}

/**
 * Grouped settings sub-nav. Pure + server-importable (no client imports) so the
 * layout can read it too. Invoicing remains finance-gated in-page; quotation
 * defaults live in Documents so CRM tenants have a non-finance route.
 */
export const SETTINGS_NAV: SettingsNavGroup[] = [
  {
    label: "Workspace",
    items: [
      {
        label: "General",
        href: "/settings/general",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Security",
        href: "/settings/security",
      },
      {
        label: "Email",
        href: "/settings/email",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Documents",
        href: "/settings/documents",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "API Keys",
        href: "/settings/access",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Workspace Access",
        href: "/settings/subscription",
        hideForSuperadmin: true,
      },
    ],
  },
  {
    label: "Billing & Tax",
    items: [
      {
        label: "Invoicing",
        href: "/settings/billing/invoicing",
        permission: PERMISSIONS.FINANCE_MANAGE,
        module: "finance",
      },
      {
        label: "Numbering",
        href: "/settings/billing/numbering",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Tax",
        href: "/settings/billing/tax",
        permission: PERMISSIONS.TAX_VIEW,
      },
      {
        label: "Won backfill",
        href: "/settings/billing/acceptance-backfill",
        permission: PERMISSIONS.QUOTATION_ACCEPTANCE_BACKFILL,
      },
    ],
  },
  {
    label: "Taxonomy",
    items: [
      {
        label: "Industries",
        href: "/settings/taxonomy/industries",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Project Natures",
        href: "/settings/taxonomy/project-natures",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: CRM_TERMS.productCategories,
        href: "/settings/taxonomy/product-codes",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      {
        label: "Funnel Stages",
        href: "/settings/taxonomy/funnel-stages",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
    ],
  },
]
