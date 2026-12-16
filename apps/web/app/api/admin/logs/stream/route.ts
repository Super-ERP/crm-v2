import { requirePlatformMasterRoute } from "@/lib/require-platform-master-route"
import {
  getServerLogs,
  subscribeServerLogs,
  type ServerLogEntry,
  type ServerLogLevel,
  type ServerLogSource,
} from "@/lib/server-log-buffer"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const VALID_LEVELS = new Set<ServerLogLevel>(["info", "warn", "error"])
const VALID_SOURCES = new Set<ServerLogSource>([
  "console",
  "request_error",
  "alert",
  "system",
])

export async function GET(request: Request) {
  const auth = await requirePlatformMasterRoute()
  if (!auth.ok) return auth.response

  const url = new URL(request.url)
  const rawSinceId = Number(url.searchParams.get("sinceId") ?? "0")
  const sinceId = Number.isFinite(rawSinceId) && rawSinceId > 0 ? Math.trunc(rawSinceId) : 0
  const rawLevel = url.searchParams.get("level") ?? ""
  const rawSource = url.searchParams.get("source") ?? ""
  const levelFilter = VALID_LEVELS.has(rawLevel as ServerLogLevel)
    ? (rawLevel as ServerLogLevel)
    : "all"
  const sourceFilter = VALID_SOURCES.has(rawSource as ServerLogSource)
    ? (rawSource as ServerLogSource)
    : "all"
  const search = url.searchParams.get("q")?.trim() || undefined

  const encoder = new TextEncoder()
  let cleanup: (() => void) | null = null

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false

      const sendEvent = (event: string, data: unknown) => {
        if (closed) return
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          )
        } catch {
          closeStream()
        }
      }

      const backlog = getServerLogs({
        sinceId,
        level: levelFilter,
        source: sourceFilter,
        search,
        limit: 400,
      })
      sendEvent("backlog", backlog)

      const unsubscribe = subscribeServerLogs((entry: ServerLogEntry) => {
        if (levelFilter !== "all" && entry.level !== levelFilter) return
        if (sourceFilter !== "all" && entry.source !== sourceFilter) return
        if (search) {
          const hay = `${entry.message} ${JSON.stringify(entry.meta ?? {})}`.toLowerCase()
          if (!hay.includes(search.toLowerCase())) return
        }
        sendEvent("log", entry)
      })

      const heartbeat = setInterval(() => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(": heartbeat\n\n"))
        } catch {
          closeStream()
        }
      }, 15_000)

      function closeStream() {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
        try {
          controller.close()
        } catch {
          // Stream may already be closed by abort signal
        }
      }

      cleanup = closeStream
      request.signal.addEventListener("abort", closeStream, { once: true })
    },
    cancel() {
      cleanup?.()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
