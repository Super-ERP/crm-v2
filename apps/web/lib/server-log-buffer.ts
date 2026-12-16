import "server-only"

import { inspect } from "node:util"

import type {
  ServerLogEntry,
  ServerLogLevel,
  ServerLogSource,
} from "./server-log-types"

export type { ServerLogEntry, ServerLogLevel, ServerLogSource }

const MAX_LOG_ENTRIES = 2000
const MAX_MESSAGE_CHARS = 4000

type BufferState = {
  entries: ServerLogEntry[]
  nextId: number
  subscribers: Set<(entry: ServerLogEntry) => void>
  consoleInstalled: boolean
  isDispatching: boolean
}

const globalForLogs = globalThis as unknown as {
  __crmServerLogBuffer?: BufferState
}

function getState(): BufferState {
  if (!globalForLogs.__crmServerLogBuffer) {
    globalForLogs.__crmServerLogBuffer = {
      entries: [],
      nextId: 1,
      subscribers: new Set(),
      consoleInstalled: false,
      isDispatching: false,
    }
  }
  return globalForLogs.__crmServerLogBuffer
}

/**
 * Strips credentials, connection string passwords, bearer tokens, and cookies
 * before storing or streaming server log lines to Platform Admin.
 */
export function scrubLogText(input: string): string {
  let scrubbed = input
    .replace(/(postgres(?:ql)?:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, "$1$2:[REDACTED]@")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(
      /\b(authorization|cookie|set-cookie|password|secret|token|apikey|api_key)\s*([:=])\s*("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
      "$1$2[REDACTED]"
    )

  if (scrubbed.length > MAX_MESSAGE_CHARS) {
    scrubbed = `${scrubbed.slice(0, MAX_MESSAGE_CHARS)}…[truncated]`
  }
  return scrubbed
}

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === "string") return arg
  if (arg instanceof Error) {
    return arg.stack || `${arg.name}: ${arg.message}`
  }
  if (typeof arg === "object" && arg !== null) {
    try {
      return JSON.stringify(arg)
    } catch {
      return inspect(arg, { depth: 3, breakLength: 160 })
    }
  }
  return String(arg)
}

function scrubMeta(
  meta?: Record<string, string | number | boolean | null | undefined>
): Record<string, string | number | boolean | null> | undefined {
  if (!meta) return undefined
  const out: Record<string, string | number | boolean | null> = {}
  let count = 0
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined) continue
    if (/authorization|cookie|credential|password|secret|token|apikey/i.test(key)) {
      out[key] = "[REDACTED]"
    } else if (typeof value === "string") {
      out[key] = scrubLogText(value)
    } else {
      out[key] = value
    }
    count += 1
  }
  return count > 0 ? out : undefined
}

export function pushServerLog(input: {
  level: ServerLogLevel
  source: ServerLogSource
  message: string
  timestamp?: string
  meta?: Record<string, string | number | boolean | null | undefined>
}): ServerLogEntry {
  const state = getState()
  const entry: ServerLogEntry = {
    id: state.nextId++,
    timestamp: input.timestamp ?? new Date().toISOString(),
    level: input.level,
    source: input.source,
    message: scrubLogText(input.message),
    meta: scrubMeta(input.meta),
  }

  state.entries.push(entry)
  if (state.entries.length > MAX_LOG_ENTRIES) {
    state.entries.splice(0, state.entries.length - MAX_LOG_ENTRIES)
  }

  if (!state.isDispatching) {
    state.isDispatching = true
    try {
      for (const subscriber of state.subscribers) {
        try {
          subscriber(entry)
        } catch {
          // Never allow subscriber errors to disrupt logging or cause recursion
        }
      }
    } finally {
      state.isDispatching = false
    }
  }

  return entry
}

export function installConsoleLogCapture(): boolean {
  const state = getState()
  if (state.consoleInstalled) return false

  const wrapMethod = (
    method: "log" | "info" | "warn" | "error",
    level: ServerLogLevel
  ) => {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]) => {
      original(...args)
      const message = args.map((arg) => formatConsoleArg(arg)).join(" ")
      if (message.trim()) {
        pushServerLog({
          level,
          source: "console",
          message,
        })
      }
    }
  }

  wrapMethod("log", "info")
  wrapMethod("info", "info")
  wrapMethod("warn", "warn")
  wrapMethod("error", "error")
  state.consoleInstalled = true
  return true
}

export function getServerLogs(options?: {
  sinceId?: number
  level?: ServerLogLevel | "all"
  source?: ServerLogSource | "all"
  search?: string
  limit?: number
}): ServerLogEntry[] {
  const state = getState()
  const sinceId = options?.sinceId ?? 0
  const level = options?.level && options.level !== "all" ? options.level : null
  const source = options?.source && options.source !== "all" ? options.source : null
  const search = options?.search?.trim().toLowerCase() || null
  const limit = Math.min(MAX_LOG_ENTRIES, Math.max(1, options?.limit ?? 400))

  const matched = state.entries.filter((entry) => {
    if (entry.id <= sinceId) return false
    if (level && entry.level !== level) return false
    if (source && entry.source !== source) return false
    if (search) {
      const hay = `${entry.message} ${JSON.stringify(entry.meta ?? {})}`.toLowerCase()
      if (!hay.includes(search)) return false
    }
    return true
  })

  return matched.length > limit ? matched.slice(matched.length - limit) : matched
}

export function subscribeServerLogs(
  listener: (entry: ServerLogEntry) => void
): () => void {
  const state = getState()
  state.subscribers.add(listener)
  return () => {
    state.subscribers.delete(listener)
  }
}

export function clearServerLogBuffer(): { clearedCount: number } {
  const state = getState()
  const clearedCount = state.entries.length
  state.entries.length = 0
  return { clearedCount }
}

export function getServerLogStats(): { count: number; latestId: number; consoleInstalled: boolean } {
  const state = getState()
  return {
    count: state.entries.length,
    latestId: state.nextId - 1,
    consoleInstalled: state.consoleInstalled,
  }
}
