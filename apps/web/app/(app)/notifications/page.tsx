import { redirect } from "next/navigation"
import { SiteHeader } from "@/components/site-header"
import { PageBody } from "@/components/page-header"
import { getServerContext } from "@/lib/server-context"
import { listNotificationsPage } from "./actions"
import { NotificationsClient } from "./notifications-client"

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string }>
}) {
  const ctx = await getServerContext()
  if (!ctx || !ctx.tenantId) redirect("/sign-in?callbackURL=/notifications")
  const params = await searchParams
  const filter = params.filter === "unread" ? "unread" : "all"
  const initialFeed = await listNotificationsPage(filter, 50)
  return (
    <>
      <SiteHeader title="Notifications" />
      <PageBody>
        <NotificationsClient initialFilter={filter} initialFeed={initialFeed} />
      </PageBody>
    </>
  )
}
