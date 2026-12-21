import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { formatPercent } from "@/lib/format"

/** Stage kind → app-wide semantic tone so stage pills and status pills always
 *  share one shade scale. Kind drives semantics, never the label. */
const KIND_TONE: Record<string, StatusTone> = {
  WON: "success",
  LOST: "danger",
  PARKED: "warning",
}

/**
 * Whether to show a separate `<StatusBadge status={status} />` alongside `<StageBadge />`.
 * Terminal stages (`WON`, `LOST`, `PARKED`) already express the funnel's closed status in
 * `<StageBadge>`, so only render the secondary status pill if an open stage has a non-open status.
 */
export function shouldShowFunnelStatusBadge(
  status: string,
  stageKind: string | null | undefined
): boolean {
  return status !== "open" && stageKind === "OPEN"
}

export function StageBadge({
  name,
  kind,
  code,
  probability,
  className,
}: {
  name: string
  kind: string | null
  code?: string | null
  probability?: string | null
  className?: string
}) {
  const stageCode=code?.trim() || name.match(/^(0e|1d|2c|3b|4a)\b/i)?.[1]
  const label=kind==='WON'?'Won':kind==='LOST'?'Lost':kind==='PARKED'?'KIV':stageCode?.toLowerCase() || name
  const description=name+(probability != null?` · ${formatPercent(probability)}`:'')
  return <StatusBadge status={kind ?? ""} tone={KIND_TONE[kind ?? ""] ?? "info"} className={className} label={label} title={description}/>
}
