export type ServerLogLevel = "info" | "warn" | "error"

export type ServerLogSource = "console" | "request_error" | "alert" | "system"

export type ServerLogEntry = {
  id: number
  timestamp: string
  level: ServerLogLevel
  source: ServerLogSource
  message: string
  meta?: Record<string, string | number | boolean | null>
}
