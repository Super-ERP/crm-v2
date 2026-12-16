import { eq } from "drizzle-orm"
import { getSessionCookie } from "better-auth/cookies"
import { NextResponse, type NextRequest } from "next/server"
import { db } from "@/db"
import { user } from "@/db/schema"
import { auth } from "@/lib/auth"
import { getDeploymentAccess } from "@/lib/deployment-control"
import { REQUEST_PATH_HEADER, signInPath } from "@/lib/safe-callback-url"

async function isPlatformMasterRequest(request: NextRequest): Promise<boolean> {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user?.id) return false
    const [u] = await db
      .select({
        isSuperadmin: user.isSuperadmin,
        isVendorSupport: user.isVendorSupport,
      })
      .from(user)
      .where(eq(user.id, session.user.id))
      .limit(1)
    return Boolean(u?.isSuperadmin && !u?.isVendorSupport)
  } catch {
    return false
  }
}

/**
 * Enforce local maintenance mode for non-Platform-Master requests and REST API routes,
 * then perform optimistic session redirects. Full superadmin differentiation
 * and RBAC enforcement run inside Server Components and API boundaries.
 * (Next 16: proxy.ts)
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname

  const requestPath = path + request.nextUrl.search

  if (path === "/api/health") return NextResponse.next()

  const isPublicRoute = path === "/sign-in" || path === "/maintenance"
  const isAuthOrAdminApi =
    path.startsWith("/api/auth/") || path.startsWith("/api/superadmin/")
  const sessionCookie = getSessionCookie(request)

  if (!isPublicRoute && !isAuthOrAdminApi) {
    const access = await getDeploymentAccess()
    if (access.mode === "maintenance") {
      const message =
        access.maintenanceMessage || "Service is currently in maintenance mode."

      if (path.startsWith("/api/v1/")) {
        return NextResponse.json(
          { error: { code: "SERVICE_MAINTENANCE", message } },
          { status: 503 }
        )
      }

      if (path.startsWith("/api/")) {
        if (sessionCookie && (await isPlatformMasterRequest(request))) {
          return NextResponse.next()
        }
        return NextResponse.json(
          { error: { code: "SERVICE_MAINTENANCE", message } },
          { status: 503 }
        )
      }

      if (!sessionCookie) {
        return NextResponse.redirect(new URL(signInPath(requestPath), request.url))
      }

      if (!(await isPlatformMasterRequest(request))) {
        if (!request.headers.has("next-action")) {
          return NextResponse.redirect(new URL("/maintenance", request.url))
        }
      }

      return NextResponse.next()
    }
  }

  if (path.startsWith("/api/")) return NextResponse.next()

  if (!sessionCookie && !isPublicRoute) {
    return NextResponse.redirect(new URL(signInPath(requestPath), request.url))
  }
  // Cookie presence does not prove that the session still exists. Allow the
  // sign-in and maintenance pages to load without a session cookie.
  const headers = new Headers(request.headers)
  headers.set(REQUEST_PATH_HEADER, requestPath)
  return NextResponse.next({ request: { headers } })
}

export const config = {
  // Exclude only framework assets and known public files. A dot in a customer
  // route (or API export filename) must never bypass the maintenance boundary.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico$|prefs-init.js$|file.svg$|globe.svg$|vercel.svg$|next.svg$|window.svg$).*)",
  ],
}
