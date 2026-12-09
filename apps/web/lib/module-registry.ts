import {
  MODULE_CONFIG,
  MODULE_RELEASE_STAGE,
  type ModuleReleaseStage,
} from "@/modules.config"
export type { ModuleReleaseStage } from "@/modules.config"

export const MODULE_IDS = [
  "projects",
  "salesOrders",
  "finance",
  "forecast",
  "audit",
  "advancedRoles",
  "documentation",
] as const

export type ModuleId = (typeof MODULE_IDS)[number]
export type ModuleMap = Record<ModuleId, boolean>

export type ModuleMeta = {
  id: ModuleId
  label: string
  description: string
  dependsOn: ModuleId[]
  releaseStage: ModuleReleaseStage
}

export const MODULES: Record<ModuleId, ModuleMeta> = {
  projects: {
    id: "projects",
    label: "Projects",
    description: "Delivery project workspaces and tracking.",
    dependsOn: [],
    releaseStage: MODULE_RELEASE_STAGE.projects,
  },
  salesOrders: {
    id: "salesOrders",
    label: "Sales Orders",
    description: "Accepted quotation to sales order conversion and approvals.",
    dependsOn: ["projects"],
    releaseStage: MODULE_RELEASE_STAGE.salesOrders,
  },
  finance: {
    id: "finance",
    label: "Billing & Purchasing",
    description: "O2C/P2P finance documents, purchasing, and intercompany billing.",
    dependsOn: ["projects", "salesOrders"],
    releaseStage: MODULE_RELEASE_STAGE.finance,
  },
  forecast: {
    id: "forecast",
    label: "Forecast",
    description: "Probability-weighted billing forecast and executive reporting.",
    dependsOn: [],
    releaseStage: MODULE_RELEASE_STAGE.forecast,
  },
  audit: {
    id: "audit",
    label: "Audit log",
    description: "Compliance and audit trail reporting viewer.",
    dependsOn: [],
    releaseStage: MODULE_RELEASE_STAGE.audit,
  },
  advancedRoles: {
    id: "advancedRoles",
    label: "Advanced roles",
    description: "Custom role creation, granular permission matrix, and seniority tiers.",
    dependsOn: [],
    releaseStage: MODULE_RELEASE_STAGE.advancedRoles,
  },
  documentation: {
    id: "documentation",
    label: "Documentation",
    description: "External Q-App user documentation link in the sidebar.",
    dependsOn: [],
    releaseStage: MODULE_RELEASE_STAGE.documentation,
  },
}

export const RELEASED_MODULE_IDS = MODULE_IDS.filter(
  (id) => MODULES[id].releaseStage === "released"
) as ModuleId[]

export const UNRELEASED_MODULE_IDS = MODULE_IDS.filter(
  (id) => MODULES[id].releaseStage === "unreleased"
) as ModuleId[]

export const COMPILED_MODULE_MAP: ModuleMap = Object.fromEntries(
  MODULE_IDS.map((id) => [id, MODULE_CONFIG[id] === true])
) as ModuleMap

export function isModuleReleased(id: ModuleId): boolean {
  return MODULES[id].releaseStage === "released"
}

export function getAllowedModuleMap(
  allowUnreleased: boolean,
  compiled: ModuleMap = COMPILED_MODULE_MAP
): ModuleMap {
  return Object.fromEntries(
    MODULE_IDS.map((id) => [
      id,
      compiled[id] && (allowUnreleased || isModuleReleased(id)),
    ])
  ) as ModuleMap
}

export function createDisabledModuleMap(): ModuleMap {
  return Object.fromEntries(MODULE_IDS.map((id) => [id, false])) as ModuleMap
}

export function isDependencyClosed(ids: readonly ModuleId[]): boolean {
  const enabled = new Set(ids)
  return ids.every((id) =>
    MODULES[id].dependsOn.every((dependency) => enabled.has(dependency))
  )
}

export function createModuleMap(
  enabledIds: readonly ModuleId[],
  allowed: ModuleMap = COMPILED_MODULE_MAP
): ModuleMap {
  if (!isDependencyClosed(enabledIds)) return createDisabledModuleMap()
  const enabled = new Set(enabledIds)
  const moduleMap = Object.fromEntries(
    MODULE_IDS.map((id) => [id, enabled.has(id) && allowed[id]])
  ) as ModuleMap

  const effectiveIds = MODULE_IDS.filter((id) => moduleMap[id])
  return isDependencyClosed(effectiveIds)
    ? moduleMap
    : createDisabledModuleMap()
}

/**
 * Toggle one module cleanly while preserving dependency closure and respecting
 * the environment release ceiling (`allowed`).
 */
export function toggleModuleWithDependencies(
  current: readonly ModuleId[],
  target: ModuleId,
  enabled: boolean,
  allowed: ModuleMap
): ModuleId[] {
  const next = new Set(current.filter((id) => allowed[id]))

  if (enabled) {
    const required = new Set<ModuleId>()
    const stack: ModuleId[] = [target]
    while (stack.length > 0) {
      const id = stack.pop()!
      if (!allowed[id]) {
        return MODULE_IDS.filter((m) => next.has(m))
      }
      if (!required.has(id)) {
        required.add(id)
        for (const dep of MODULES[id].dependsOn) {
          stack.push(dep)
        }
      }
    }
    for (const id of required) next.add(id)
  } else {
    next.delete(target)
    let removed = true
    while (removed) {
      removed = false
      for (const id of [...next]) {
        if (MODULES[id].dependsOn.some((dep) => !next.has(dep))) {
          next.delete(id)
          removed = true
        }
      }
    }
  }

  return MODULE_IDS.filter((id) => next.has(id))
}

export function filterPermissionGroups<T extends { module?: ModuleId }>(
  groups: readonly T[],
  modules: ModuleMap
): T[] {
  return groups.filter((group) => !group.module || modules[group.module])
}

/** Validates build composition only. It never grants runtime access. */
export function validateModuleComposition(): string[] {
  const compiled = MODULE_IDS.filter((id) => COMPILED_MODULE_MAP[id])
  const enabled = new Set(compiled)
  const errors: string[] = []
  for (const id of compiled) {
    for (const dependency of MODULES[id].dependsOn) {
      if (!enabled.has(dependency)) {
        errors.push(
          `Module "${id}" is compiled but its dependency "${dependency}" is omitted.`
        )
      }
    }
  }
  return errors
}

/** Standard production image invariant; reduced dev images stay valid. */
export function validateStandardProductionImage(): string[] {
  return MODULE_IDS.filter((id) => !COMPILED_MODULE_MAP[id]).map(
    (id) => `Standard production image omits module "${id}".`
  )
}
