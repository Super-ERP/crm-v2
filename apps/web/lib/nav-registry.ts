import {
  LayoutDashboardIcon,
  TargetIcon,
  Building2Icon,
  UsersIcon,
  BriefcaseIcon,
  FilterIcon,
  FileTextIcon,
  PackageIcon,
  CreditCardIcon,
  HashIcon,
  FolderKanbanIcon,
  ReceiptIcon,
  StampIcon,
  ShoppingCartIcon,
  ArrowLeftRightIcon,
  TrendingUpIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  BookOpenIcon,
  WalletIcon,
} from "lucide-react"
import type { ComponentType } from "react"
import { APPROVALS_NAV_PERMISSIONS } from "@/lib/approvals-nav"
import type { ModuleId } from "@/lib/module-registry"
import { PERMISSIONS } from "@/lib/permissions"

export type NavItem = {
  title: string
  url: string
  icon: ComponentType<{ className?: string }>
  tile: string
  permission?: string
  anyPermission?: string[]
  superadminOnly?: boolean
  module?: ModuleId
  external?: boolean
  /** Always visible to signed-in members (e.g. Settings -> Security). */
  alwaysShow?: boolean
  /** Alternate URL when the user lacks `permission` (e.g. personal security settings). */
  fallbackUrl?: string
}

export type NavSection = { label: string | null; items: NavItem[] }

/** Single source of truth for Sidebar navigation and the ⌘K command palette. */
export const NAV_REGISTRY: NavSection[] = [
  {
    label: null,
    items: [
      { title: "Dashboard", url: "/dashboard", icon: LayoutDashboardIcon, tile: "bg-blue-500" },
    ],
  },
  {
    label: "CRM",
    items: [
      { title: "Leads", url: "/leads", icon: TargetIcon, tile: "bg-teal-500", permission: PERMISSIONS.LEAD_VIEW },
      { title: "Accounts", url: "/accounts", icon: Building2Icon, tile: "bg-orange-500", permission: PERMISSIONS.ACCOUNT_VIEW },
      { title: "Contacts", url: "/persons", icon: UsersIcon, tile: "bg-violet-500", permission: PERMISSIONS.PERSON_VIEW },
    ],
  },
  {
    label: "Sales",
    items: [
      { title: "Opportunities", url: "/opportunities", icon: BriefcaseIcon, tile: "bg-amber-600", permission: PERMISSIONS.OPPORTUNITY_VIEW },
      { title: "Funnel", url: "/funnel", icon: FilterIcon, tile: "bg-amber-500", permission: PERMISSIONS.OPPORTUNITY_VIEW },
      { title: "Quotations", url: "/quotations", icon: FileTextIcon, tile: "bg-green-600", permission: PERMISSIONS.QUOTATION_VIEW },
      { title: "Products", url: "/products", icon: PackageIcon, tile: "bg-sky-500", permission: PERMISSIONS.PRODUCT_VIEW },
      { title: "Payment Milestones", url: "/payment-milestones", icon: CreditCardIcon, tile: "bg-yellow-600", permission: PERMISSIONS.PAYMENT_MILESTONE_VIEW },
      { title: "Project Codes", url: "/project-codes", icon: HashIcon, tile: "bg-indigo-500", permission: PERMISSIONS.OPPORTUNITY_VIEW },
      { title: "Projects", url: "/projects", icon: FolderKanbanIcon, tile: "bg-indigo-500", permission: PERMISSIONS.PROJECT_VIEW, module: "projects" },
      { title: "Sales Orders", url: "/sales-orders", icon: ReceiptIcon, tile: "bg-pink-600", permission: PERMISSIONS.SALES_ORDER_VIEW, module: "salesOrders" },
      { title: "Approvals", url: "/approvals", icon: StampIcon, tile: "bg-rose-500", anyPermission: APPROVALS_NAV_PERMISSIONS },
    ],
  },
  {
    label: "Finance",
    items: [
      { title: "Billing", url: "/billing", icon: WalletIcon, tile: "bg-emerald-600", permission: PERMISSIONS.FINANCE_VIEW, module: "finance" },
      { title: "Purchasing", url: "/purchasing", icon: ShoppingCartIcon, tile: "bg-yellow-600", permission: PERMISSIONS.FINANCE_VIEW, module: "finance" },
      { title: "Intercompany", url: "/intercompany", icon: ArrowLeftRightIcon, tile: "bg-cyan-600", permission: PERMISSIONS.INTERCOMPANY_VIEW, module: "finance" },
    ],
  },
  {
    label: "Insights",
    items: [
      { title: "Forecast", url: "/forecast", icon: TrendingUpIcon, tile: "bg-emerald-500", permission: PERMISSIONS.FORECAST_VIEW, module: "forecast" },
      { title: "Audit", url: "/audit", icon: ScrollTextIcon, tile: "bg-slate-500", permission: PERMISSIONS.AUDIT_VIEW, module: "audit" },
    ],
  },
  {
    label: "Admin",
    items: [
      { title: "Team & roles", url: "/team", icon: ShieldCheckIcon, tile: "bg-cyan-600", permission: PERMISSIONS.TENANT_MANAGE_USERS },
      {
        title: "Settings",
        url: "/settings/general",
        fallbackUrl: "/settings/security",
        alwaysShow: true,
        icon: Settings2Icon,
        tile: "bg-gray-500",
        permission: PERMISSIONS.TENANT_SETTINGS,
      },
      { title: "Platform Admin", url: "/admin", icon: SlidersHorizontalIcon, tile: "bg-indigo-600", superadminOnly: true },
    ],
  },
  {
    label: "Resources",
    items: [
      { title: "Documentation", url: "https://q-app-docs.vercel.app", icon: BookOpenIcon, tile: "bg-blue-600", module: "documentation", external: true },
    ],
  },
]

export function resolveNavUrl(item: NavItem, perms: Set<string>, isSuperadmin: boolean): string {
  if (!item.fallbackUrl || !item.permission) return item.url
  return isSuperadmin || perms.has(item.permission) ? item.url : item.fallbackUrl
}

export function isNavItemVisible(
  item: NavItem,
  perms: Set<string>,
  isSuperadmin: boolean,
  modules: Partial<Record<ModuleId, boolean>>
): boolean {
  if (item.superadminOnly && !isSuperadmin) return false
  if (item.module && !modules[item.module]) return false
  if (item.alwaysShow) return true
  if (item.permission && !isSuperadmin && !perms.has(item.permission)) return false
  if (item.anyPermission && !isSuperadmin && !item.anyPermission.some((p) => perms.has(p))) return false
  return true
}

export function getVisibleNavSections(
  perms: Set<string>,
  isSuperadmin: boolean,
  modules: Partial<Record<ModuleId, boolean>>
): Array<{ label: string | null; items: Array<NavItem & { resolvedUrl: string }> }> {
  return NAV_REGISTRY.map((section) => ({
    label: section.label,
    items: section.items
      .filter((item) => isNavItemVisible(item, perms, isSuperadmin, modules))
      .map((item) => ({ ...item, resolvedUrl: resolveNavUrl(item, perms, isSuperadmin) })),
  })).filter((section) => section.items.length > 0)
}
