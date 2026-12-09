"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Bell, Check, CheckCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader } from "@/components/page-header"
import { EmptyState } from "@/components/empty-state"
import { formatDate } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  listNotificationsPage,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationFeed,
  type NotificationItem,
} from "./actions"

export function NotificationsClient({
  initialFilter,
  initialFeed,
}: {
  initialFilter: "all" | "unread"
  initialFeed: NotificationFeed
}) {
  const router = useRouter()
  const [filter, setFilter] = React.useState<"all" | "unread">(initialFilter)
  const [feed, setFeed] = React.useState<NotificationFeed>(initialFeed)
  const [pending, startTransition] = React.useTransition()

  function reload(nextFilter: "all" | "unread") {
    setFilter(nextFilter)
    startTransition(async () => {
      const next = await listNotificationsPage(nextFilter, 50)
      setFeed(next)
    })
  }

  function handleMarkAll() {
    startTransition(async () => {
      await markAllNotificationsRead()
      const next = await listNotificationsPage(filter, 50)
      setFeed(next)
      router.refresh()
    })
  }

  function handleOpen(item: NotificationItem) {
    startTransition(async () => {
      if (!item.readAt) {
        await markNotificationRead(item.id)
      }
      router.push(item.href)
    })
  }

  function handleMarkOne(item: NotificationItem) {
    if (item.readAt) return
    startTransition(async () => {
      await markNotificationRead(item.id)
      const next = await listNotificationsPage(filter, 50)
      setFeed(next)
    })
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title="Notifications"
        description="Stage moves, review checks, and approval decisions."
      >
        <Button
          variant="outline"
          size="sm"
          disabled={pending || feed.unreadCount === 0}
          onClick={handleMarkAll}
        >
          <CheckCheck className="size-4" />
          Mark all read
        </Button>
      </PageHeader>

      <Tabs
        value={filter}
        onValueChange={(value) => reload(value === "unread" ? "unread" : "all")}
      >
        <TabsList variant="line">
          <TabsTrigger value="all" disabled={pending}>
            All
          </TabsTrigger>
          <TabsTrigger value="unread" disabled={pending}>
            Unread
            {feed.unreadCount > 0 ? (
              <Badge variant="secondary" className="ml-1.5 tabular-nums">
                {feed.unreadCount}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <Card>
        <CardContent className="p-0">
          {feed.items.length === 0 ? (
            <EmptyState
              icon={Bell}
              title={filter === "unread" ? "No unread notifications" : "No notifications yet"}
              description={
                filter === "unread"
                  ? "You have read every notification."
                  : "Stage updates and approval alerts will appear here."
              }
            />
          ) : (
            <ul className="divide-y">
              {feed.items.map((item) => (
                <li
                  key={item.id}
                  className={cn(
                    "flex items-start justify-between gap-3 p-4 transition-colors",
                    !item.readAt && "bg-primary/5"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => handleOpen(item)}
                    className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <div className="flex items-center gap-2">
                      {!item.readAt ? (
                        <span
                          className="size-2 shrink-0 rounded-full bg-primary"
                          aria-label="Unread"
                        />
                      ) : null}
                      <span className="truncate text-sm font-medium">{item.title}</span>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {formatDate(item.createdAt)}
                      {item.actorName ? ` · ${item.actorName}` : ""}
                    </p>
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!item.readAt ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => handleMarkOne(item)}
                        aria-label={`Mark "${item.title}" read`}
                      >
                        <Check className="size-4" />
                      </Button>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      nativeButton={false}
                      render={<Link href={item.href} />}
                      onClick={() => {
                        if (!item.readAt) void markNotificationRead(item.id)
                      }}
                    >
                      Open
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
