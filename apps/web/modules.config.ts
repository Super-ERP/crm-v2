/**
 * Build-composition and release-stage ceiling.
 *
 * `MODULE_CONFIG` keeps all seven optional modules compiled into the standard
 * image so the exact same immutable artifact promotes from staging to
 * production.
 *
 * `MODULE_RELEASE_STAGE` enforces which modules are releasable in production:
 * - `"released"` modules can be toggled on/off in the Platform Admin Panel in
 *   every environment (including production).
 * - `"unreleased"` modules are strictly locked OFF in production (even for the
 *   Platform Master) and may only be enabled in local development or staging
 *   (`ALLOW_UNRELEASED_MODULES=true` with `DEPLOYMENT_ENV !== "production"`).
 *
 * This file is PURE — no imports, no side effects — so it is safe to import
 * from client components, server components, server actions, next-free
 * services, and DB seed scripts alike.
 */
export const MODULE_CONFIG = {
  /** Delivery projects (Release 3). Payment Milestones is a core feature and
   *  is NOT gated by this flag — it lives directly under a Funnel and has no
   *  Project dependency (see components/app-sidebar.tsx). */
  projects: true,
  /** Sales orders: accepted-quote -> SO, per-tenant numbering, approval (Release 2). */
  salesOrders: true,
  /** Billing + Purchasing (O2C/P2P finance_docs) + intercompany billing (Release 6). */
  finance: true,
  /** Probability-weighted billing forecast + executive reporting (Release 4). */
  forecast: true,
  /** Audit trail & compliance-log VIEWER (the log is always recorded; this only
   *  gates the /audit reporting surface). Deferred in the Core Edition. */
  audit: true,
  /** Advanced roles: custom roles, the granular per-module permission matrix
   *  editor, and seniority-tier editing. OFF = fixed preset roles + basic role
   *  assignment + simple reporting line (the permission ENGINE always runs). */
  advancedRoles: true,
  /** External Q-App documentation link. */
  documentation: true,
} as const

export type ModuleReleaseStage = "released" | "unreleased"

export const MODULE_RELEASE_STAGE: Record<keyof typeof MODULE_CONFIG, ModuleReleaseStage> = {
  projects: "unreleased",
  salesOrders: "unreleased",
  finance: "unreleased",
  forecast: "unreleased",
  audit: "unreleased",
  advancedRoles: "released",
  documentation: "released",
}
