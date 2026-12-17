/**
 * Centralized environment access. Never throws at import time (so `next build`
 * and drizzle-kit don't crash); missing secrets surface at runtime use.
 */
const DEV_DB = "postgres://postgres:postgres@localhost:5432/crm"

function read(name: string, fallback = ""): string {
  return process.env[name] ?? fallback
}

export const env = {
  /** App connection — in production this is the RLS-enforced `crm_app` role. */
  DATABASE_URL: read("DATABASE_URL", DEV_DB),
  /** Privileged connection for migrations + seed (superuser, bypasses RLS). */
  DATABASE_ADMIN_URL:
    process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL ?? DEV_DB,

  BETTER_AUTH_SECRET: read("BETTER_AUTH_SECRET", "dev-secret-change-me-please"),
  BETTER_AUTH_URL: read("BETTER_AUTH_URL", "http://localhost:3000"),
  APP_URL: process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000",

  // Platform master (the single account allowed to administer organizations,
  // feature modules, seat limits, and service access via /admin).
  PLATFORM_MASTER_EMAIL: read("PLATFORM_MASTER_EMAIL"),

  // Runtime environment metadata & release ceiling toggle.
  DEPLOYMENT_ENV: read(
    "DEPLOYMENT_ENV",
    process.env.NODE_ENV === "production" ? "production" : "development"
  ),
  ALLOW_UNRELEASED_MODULES: process.env.ALLOW_UNRELEASED_MODULES === "true",
  RELEASE_TAG: read("RELEASE_TAG"),
  SOURCE_COMMIT_SHA: read("SOURCE_COMMIT_SHA"),

  // Microsoft Entra (single-tenant app registration)
  MICROSOFT_CLIENT_ID: read("MICROSOFT_CLIENT_ID"),
  MICROSOFT_CLIENT_SECRET: read("MICROSOFT_CLIENT_SECRET"),
  MICROSOFT_TENANT_ID: read("MICROSOFT_TENANT_ID"),

  // Server-only GitHub Issues token. Never expose this through NEXT_PUBLIC_*.
  GITHUB_ISSUES_TOKEN: read("GITHUB_ISSUES_TOKEN"),

  // Server-only transactional email configuration (Resend API or SMTP fallback; optional).
  EMAIL_ENABLED: read("EMAIL_ENABLED", "false"),
  EMAIL_PROVIDER: read("EMAIL_PROVIDER", "auto"),
  RESEND_API_KEY: read("RESEND_API_KEY"),
  SMTP_HOST: read("SMTP_HOST"),
  SMTP_PORT: read("SMTP_PORT", "587"),
  SMTP_SECURE: read("SMTP_SECURE", "false"),
  SMTP_USER: read("SMTP_USER"),
  SMTP_PASS: read("SMTP_PASS"),
  EMAIL_FROM: read("EMAIL_FROM"),

  // File storage & sidecar services
  STORAGE_DRIVER: (process.env.STORAGE_DRIVER ?? "local") as "local" | "s3",
  STORAGE_LOCAL_DIR: process.env.STORAGE_LOCAL_DIR ?? "./var/uploads",
  BACKUP_DIR: read("BACKUP_DIR", ""),
  GOTENBERG_URL: read("GOTENBERG_URL", "http://gotenberg:3000"),
  DOCKER_PROXY_URL: read("DOCKER_PROXY_URL", ""),
  COMPOSE_PROJECT_NAME: read("COMPOSE_PROJECT_NAME", ""),

  NODE_ENV: process.env.NODE_ENV ?? "development",
}

export const isProd = env.NODE_ENV === "production"
export const microsoftConfigured = Boolean(
  env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET
)
