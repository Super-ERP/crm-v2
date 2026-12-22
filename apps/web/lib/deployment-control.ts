import "server-only"

import { sql } from "drizzle-orm"
import { z } from "zod"

import { db } from "@/db"
import {
  COMPILED_MODULE_MAP,
  MODULE_IDS,
  MODULES,
  getAllowedModuleMap,
  isDependencyClosed,
  type ModuleId,
} from "@/lib/module-registry"

export type ServiceMode = "active" | "read_only" | "maintenance"

export const ServiceModeSchema = z.enum(["active", "read_only", "maintenance"])
export const ModuleIdSchema = z.enum(MODULE_IDS)

export type DeploymentSettings = {
  serviceMode: ServiceMode
  maintenanceMessage: string | null
  seatLimit: number | null
  moduleIds: ModuleId[]
  revision: number
  updatedBy: string | null
  updatedAt: Date
}

export type DeploymentAccess = {
  mode: ServiceMode
  reason: string
  maintenanceMessage: string | null
  writeAllowed: boolean
  seatLimit: number | null
  moduleIds: ModuleId[]
  revision: number | null
}

export type UpdateDeploymentSettingsInput = {
  actorUserId: string
  serviceMode: ServiceMode
  maintenanceMessage: string | null
  seatLimit: number | null
  moduleIds: ModuleId[]
  expectedRevision: number
}

export interface DeploymentControlPersistence {
  getSettings(): Promise<DeploymentSettings | null>
  updateSettings(input: UpdateDeploymentSettingsInput): Promise<DeploymentSettings>
}

export function canAllowUnreleasedModules(): boolean {
  const nodeEnv = process.env.NODE_ENV ?? "development"
  if (nodeEnv !== "production") return true
  if ((process.env.DEPLOYMENT_ENV ?? "production") === "production") return false
  return process.env.ALLOW_UNRELEASED_MODULES === "true"
}

function normalizeMessage(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

const UpdateSettingsInputSchema = z.object({
  actorUserId: z.string().min(1),
  serviceMode: ServiceModeSchema,
  maintenanceMessage: z
    .string()
    .nullable()
    .transform((value) => normalizeMessage(value))
    .refine((value) => value === null || value.length <= 500, {
      message: "Maintenance message must be 500 characters or fewer.",
    }),
  seatLimit: z
    .number()
    .int()
    .min(1)
    .max(100_000)
    .nullable(),
  moduleIds: z
    .array(ModuleIdSchema)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Module list must not contain duplicates.",
    }),
  expectedRevision: z.number().int().min(1),
})

function accessReason(mode: ServiceMode, message: string | null): string {
  if (mode === "active") return "Service is active"
  if (mode === "maintenance") {
    return message ?? "Workspace is currently in maintenance mode."
  }
  return message ?? "Workspace is currently in read-only mode."
}

function unavailable(reason: string): DeploymentAccess {
  return {
    mode: "read_only",
    reason,
    maintenanceMessage: null,
    writeAllowed: false,
    seatLimit: 0,
    moduleIds: [],
    revision: null,
  }
}

export function createDeploymentControlService(input: {
  persistence: DeploymentControlPersistence
  allowUnreleased?: () => boolean
}) {
  const allowUnreleased = input.allowUnreleased ?? canAllowUnreleasedModules

  return {
    async getDeploymentSettings(): Promise<DeploymentSettings | null> {
      return input.persistence.getSettings()
    },

    async getDeploymentAccess(): Promise<DeploymentAccess> {
      try {
        const state = await input.persistence.getSettings()
        if (!state) return unavailable("Deployment settings are not initialized")
        return {
          mode: state.serviceMode,
          reason: accessReason(state.serviceMode, state.maintenanceMessage),
          maintenanceMessage: state.maintenanceMessage,
          writeAllowed: state.serviceMode === "active",
          seatLimit: state.seatLimit,
          moduleIds: [...state.moduleIds],
          revision: state.revision,
        }
      } catch {
        return unavailable("Deployment settings are unavailable")
      }
    },

    async updateDeploymentSettings(
      raw: UpdateDeploymentSettingsInput
    ): Promise<DeploymentSettings> {
      const parsed = UpdateSettingsInputSchema.parse(raw)
      if (!isDependencyClosed(parsed.moduleIds)) {
        throw new Error("Selected modules must include all required module dependencies.")
      }
      const allowed = getAllowedModuleMap(allowUnreleased(), COMPILED_MODULE_MAP)
      const disallowed = parsed.moduleIds.filter((id) => !allowed[id])
      if (disallowed.length > 0) {
        const labels = disallowed.map((id) => MODULES[id].label).join(", ")
        throw new Error(
          `Unreleased module(s) cannot be enabled in production: ${labels}.`
        )
      }
      return input.persistence.updateSettings({
        ...parsed,
        moduleIds: MODULE_IDS.filter((id) => parsed.moduleIds.includes(id)),
      })
    },
  }
}

type SettingsRow = {
  service_mode: string
  maintenance_message: string | null
  seat_limit: number | null
  module_ids: string[] | null
  revision: number | string
  updated_by: string | null
  updated_at: Date | string
}

function parseSettingsRow(row: SettingsRow): DeploymentSettings {
  const serviceMode = ServiceModeSchema.parse(row.service_mode)
  const moduleIds = z
    .array(ModuleIdSchema)
    .parse((row.module_ids ?? []).filter((id) => MODULE_IDS.includes(id as ModuleId)))
  const revision = Number(row.revision)
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Stored deployment settings revision is invalid")
  }
  return {
    serviceMode,
    maintenanceMessage: row.maintenance_message ?? null,
    seatLimit: row.seat_limit === null ? null : Number(row.seat_limit),
    moduleIds,
    revision,
    updatedBy: row.updated_by ?? null,
    updatedAt: new Date(row.updated_at),
  }
}

export function createPostgresDeploymentControlPersistence(
  database: typeof db
): DeploymentControlPersistence {
  return {
    async getSettings() {
      const rows = (await database.execute(
        sql`select * from read_deployment_settings()`
      )) as unknown as SettingsRow[]
      const row = rows[0]
      if (!row) return null
      return parseSettingsRow(row)
    },

    async updateSettings(input) {
      const moduleArray = `{${input.moduleIds.join(",")}}`
      let rows: SettingsRow[]
      try {
        rows = (await database.execute(sql`
          select * from update_deployment_settings(
            ${input.actorUserId},
            ${input.serviceMode},
            ${input.maintenanceMessage},
            ${input.seatLimit}::integer,
            ${moduleArray}::text[],
            ${input.expectedRevision}::bigint
          )
        `)) as unknown as SettingsRow[]
      } catch (error) {
        if (error instanceof Error && error.cause instanceof Error) {
          throw new Error(error.cause.message)
        }
        throw error
      }
      const row = rows[0]
      if (!row) {
        throw new Error("Deployment settings update returned no row")
      }
      return parseSettingsRow(row)
    },
  }
}

let postgresPersistenceInstance: DeploymentControlPersistence | null = null

function getPostgresPersistence(): DeploymentControlPersistence {
  // Defer reading `db` until runtime so tests mocking only `@/db` `runInTenant` don't trip on module import.
  postgresPersistenceInstance ??= createPostgresDeploymentControlPersistence(db)
  return postgresPersistenceInstance
}

/**
 * Caches deployment settings for a short TTL with single-flight coalescing
 * and generation-guarded invalidation so an older in-flight read can never
 * repopulate cache after a newer write.
 */
export function createCachedDeploymentStateLoader<T = DeploymentSettings>(
  loadState: (observedAt: Date) => Promise<T | null>,
  options?: { ttlMs?: number; nowMs?: () => number }
) {
  const ttlMs = options?.ttlMs ?? 5_000
  const nowMs = options?.nowMs ?? (() => Date.now())
  let cached: { state: T; fetchedAtMs: number } | null = null
  let inFlight: {
    generation: number
    promise: Promise<T | null>
  } | null = null
  let generation = 0

  return {
    async get(observedAt = new Date(nowMs())): Promise<T | null> {
      if (cached !== null && nowMs() - cached.fetchedAtMs < ttlMs) {
        return cached.state
      }
      if (inFlight !== null && inFlight.generation === generation) {
        return inFlight.promise
      }

      const myGen = generation
      const entry: {
        generation: number
        promise: Promise<T | null>
      } = {
        generation: myGen,
        promise: Promise.resolve<T | null>(null),
      }
      entry.promise = (async () => {
        try {
          const state = await loadState(observedAt)
          if (state !== null && generation === myGen) {
            cached = { state, fetchedAtMs: nowMs() }
          }
          return state
        } finally {
          if (inFlight === entry) {
            inFlight = null
          }
        }
      })()
      inFlight = entry
      return entry.promise
    },

    invalidate(): void {
      generation += 1
      cached = null
      inFlight = null
    },
  }
}

const postgresStateCache = createCachedDeploymentStateLoader<DeploymentSettings>(
  () => getPostgresPersistence().getSettings(),
  { ttlMs: 5_000 }
)

export function clearDeploymentAccessCache(): void {
  postgresStateCache.invalidate()
}

export function getDeploymentSettings(): Promise<DeploymentSettings | null> {
  return getPostgresPersistence().getSettings()
}

export function getDeploymentAccess(): Promise<DeploymentAccess> {
  if (
    process.env.NODE_ENV === "test" &&
    typeof (db as { execute?: unknown } | undefined)?.execute !== "function"
  ) {
    return Promise.resolve({
      mode: "active",
      reason: "Test access with mocked db",
      maintenanceMessage: null,
      writeAllowed: true,
      seatLimit: null,
      moduleIds: MODULE_IDS.filter((id) => COMPILED_MODULE_MAP[id]),
      revision: null,
    })
  }
  const cachedPersistence: DeploymentControlPersistence = {
    getSettings: () => postgresStateCache.get(new Date()),
    updateSettings: (input) => getPostgresPersistence().updateSettings(input),
  }
  return createDeploymentControlService({
    persistence: cachedPersistence,
  }).getDeploymentAccess()
}

export async function updateDeploymentSettings(
  input: UpdateDeploymentSettingsInput
): Promise<DeploymentSettings> {
  const service = createDeploymentControlService({
    persistence: getPostgresPersistence(),
  })
  try {
    return await service.updateDeploymentSettings(input)
  } finally {
    clearDeploymentAccessCache()
  }
}
