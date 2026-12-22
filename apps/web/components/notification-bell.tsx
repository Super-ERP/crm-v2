"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Bell, CheckCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { formatDate } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  getNotificationFeed,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationFeed,
  type NotificationItem,
} from "@/app/(app)/notifications/actions"
import { useAppQuery, useAppQueryClient } from "@/hooks/use-app-query"

const EMPTY_FEED: NotificationFeed = { unreadCount: 0, items: [] }

export function NotificationBell() {
  const router = useRouter()
  const queryClient = useAppQueryClient()
  const [open, setOpen] = React.useState(false)
  const feedQuery = useAppQuery<NotificationFeed>({
    queryKey: ["notifications-feed", 15],
    queryFn: () => getNotificationFeed(15),
    staleTime: 15_000,
    retry: false,
  })
  const feed = feedQuery.data ?? EMPTY_FEED
  const loading = feedQuery.isFetching

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (nextOpen) {
      void feedQuery.refetch()
    }
  }

  async function handleItemClick(item: NotificationItem) {
    setOpen(false)
    if (!item.readAt) {
      queryClient.setQueryData<NotificationFeed>(["notifications-feed", 15], (prev) => {
        const current = prev ?? EMPTY_FEED
        return {
          unreadCount: Math.max(0, current.unreadCount - 1),
          items: current.items.map((row) =>
            row.id === item.id ? { ...row, readAt: new Date().toISOString() } : row
          ),
        }
      })
      await markNotificationRead(item.id)
    }
    router.push(item.href)
  }

  async function handleMarkAllRead() {
    queryClient.setQueryData<NotificationFeed>(["notifications-feed", 15], (prev) => {
      const current = prev ?? EMPTY_FEED
      return {
        unreadCount: 0,
        items: current.items.map((row) => ({
          ...row,
          readAt: row.readAt ?? new Date().toISOString(),
        })),
      }
    })
    await markAllNotificationsRead()
  }

  const badgeLabel = feed.unreadCount > 99 ? "99+" : String(feed.unreadCount)

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={
              feed.unreadCount > 0
                ? `Notifications (${feed.unreadCount} unread)`
                : "Notifications"
            }
            className="relative size-8 p-0"
          >
            <Bell className="size-4" />
            {feed.unreadCount > 0 ? (
              <span className="bg-destructive text-destructive-foreground absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums">
                {badgeLabel}
              </span>
            ) : null}
          </Button>
        }
      />
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-0">
        <PopoverHeader className="flex flex-row items-center justify-between border-b px-3 py-2.5">
          <PopoverTitle className="text-sm font-semibold">Notifications</PopoverTitle>
          {feed.unreadCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck className="mr-1 size-3.5" />
              Mark all read
            </Button>
          ) : null}
        </PopoverHeader>

        <div className="max-h-80 overflow-y-auto">
          {feed.items.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              {loading ? "Loading notifications…" : "No notifications yet."}
            </p>
          ) : (
            <ul className="divide-y">
              {feed.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void handleItemClick(item)}
                    className={cn(
                      "flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors hover:bg-muted/60",
                      !item.readAt && "bg-primary/5"
                    )}
                  >
                    <div className="flex items-center gap-2">
                      {!item.readAt ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                      ) : null}
                      <span className="truncate text-xs font-medium">{item.title}</span>
                    </div>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{item.body}</p>
                    <span className="text-[11px] text-muted-foreground">
                      {formatDate(item.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="border-t p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-center text-xs"
            nativeButton={false}
            render={<Link href="/notifications" onClick={() => setOpen(false)} />}
          >
            View all notifications
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
