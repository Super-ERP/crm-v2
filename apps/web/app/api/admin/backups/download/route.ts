import { createReadStream } from "node:fs"
import { Readable } from "node:stream"

import { NextResponse } from "next/server"

import { requirePlatformMasterRoute } from "@/lib/require-platform-master-route"
import { writePlatformAudit } from "@/server/services/platform-admin-db"
import { resolveBackupDownloadPath } from "@/server/services/platform-backups"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function GET(request: Request) {
  const auth = await requirePlatformMasterRoute()
  if (!auth.ok) return auth.response

  const file = new URL(request.url).searchParams.get("file") ?? ""
  if (!file) {
    return NextResponse.json({ error: "BACKUP_FILE_REQUIRED" }, { status: 400 })
  }

  let resolved: Awaited<ReturnType<typeof resolveBackupDownloadPath>>
  try {
    resolved = await resolveBackupDownloadPath(file)
  } catch (error) {
    const message = error instanceof Error ? error.message : "Backup archive not found."
    const status = /invalid/i.test(message) ? 400 : 404
    return NextResponse.json({ error: message }, { status })
  }

  await writePlatformAudit({
    actorUserId: auth.actor.userId,
    action: "platform_admin.backup_download",
    entityType: "backup",
    entityId: resolved.filename,
    outcome: "success",
    metadata: { sizeBytes: resolved.sizeBytes },
  })

  const stream = Readable.toWeb(
    createReadStream(resolved.fullPath)
  ) as unknown as ReadableStream

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-tar",
      "Content-Length": String(resolved.sizeBytes),
      "Content-Disposition": `attachment; filename="${resolved.filename}"`,
      "Cache-Control": "no-store",
    },
  })
}
