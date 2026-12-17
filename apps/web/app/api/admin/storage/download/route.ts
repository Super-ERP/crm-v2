import { createReadStream } from "node:fs"
import { Readable } from "node:stream"

import { NextResponse } from "next/server"

import { requirePlatformMasterRoute } from "@/lib/require-platform-master-route"
import { writePlatformAudit } from "@/server/services/platform-admin-db"
import { resolveAdminStorageDownload } from "@/server/services/platform-storage"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function GET(request: Request) {
  const auth = await requirePlatformMasterRoute()
  if (!auth.ok) return auth.response

  const key = new URL(request.url).searchParams.get("key") ?? ""
  if (!key) {
    return NextResponse.json({ error: "STORAGE_KEY_REQUIRED" }, { status: 400 })
  }

  let resolved: Awaited<ReturnType<typeof resolveAdminStorageDownload>>
  try {
    resolved = await resolveAdminStorageDownload(key)
  } catch (error) {
    const message = error instanceof Error ? error.message : "File not found."
    const status = /invalid|escape/i.test(message) ? 400 : 404
    return NextResponse.json({ error: message }, { status })
  }

  await writePlatformAudit({
    actorUserId: auth.actor.userId,
    action: "platform_admin.storage_download",
    entityType: "storage",
    entityId: resolved.storageKey,
    outcome: "success",
    metadata: { fileName: resolved.fileName, sizeBytes: resolved.sizeBytes },
  })

  const stream = Readable.toWeb(
    createReadStream(resolved.fullPath)
  ) as unknown as ReadableStream
  const safeName =
    resolved.fileName.replace(/[^\w.\- ]+/g, "_").trim() || "download"

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": resolved.contentType || "application/octet-stream",
      "Content-Length": String(resolved.sizeBytes),
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  })
}
