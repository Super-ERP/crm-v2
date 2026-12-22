"use client"
import { requiresCommitSetup } from "@/lib/commit-stage"

import { RecordReference } from "@/components/record-reference"
import { DealValue } from "@/components/deal-value"
import { ProjectCodeLink } from "@/components/project-code-link"
import * as React from "react"
import { useAppQuery, useAppQueryClient } from "@/hooks/use-app-query"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react"
import { showActionError } from "@/lib/show-action-error"
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"

import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatDate, formatMoney, formatPercent } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FunnelWithStages } from "@/lib/lookups"
import type { ServerTableQuery } from "@/lib/table-pagination"
import {
  advanceStageAction,
  listFunnelStagePage,
  type OpportunityListRow,
} from "./actions"
import {
  requiresApprovalForTransition,
  requiresTransitionReason,
  type CustomFunnelField,
} from "@/lib/stage-gate"
import { StageAdvanceDialog } from "./stage-advance-dialog"
import { canTransition } from "./stage-transitions"

function kindAccent(kind: string): string {
  switch (kind) {
    case "WON":
      return "bg-success"
    case "LOST":
      return "bg-destructive"
    case "PARKED":
      return "bg-warning"
    default:
      return "bg-info"
  }
}

type Stage = FunnelWithStages["stages"][number]

/** Inner content of an opportunity card — shared by the live card and the
 * drag overlay. */
export function FunnelBoardCardBody({ c, sortId }: { c: OpportunityListRow; sortId?: string }) {
  const primaryDateText = sortId === "updatedAt"
    ? (c.updatedAt ? `Updated ${formatDate(c.updatedAt)}` : "No update date")
    : sortId === "createdAt"
      ? (c.createdAt ? `Created ${formatDate(c.createdAt)}` : "No created date")
      : sortId === "awardDate"
        ? (c.awardDate ? `Awarded ${formatDate(c.awardDate)}` : "No award date")
        : c.awardDate
          ? `Awarded ${formatDate(c.awardDate)}`
          : (c.expectedCloseDate ? `Est. close ${formatDate(c.expectedCloseDate)}` : "No close date")
  const dateTooltip = [
    c.awardDate ? `Awarded ${formatDate(c.awardDate)}` : null,
    c.expectedCloseDate ? `Est. close ${formatDate(c.expectedCloseDate)}` : null,
    c.updatedAt ? `Updated ${formatDate(c.updatedAt)}` : null,
  ].filter(Boolean).join(" · ") || undefined
  return (
    <>
      <Link href={`/funnel/${c.id}`} className="block truncate text-sm font-medium hover:underline">{c.name}</Link>
      {c.projectCode ? <ProjectCodeLink code={c.projectCode} className="mt-0.5 block truncate break-normal" /> : null}
      <p className="truncate text-xs text-muted-foreground"><RecordReference href={`/accounts/${c.accountId}`} label={c.accountName} available={c.accountCanView} /></p>
      <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-semibold tabular-nums">
          <DealValue row={c} />
        </span>
        <span className="max-w-[45%] min-w-0 truncate text-right text-xs text-muted-foreground" title={`Salesperson: ${c.ownerName ?? "Not set"}`}>
          {c.ownerName ?? "Not set"}
        </span>
      </div>
      <div className="mt-2 flex min-w-0 items-center justify-between gap-2 border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground tabular-nums" title={dateTooltip}>
        <span className="flex min-w-0 items-center gap-1 truncate">
          <Calendar className="size-3 shrink-0" aria-hidden />
          {primaryDateText}
        </span>
        {c.hasPendingStageApproval ? (
          <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px] font-medium text-warning">
            Pending approval
          </Badge>
        ) : null}
      </div>
    </>
  )
}

const CardBody = FunnelBoardCardBody

function DraggableCard({
  c,
  draggable,
  sortId,
}: {
  c: OpportunityListRow
  draggable: boolean
  sortId?: string
}) {
  const canDrag = draggable && !c.hasPendingStageApproval
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: c.id,
    data: { stageId: c.stageId },
    disabled: !canDrag,
  })

  // Read-only users or deals awaiting stage approval keep a navigable card without drag handles.
  const dragProps = canDrag ? { ...attributes, ...listeners } : {}

  return (
    <Card
      ref={canDrag ? setNodeRef : undefined}
      className={cn(
        "gap-0 py-0 transition-colors hover:border-primary/50",
        isDragging && "opacity-40"
      )}
      {...dragProps}
    >
      <CardContent className="px-3 py-3">
        {/* Separate links avoid nesting the code destination inside the deal link. */}
        <CardBody c={c} sortId={sortId} />
      </CardContent>
    </Card>
  )
}

function kindTopBorder(kind: string) {
  switch (kind) {
    case "WON":
      return "border-t-2 border-t-success"
    case "LOST":
      return "border-t-2 border-t-destructive/60"
    case "PARKED":
      return "border-t-2 border-t-warning/70"
    default:
      return "border-t-2 border-t-primary/60"
  }
}

/** Order Kanban columns with Closed Won first, then open stages descending (4a → 0e), then KIV & Closed Lost. */
export function orderBoardStages<T extends { kind: string; sortOrder: number }>(stages: readonly T[]): T[] {
  const rank = (kind: string) =>
    kind === "WON" ? 0 : kind === "OPEN" ? 1 : kind === "PARKED" ? 2 : 3
  return [...stages].sort((a, b) => {
    const ra = rank(a.kind)
    const rb = rank(b.kind)
    if (ra !== rb) return ra - rb
    if (a.kind === "OPEN" && b.kind === "OPEN") return b.sortOrder - a.sortOrder
    return a.sortOrder - b.sortOrder
  })
}

function StageColumn({
  stage,
  cards,
  draggable,
  sortId,
  total,
  valueTotalsByCurrency,
  loading,
  loadingMore,
  error,
  onMore,
}: {
  stage: Stage
  cards: OpportunityListRow[]
  draggable: boolean
  sortId?: string
  total: number
  valueTotalsByCurrency: Array<{currency: string; total: string}>
  loading: boolean
  loadingMore: boolean
  error: boolean
  onMore: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: stage.id,
    data: { stageId: stage.id },
    disabled: !draggable,
  })

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex w-72 shrink-0 flex-col gap-2.5 rounded-lg border bg-muted/35 p-3 transition-colors",
        kindTopBorder(stage.kind),
        isOver && "bg-primary/10 ring-2 ring-primary/40"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", kindAccent(stage.kind))} />
          <span className="min-w-0 truncate text-sm font-semibold" title={stage.name}>{stage.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {formatPercent(stage.probability)}
          </span>
        </div>
        <span className="rounded-full bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
          {total}
        </span>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-b border-border/50 pb-2 text-xs text-muted-foreground tabular-nums">
        <span title="Deal value (excl. tax) across all matching deals in this stage">Total (excl. tax)</span>
        <div className="text-right font-medium text-foreground/85">
          {valueTotalsByCurrency.length ? valueTotalsByCurrency.map(bucket => <p key={bucket.currency}>{formatMoney(bucket.total, bucket.currency)}</p>) : <p className="text-muted-foreground">—</p>}
        </div>
      </div>

      <div className="flex min-h-2 flex-col gap-2">
        {cards.map((c) => (
          <DraggableCard
            key={c.id}
            c={c}
            draggable={draggable}
            sortId={sortId}
          />
        ))}
        {cards.length < total ? (
          <Button type="button" variant="outline" size="sm" className="w-full" disabled={loadingMore} onClick={onMore}>
            {loadingMore ? "Loading…" : `Show 25 more (${total - cards.length} remaining)`}
          </Button>
        ) : null}
        {loading ? <p className="py-6 text-center text-xs text-muted-foreground">Loading…</p> : null}
        {error ? <Button type="button" variant="outline" size="sm" onClick={onMore}>Retry loading</Button> : null}
        {!loading && !error && cards.length === 0 ? (
          <p className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
            No deals
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function OpportunitiesBoard({
  query,
  pipelines,
  selectedPipelineId,
  canAdvance,
  customFieldDefs = [],
}: {
  query: ServerTableQuery
  pipelines: FunnelWithStages[]
  selectedPipelineId?: string
  /** When false the board is read-only: cards aren't draggable and drops are
   * ignored, so a user without stage-advance can't move pipelines. */
  canAdvance: boolean
  /** Tenant custom-field definitions, so a gated drop can collect required fields. */
  customFieldDefs?: CustomFunnelField[]
}) {
  const router = useRouter()
  const sensors = useSensors(
    useSensor(PointerSensor, {
      // Require a small drag before activating so card links remain clickable.
      activationConstraint: { distance: 6 },
    })
  )

  const [activeId, setActiveId] = React.useState<string | null>(null)
  type StagePage = { rows: OpportunityListRow[]; total: number; valueTotalsByCurrency: Array<{currency: string; total: string}>; loadingMore?: boolean; error?: boolean }
  const [extraStagePages, setExtraStagePages] = React.useState<{
    key: string
    pages: Record<string, StagePage>
  }>({ key: "", pages: {} })
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const queryClient = useAppQueryClient()
  const [scrollEdges, setScrollEdges] = React.useState({ left: false, right: false })
  // Controlled stage-advance dialog, opened when a drop targets a gated stage.
  const [gated, setGated] = React.useState<{
    funnelId: string
    currentStageId: string
    targetStageId: string
  } | null>(null)

  const defaultFunnel =
    (selectedPipelineId ? pipelines.find((f) => f.id === selectedPipelineId) : undefined) ??
    pipelines.find((f) => f.isDefault) ??
    pipelines[0] ??
    null

  const stages = React.useMemo(
    () => (defaultFunnel ? orderBoardStages(defaultFunnel.stages) : []),
    [defaultFunnel]
  )
  const activeSortId = query.sorting[0]?.id
  const queryKey = JSON.stringify({ search: query.search, sorting: query.sorting, filters: query.filters, filterTree: query.filterTree })
  const stageQuery = React.useMemo<ServerTableQuery>(() => ({
    ...JSON.parse(queryKey) as Pick<ServerTableQuery, "search" | "sorting" | "filters" | "filterTree">,
    pageIndex: 0, pageSize: 25,
  }), [queryKey])
  const stageIds = stages.map((stage) => stage.id).join(",")

  const boardQueryKey = React.useMemo(
    () => JSON.stringify({ stageIds, queryKey }),
    [stageIds, queryKey]
  )
  const stagesQuery = useAppQuery({
    queryKey: ["funnel-board-stages", stageIds, queryKey],
    queryFn: async () => {
      const entries = await Promise.all(
        stageIds
          .split(",")
          .filter(Boolean)
          .map(async (stageId): Promise<[string, StagePage]> => {
            try {
              return [stageId, await listFunnelStagePage({ ...stageQuery, stageId })]
            } catch {
              return [stageId, { rows: [], total: 0, valueTotalsByCurrency: [], error: true }]
            }
          })
      )
      return Object.fromEntries(entries) as Record<string, StagePage>
    },
    staleTime: 0,
  })
  const stagePages = React.useMemo<Record<string, StagePage>>(
    () => ({
      ...(stagesQuery.data ?? {}),
      ...(extraStagePages.key === boardQueryKey ? extraStagePages.pages : {}),
    }),
    [stagesQuery.data, extraStagePages, boardQueryKey]
  )
  const loadedCards = React.useMemo(
    () => Object.values(stagePages).flatMap((page) => page.rows),
    [stagePages]
  )
  // Optimistic card placement: on drop we move the card immediately and let
  // advanceStageAction() reconcile via router.refresh(). useOptimistic reverts
  // to `data` automatically when the transition settles, so a rejected move
  // (or one that only queued an approval) rolls back on its own.
  const [optimisticData, moveCard] = React.useOptimistic(
    loadedCards,
    (
      state: OpportunityListRow[],
      move: { id: string; targetStageId: string }
    ) =>
      state.map((o) =>
        o.id === move.id ? { ...o, stageId: move.targetStageId } : o
      )
  )
  const reloadBoard = React.useCallback(() => {
    setExtraStagePages({ key: "", pages: {} })
    void queryClient.invalidateQueries({ queryKey: ["funnel-board-stages"] })
  }, [queryClient])

  async function loadMore(stageId: string) {
    const current = stagePages[stageId]
    if (current?.loadingMore) return
    setExtraStagePages((prev) => {
      const base = prev.key === boardQueryKey ? prev.pages : {}
      const existing = base[stageId] ?? stagePages[stageId] ?? { rows: [], total: 0, valueTotalsByCurrency: [] }
      return {
        key: boardQueryKey,
        pages: { ...base, [stageId]: { ...existing, loadingMore: true, error: false } },
      }
    })
    try {
      const page = await listFunnelStagePage({ ...stageQuery, stageId, pageIndex: Math.floor((current?.rows.length ?? 0) / 25) })
      setExtraStagePages((prev) => {
        const base = prev.key === boardQueryKey ? prev.pages : {}
        const priorRows = (base[stageId] ?? stagePages[stageId])?.rows ?? []
        return {
          key: boardQueryKey,
          pages: { ...base, [stageId]: { ...page, rows: [...priorRows, ...page.rows], loadingMore: false } },
        }
      })
    } catch {
      setExtraStagePages((prev) => {
        const base = prev.key === boardQueryKey ? prev.pages : {}
        const existing = base[stageId] ?? stagePages[stageId] ?? { rows: [], total: 0, valueTotalsByCurrency: [] }
        return {
          key: boardQueryKey,
          pages: { ...base, [stageId]: { ...existing, loadingMore: false, error: true } },
        }
      })
    }
  }

  const updateScrollEdges = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setScrollEdges({
      left: el.scrollLeft > 2,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
    })
  }, [])

  const attachScrollRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el
      if (!el) return
      updateScrollEdges()
      if (typeof ResizeObserver === "undefined") return
      const observer = new ResizeObserver(updateScrollEdges)
      observer.observe(el)
      for (const child of el.children) observer.observe(child)
      return () => {
        observer.disconnect()
      }
    },
    [updateScrollEdges]
  )

  function scrollStages(direction: -1 | 1) {
    const el = scrollRef.current
    if (!el) return
    el.scrollBy({ left: direction * Math.max(288, el.clientWidth * 0.75), behavior: "smooth" })
  }

  // Only show deals that live on this funnel, bucketed by stage.
  const byStage = React.useMemo(() => {
    const map = new Map<string, OpportunityListRow[]>()
    for (const s of stages) map.set(s.id, [])
    if (defaultFunnel) {
      for (const o of optimisticData) {
        if (o.pipelineId !== defaultFunnel.id) continue
        const bucket = map.get(o.stageId)
        if (bucket) bucket.push(o)
      }
    }
    return map
  }, [stages, optimisticData, defaultFunnel])

  const activeCard = React.useMemo(
    () =>
      activeId ? optimisticData.find((o) => o.id === activeId) ?? null : null,
    [activeId, optimisticData]
  )

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id))
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null)
    // Fail-closed: ignore drops entirely for read-only users.
    if (!canAdvance) return
    const { active, over } = event
    if (!over) return

    const funnelId = String(active.id)
    const targetStageId = String(over.id)
    const fromStageId = active.data.current?.stageId as string | undefined
    const card = loadedCards.find((o) => o.id === funnelId)
    if (card?.hasPendingStageApproval) {
      toast.error("This deal has a pending stage approval request. Cancel or decide it before moving stages.")
      return
    }

    // Dropped on its own column — nothing to do.
    if (targetStageId === fromStageId) return

    const fromStage = stages.find((s) => s.id === fromStageId)
    const toStage = stages.find((s) => s.id === targetStageId)
    if (!fromStage || !toStage) return

    // Reject illegal moves up front so the board matches the server's rules.
    if (!canTransition(fromStage, toStage)) {
      toast.error("That stage move isn't allowed")
      return
    }

    // Approval- or reason-gated transition: open dialog before moving.
    if (
      requiresCommitSetup(fromStage, toStage, stages) ||
      requiresApprovalForTransition(fromStage, toStage, stages) ||
      requiresTransitionReason(fromStage, toStage)
    ) {
      setGated({
        funnelId,
        currentStageId: fromStageId ?? "",
        targetStageId,
      })
      return
    }

    // Move the card now (optimistic), then advance on the server. On failure
    // we surface the error and the transition unwinds the optimistic move; on
    // success router.refresh() reconciles against the authoritative data.
    React.startTransition(async () => {
      moveCard({ id: funnelId, targetStageId })
      const res = await advanceStageAction({
        funnelId,
        targetStageId,
        skipPpvvc: toStage.kind === "WON",
      })
      if (!res.ok) {
        showActionError(res)
        return
      }
      toast.success(res.data.moved ? "Moved" : "Sent for approval")
      reloadBoard()
      router.refresh()
    })
  }

  if (!defaultFunnel) {
    return (
      <p className="text-sm text-muted-foreground">
        No funnel configured. Ask an admin to set one up.
      </p>
    )
  }

  return (
    <>
      <DndContext
        id="funnel-board"
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveId(null)}
      >
        <div className="relative min-w-0 max-w-full">
          <div
            ref={attachScrollRef}
            role="region"
            aria-label="Sales funnel stages"
            tabIndex={0}
            onScroll={updateScrollEdges}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault()
                scrollStages(event.key === "ArrowLeft" ? -1 : 1)
              }
            }}
            className="flex w-full min-w-0 gap-4 overflow-x-auto scroll-smooth pb-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {stages.map((stage) => (
              <StageColumn
                key={stage.id}
                stage={stage}
                cards={byStage.get(stage.id) ?? []}
                draggable={canAdvance}
                sortId={activeSortId}
                total={stagePages[stage.id]?.total ?? 0}
                valueTotalsByCurrency={stagePages[stage.id]?.valueTotalsByCurrency ?? []}
                loading={!stagePages[stage.id]}
                loadingMore={!!stagePages[stage.id]?.loadingMore}
                error={!!stagePages[stage.id]?.error}
                onMore={() => loadMore(stage.id)}
              />
            ))}
          </div>
          {!activeId && scrollEdges.left ? (
            <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-14 bg-gradient-to-r from-background/80 to-transparent pl-1.5">
              <Button type="button" variant="outline" size="icon-lg" className="pointer-events-auto sticky top-[45svh] rounded-full border-border/70 bg-background/95 shadow-lg shadow-black/10 backdrop-blur-sm transition-transform hover:scale-105 hover:bg-background dark:shadow-black/30" aria-label="Scroll stages left" title="Scroll stages left" onClick={() => scrollStages(-1)}>
                <ChevronLeft className="size-5" />
              </Button>
            </div>
          ) : null}
          {!activeId && scrollEdges.right ? (
            <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-14 bg-gradient-to-l from-background/80 to-transparent pr-1.5 text-right">
              <Button type="button" variant="outline" size="icon-lg" className="pointer-events-auto sticky top-[45svh] rounded-full border-border/70 bg-background/95 shadow-lg shadow-black/10 backdrop-blur-sm transition-transform hover:scale-105 hover:bg-background dark:shadow-black/30" aria-label="Scroll stages right" title="Scroll stages right" onClick={() => scrollStages(1)}>
                <ChevronRight className="size-5" />
              </Button>
            </div>
          ) : null}
        </div>

        <DragOverlay>
          {activeCard ? (
            <Card className="w-64 gap-0 border-primary/50 py-0 shadow-lg">
              <CardContent className="px-3 py-3">
                <CardBody c={activeCard} sortId={activeSortId} />
              </CardContent>
            </Card>
          ) : null}
        </DragOverlay>
      </DndContext>

      {gated ? (
        <StageAdvanceDialog
          key={`${gated.funnelId}-${gated.targetStageId}`}
          funnelId={gated.funnelId}
          currentStageId={gated.currentStageId}
          stages={stages}
          initialTargetStageId={gated.targetStageId}
          customFieldDefs={customFieldDefs}
          customValues={
            loadedCards.find((c) => c.id === gated.funnelId)?.customFields ?? {}
          }
          skipPpvvc={stages.find((s) => s.id === gated.targetStageId)?.kind === "WON"}
          open
          onOpenChange={(o) => {
            if (!o) { setGated(null); reloadBoard() }
          }}
        />
      ) : null}
    </>
  )
}
