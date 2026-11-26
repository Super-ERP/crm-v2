import Link from "next/link"
import { ChevronDown, ChevronRight } from "lucide-react"
import { ObjectTile } from "@/components/object-tile"
import { formatDate } from "@/lib/format"
import type { ManagerStageNotice } from "@/app/(app)/funnel/actions"

/** FYI list for managers: forward moves their team made without needing approval. */
export function StageChangeNotices({ rows }: { rows: ManagerStageNotice[] }) {
  if (!rows.length) return null
  return <details className="group rounded-lg border">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 focus-visible:outline-2 focus-visible:outline-ring">
      <span className="grid gap-0.5">
        <span className="text-sm font-semibold">Recent Funnel stage changes</span>
        <span className="text-xs text-muted-foreground">{rows.length} {rows.length === 1 ? "move" : "moves"} by your team in the last 30 days. No decision needed.</span>
      </span>
      <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
    </summary>
    <ul className="max-h-80 overflow-y-auto overscroll-contain border-t">
      {rows.map(row => <li key={row.id} className="border-b last:border-b-0">
        <Link href={`/funnel/${row.funnelId}`} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 p-3 transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
          <span className="flex min-w-0 items-center gap-2">
            <ObjectTile kind="funnel" className="size-5" iconClassName="size-3" />
            <span className="break-words text-sm font-medium [overflow-wrap:anywhere]">{row.name}</span>
          </span>
          <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{row.previous ?? "—"}</span>
            <ChevronRight className="size-3.5 text-muted-foreground" aria-label="to" />
            <span className="font-medium">{row.current}</span>
          </span>
          <span className="w-full text-xs text-muted-foreground sm:w-auto">{row.changedBy ?? "Unknown"} · <time dateTime={row.changedAt}>{formatDate(row.changedAt)}</time></span>
        </Link>
      </li>)}
    </ul>
  </details>
}
