import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url))

const deploymentEnvironment: Record<string, string> = {
  COMPOSE_PROJECT_NAME: "crm-compose-test",
  STORAGE_ID: "storage-compose-test",
  DB_NAME: "crm",
  RELEASE_TAG: "v1.2.3",
  SOURCE_COMMIT_SHA: "a".repeat(40),
  WEB_IMAGE: `ghcr.io/super-erp/crm-web@sha256:${"0".repeat(64)}`,
  MIGRATOR_IMAGE: `ghcr.io/super-erp/crm-migrator@sha256:${"1".repeat(64)}`,
  BACKUP_IMAGE: `ghcr.io/super-erp/crm-backup@sha256:${"2".repeat(64)}`,
  POSTGRES_IMAGE: `docker.io/library/postgres@sha256:${"3".repeat(64)}`,
  CADDY_IMAGE: `docker.io/library/caddy@sha256:${"4".repeat(64)}`,
  POSTGRES_PASSWORD: "compose-test-postgres:@/?#[]",
  CRM_APP_PASSWORD: "compose-test-app:@/?#[]",
  DATABASE_ADMIN_URL:
    "postgres://postgres:compose-test-postgres%3A%40%2F%3F%23%5B%5D@db:5432/crm",
  MIGRATOR_DATABASE_URL:
    "postgres://postgres:compose-test-postgres%3A%40%2F%3F%23%5B%5D@db:5432/crm",
  APP_DATABASE_URL:
    "postgres://crm_app:compose-test-app%3A%40%2F%3F%23%5B%5D@db:5432/crm",
  BETTER_AUTH_SECRET: "compose-test-auth-secret-with-at-least-32-bytes",
  BETTER_AUTH_URL: "https://crm.example.invalid",
  APP_URL: "https://crm.example.invalid",
  PLATFORM_MASTER_EMAIL: "owner@example.invalid",
  PLATFORM_MASTER_PASSWORD: "compose-test-owner-password",
  DEPLOYMENT_ENV: "production",
  ALLOW_UNRELEASED_MODULES: "false",
  EMAIL_ENABLED: "false",
  EMAIL_PROVIDER: "auto",
}

type ComposeConfig = {
  services: {
    migrate: { environment: Record<string, string> }
    web: {
      environment: Record<string, string>
      networks?: Record<string, unknown>
      volumes?: Array<string | { type?: string; source?: string; target?: string; read_only?: boolean }>
    }
    backup: {
      volumes?: Array<string | { type?: string; source?: string; target?: string; read_only?: boolean }>
    }
    "docker-proxy": {
      image: string
      environment: Record<string, string>
      networks?: Record<string, unknown>
    }
  }
  networks: Record<string, { internal?: boolean }>
  volumes: Record<string, unknown>
}

let cachedDefaultConfig: ComposeConfig | undefined

function composeConfig(overrides: Record<string, string | undefined> = {}): ComposeConfig {
  if (Object.keys(overrides).length === 0 && cachedDefaultConfig) return cachedDefaultConfig
  const env: NodeJS.ProcessEnv = { ...process.env, ...deploymentEnvironment }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  const config = JSON.parse(
    execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        "--file",
        "deploy/client/compose.yaml",
        "--profile",
        "deploy",
        "config",
        "--format",
        "json",
      ],
      { cwd: repositoryRoot, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
  ) as ComposeConfig
  if (Object.keys(overrides).length === 0) cachedDefaultConfig = config
  return config
}

describe("production Compose configuration", { timeout: 15_000 }, () => {
  it("passes reserved-character-safe derived database URLs through unchanged", () => {
    const config = composeConfig()
    expect(config.services.migrate.environment.DATABASE_ADMIN_URL).toBe(
      deploymentEnvironment.DATABASE_ADMIN_URL
    )
    expect(config.services.web.environment.DATABASE_URL).toBe(
      deploymentEnvironment.APP_DATABASE_URL
    )
  })

  it("removes retired agent service/secrets and preserves Cycle 1 email + local platform config", () => {
    const config = composeConfig()
    expect(config.services).not.toHaveProperty("agent")
    expect(config.networks).not.toHaveProperty("agent-web")
    expect(config.networks).not.toHaveProperty("agent-egress")
    expect(config.volumes).not.toHaveProperty("agent-state")

    expect(config.services.web.environment).toMatchObject({
      TZ: "Asia/Kuala_Lumpur",
      BACKUP_DIR: "/backups",
      PLATFORM_MASTER_EMAIL: deploymentEnvironment.PLATFORM_MASTER_EMAIL,
      DEPLOYMENT_ENV: "production",
      ALLOW_UNRELEASED_MODULES: "false",
      RELEASE_TAG: deploymentEnvironment.RELEASE_TAG,
      SOURCE_COMMIT_SHA: deploymentEnvironment.SOURCE_COMMIT_SHA,
      EMAIL_ENABLED: "false",
      EMAIL_PROVIDER: "auto",
    })
    const webTargets = (config.services.web.volumes ?? []).map((v) =>
      typeof v === "string" ? v : `${v.source ?? ""}:${v.target ?? ""}`
    )
    expect(webTargets).toContain("appfiles:/data/uploads")
    expect(webTargets).toContain("backups:/backups")
    expect(config.services.web.environment.DOCKER_PROXY_URL).toBe(
      "http://docker-proxy:2375"
    )
    expect(config.services["docker-proxy"].environment).toMatchObject({
      CONTAINERS: "1",
      INFO: "1",
      PING: "1",
      POST: "1",
      ALLOW_START: "1",
      ALLOW_RESTARTS: "1",
      ALLOW_STOP: "0",
      EXEC: "0",
    })
    expect(config.networks).toHaveProperty("docker-ops")
    expect(config.networks["docker-ops"]?.internal).toBe(true)
    const backupUploadsVol = (config.services.backup.volumes ?? []).find((v) =>
      typeof v === "string" ? v.startsWith("appfiles:/data/uploads") : v.source === "appfiles" && v.target === "/data/uploads"
    )
    expect(backupUploadsVol).toBeTruthy()
    if (typeof backupUploadsVol === "object" && backupUploadsVol) {
      expect(backupUploadsVol.read_only).not.toBe(true)
    }
    if (typeof backupUploadsVol === "string") {
      expect(backupUploadsVol).not.toContain(":ro")
    }
    for (const removed of [
      "DEPLOYMENT_ID",
      "AGENT_WEB_SECRET",
      "VENDOR_ENTITLEMENT_TRUST_SET",
      "APPLICATION_VERSION",
      "MIGRATION_VERSION",
    ]) {
      expect(config.services.web.environment).not.toHaveProperty(removed)
    }
  })

  it.each([
    "PLATFORM_MASTER_EMAIL",
    "RELEASE_TAG",
    "SOURCE_COMMIT_SHA",
    "DATABASE_ADMIN_URL",
    "MIGRATOR_DATABASE_URL",
    "APP_DATABASE_URL",
  ])("refuses to render production Compose without %s", (key) => {
    expect(() => composeConfig({ [key]: undefined })).toThrow()
  })
})
