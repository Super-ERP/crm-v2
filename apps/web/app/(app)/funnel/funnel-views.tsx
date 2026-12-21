"use client"

import * as React from "react"
import { UserIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { FunnelWithStages } from "@/lib/lookups"
import type { CustomFunnelField } from "@/lib/stage-gate"
import type { OpportunityListRow } from "./actions"
import type { ServerTableQuery } from "@/lib/table-pagination"
import { OpportunitiesBoard } from "./funnels-board"
import { OpportunitiesTable } from "./funnels-table"

export function FunnelViews({ initialPage, filterOptions, pipelines, canAdvance, customFieldDefs, memberId, newButton }: {
  initialPage: { rows: OpportunityListRow[]; total: number }
  filterOptions: {
    expectedCloseYears: Array<{ value: string; label: string }>;
    awardYears: Array<{ value: string; label: string }>;
    accounts: Array<{ value: string; label: string }>; opportunities: Array<{ value: string; label: string }>;
    funnels: Array<{ value: string; label: string }>; accountOwners: Array<{ value: string; label: string }>;
    owners: Array<{ value: string; label: string }>; stages: Array<{ value: string; label: string }>;
  }
  pipelines: FunnelWithStages[]
  canAdvance: boolean
  customFieldDefs: CustomFunnelField[]
  memberId: string | null
  newButton?: React.ReactNode
}) {
  const [view, setView] = React.useState("board")
  const [myDealsOnly, setMyDealsOnly] = React.useState(false)
  const [selectedPipelineId, setSelectedPipelineId] = React.useState(
    () => pipelines.find((pipeline) => pipeline.isDefault)?.id ?? pipelines[0]?.id ?? ""
  )
  const showMyDealsToggle = Boolean(memberId && filterOptions.owners.length > 1)
  const scopedOwnerId = myDealsOnly && memberId ? memberId : null

  const leading = (
    <>
      <Tabs value={view} onValueChange={setView}>
        <TabsList className="h-8">
          <TabsTrigger value="board">Board</TabsTrigger>
          <TabsTrigger value="list">List</TabsTrigger>
        </TabsList>
      </Tabs>
      {showMyDealsToggle ? (
        <Button
          type="button"
          size="sm"
          variant={myDealsOnly ? "default" : "outline"}
          className="h-8"
          aria-pressed={myDealsOnly}
          onClick={() => setMyDealsOnly((v) => !v)}
        >
          <UserIcon className="size-3.5" />
          My deals
        </Button>
      ) : null}
      {view === "board" && pipelines.length > 1 ? (
        <Select
          value={selectedPipelineId}
          onValueChange={(value) => setSelectedPipelineId(value ?? "")}
          items={pipelines.map((pipeline) => ({ value: pipeline.id, label: pipeline.name }))}
        >
          <SelectTrigger aria-label="Sales pipeline" className="w-[min(14rem,100%)]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {pipelines.map((pipeline) => (
              <SelectItem key={pipeline.id} value={pipeline.id}>
                {pipeline.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </>
  )

  return (
    <OpportunitiesTable
      key={scopedOwnerId ?? "all"}
      initialPage={initialPage}
      filterOptions={filterOptions}
      leading={leading}
      toolbar={newButton}
      scopedOwnerId={scopedOwnerId}
      renderBoard={view === "board" ? (_filteredRows, query: ServerTableQuery) => {
        const effectiveQuery: ServerTableQuery = scopedOwnerId
          ? {
              ...query,
              filters: [
                ...(query.filters ?? []).filter((f) => f.id !== "ownerMemberId"),
                { id: "ownerMemberId", value: { type: "relation", value: [scopedOwnerId] } },
              ],
            }
          : query
        return (
          <OpportunitiesBoard
            key={JSON.stringify({ pipeline: selectedPipelineId, search: effectiveQuery.search, sorting: effectiveQuery.sorting, filters: effectiveQuery.filters, filterTree: effectiveQuery.filterTree })}
            query={effectiveQuery}
            pipelines={pipelines}
            selectedPipelineId={selectedPipelineId}
            canAdvance={canAdvance}
            customFieldDefs={customFieldDefs}
          />
        )
      } : undefined}
    />
  )
}
