import { NextResponse } from "next/server"

import { requirePlatformMasterRoute } from "@/lib/require-platform-master-route"
import {
  createDockerLogChunkParser,
  isAllowedContainerService,
  openContainerLogStream,
} from "@/server/services/platform-containers"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function GET(
  request: Request,
  context: { params: Promise<{ service: string }> }
) {
  const auth = await requirePlatformMasterRoute()
  if (!auth.ok) return auth.response

  const { service } = await context.params
  if (!isAllowedContainerService(service)) {
    return NextResponse.json(
      { error: "INVALID_CONTAINER_SERVICE" },
      { status: 400 }
    )
  }

  const url = new URL(request.url)
  const rawTail = Number(url.searchParams.get("tail") ?? "200")
  const tail = Number.isFinite(rawTail) ? Math.min(1000, Math.max(10, Math.trunc(rawTail))) : 200

  const upstreamAbort = new AbortController()
  const onRequestAbort = () => upstreamAbort.abort()
  request.signal.addEventListener("abort", onRequestAbort, { once: true })

  let opened: Awaited<ReturnType<typeof openContainerLogStream>>
  try {
    opened = await openContainerLogStream(service, {
      tail,
      signal: upstreamAbort.signal,
    })
  } catch (error) {
    request.signal.removeEventListener("abort", onRequestAbort)
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Container log stream unavailable.",
      },
      { status: 503 }
    )
  }

  const encoder = new TextEncoder()
  const reader = opened.response.body!.getReader()
  const parser = createDockerLogChunkParser()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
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
        upstreamAbort.abort()
        request.signal.removeEventListener("abort", onRequestAbort)
        void reader.cancel().catch(() => {})
        try {
          controller.close()
        } catch {
          // Stream may already be closed
        }
      }

      sendEvent("meta", {
        service,
        containerId: opened.containerId,
        containerName: opened.containerName,
      })

      try {
        while (!closed) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.length > 0) {
            const lines = parser.push(value)
            if (lines.length > 0) {
              sendEvent("logs", lines)
            }
          }
        }
        const remaining = parser.flush()
        if (remaining.length > 0) {
          sendEvent("logs", remaining)
        }
        sendEvent("end", { reason: "eof" })
      } catch (error) {
        if (!closed && !upstreamAbort.signal.aborted) {
          sendEvent("stream_error", {
            message:
              error instanceof Error
                ? error.message
                : "Container log stream ended.",
          })
        }
      } finally {
        closeStream()
      }
    },
    cancel() {
      upstreamAbort.abort()
      request.signal.removeEventListener("abort", onRequestAbort)
      void reader.cancel().catch(() => {})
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
