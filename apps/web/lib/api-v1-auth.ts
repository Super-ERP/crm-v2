import "server-only"
import { NextResponse } from "next/server"
import { getApiContext, maintenanceApiResponse } from "@/lib/api-auth"
import { corsHeaders } from "@/lib/api-cors"
import { enforceApiRateLimit } from "@/lib/api-rate-limit"
import type { ServerContext } from "@/lib/server-context"

/**
 * Shared authentication, maintenance-mode guard, and rate-limit prologue for
 * `/api/v1/*` route handlers.
 */
export async function authenticateV1Request(
  req: Request
): Promise<
  | { ok: true; ctx: ServerContext }
  | { ok: false; response: NextResponse }
> {
  let ctx: ServerContext | null
  try {
    ctx = await getApiContext(req)
  } catch (error) {
    const maintenance = maintenanceApiResponse(error, req)
    if (maintenance) return { ok: false, response: maintenance }
    throw error
  }
  if (!ctx) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: { code: "unauthorized", message: "Missing or invalid API key" } },
        { status: 401, headers: corsHeaders(req) }
      ),
    }
  }
  const limited = enforceApiRateLimit(req, ctx)
  if (limited) return { ok: false, response: limited }
  return { ok: true, ctx }
}
