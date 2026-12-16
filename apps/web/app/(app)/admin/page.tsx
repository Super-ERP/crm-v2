import { redirect } from "next/navigation"

import { PageBody } from "@/components/page-header"
import { SiteHeader } from "@/components/site-header"
import { getServerContext, MaintenanceModeError } from "@/lib/server-context"
import { getPlatformAdminData } from "./actions"
import { PlatformAdminClient } from "./platform-admin-client"

export const dynamic = "force-dynamic"

export default async function PlatformAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}) {
  let ctx: Awaited<ReturnType<typeof getServerContext>>
  try {
    ctx = await getServerContext()
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      redirect("/maintenance")
    }
    throw error
  }
  if (!ctx) redirect("/sign-in")
  if (!ctx.isSuperadmin) redirect("/dashboard")

  const [snapshot, resolvedParams] = await Promise.all([
    getPlatformAdminData(),
    searchParams,
  ])

  return (
    <>
      <SiteHeader title="Platform Admin" />
      <PageBody>
        <PlatformAdminClient
          initialSnapshot={snapshot}
          currentUserId={ctx.userId}
          currentUserEmail={ctx.userEmail}
          initialTab={resolvedParams.tab}
        />
      </PageBody>
    </>
  )
}
