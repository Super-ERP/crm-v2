import { SidebarTrigger } from "@/components/ui/sidebar"
import { HeaderActions } from "@/components/command-palette"
import { NotificationBell } from "@/components/notification-bell"
import { ReportIssueDialog } from "@/components/report-issue-dialog"
import { TextSizeToggle } from "@/components/text-size-toggle"
import { ThemeToggle } from "@/components/theme-toggle"

/** Single persistent global chrome bar rendered once in app/(app)/layout.tsx. */
export function AppTopBar() {
  return (
    <header
      data-app-top-bar
      className="sticky top-0 z-20 flex min-h-(--header-height) shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:px-6"
    >
      <SidebarTrigger className="-ml-1" />
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <HeaderActions />
        <NotificationBell />
        <ReportIssueDialog />
        <TextSizeToggle />
        <ThemeToggle />
      </div>
    </header>
  )
}
