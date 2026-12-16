import "server-only"

import { headers } from "next/headers"
import { eq } from "drizzle-orm"
import { NextResponse } from "next/server"

import { db } from "@/db"
import { user } from "@/db/schema"
import { auth } from "@/lib/auth"

export type PlatformMasterRouteActor = {
  userId: string
  email: string
  name: string
}

/**
 * Authenticates an App Router HTTP handler strictly for the Platform Master
 * (`isSuperadmin && !isVendorSupport`). Works even when the deployment is in
 * maintenance mode.
 */
export async function requirePlatformMasterRoute(): Promise<
  | { ok: true; actor: PlatformMasterRouteActor }
  | { ok: false; response: NextResponse }
> {
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }),
    }
  }

  const [row] = await db
    .select({
      id: user.id,
      email: user.email,
      name: user.name,
      isSuperadmin: user.isSuperadmin,
      isVendorSupport: user.isVendorSupport,
    })
    .from(user)
    .where(eq(user.id, session.user.id))
    .limit(1)

  if (!row?.isSuperadmin || row.isVendorSupport) {
    return {
      ok: false,
      response: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }),
    }
  }

  return {
    ok: true,
    actor: {
      userId: row.id,
      email: row.email,
      name: row.name,
    },
  }
}
