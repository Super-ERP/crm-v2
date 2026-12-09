import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { runInTenant } from "@/db"
import { tenantSettings } from "@/db/schema"
import { getServerContext, MaintenanceModeError } from "@/lib/server-context"
import { storage } from "@/lib/storage"

/**
 * The active tenant's company logo (uploaded in Settings → General; rendered
 * on quotation documents). Authenticated + tenant-scoped: a member only ever
 * sees their OWN entity's logo, so there is nothing to authorize beyond a
 * valid session with an active tenant.
 */
export async function GET() {
  let ctx: Awaited<ReturnType<typeof getServerContext>>
  try {
    ctx = await getServerContext()
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      return NextResponse.json(
        { error: { code: "SERVICE_MAINTENANCE", message: error.message } },
        { status: 503 }
      )
    }
    throw error
  }
  if (!ctx || !ctx.tenantId) {
    return new Response("Forbidden", { status: 403 })
  }

  const row = await runInTenant(ctx.tenantId, async (tx) => {
    const [r] = await tx
      .select({
        key: tenantSettings.logoStorageKey,
        contentType: tenantSettings.logoContentType,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.organizationId, ctx.tenantId))
      .limit(1)
    return r ?? null
  })
  if (!row?.key) return new Response("Not found", { status: 404 })

  let bytes: Buffer
  try {
    bytes = await storage.get(row.key)
  } catch {
    return new Response("Not found", { status: 404 })
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": row.contentType || "image/png",
      "Content-Length": String(bytes.byteLength),
      // This URL is session/tenant-scoped. Never let a browser reuse one
      // tenant's image after the active tenant changes.
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
    },
  })
}
