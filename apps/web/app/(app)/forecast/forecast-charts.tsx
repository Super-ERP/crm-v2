"use client"

import * as React from "react"
import {
  Bar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { formatMoney, formatMoneyCompact, formatMonth } from "@/lib/format"
import type { ForecastRow, PipelineSummaryRow } from "./actions"

function monthLabel(value: string | null): string {
  const label = formatMonth(value)
  return label === "—" ? "Unscheduled" : label
}

const weightedConfig = {
  weightedValue: {
    label: "Probability-weighted value",
    color: "var(--primary)",
  },
  recognizedValue: {
    label: "Our weighted share",
    color: "var(--chart-2)",
  },
} satisfies ChartConfig

const stageConfig = {
  weightedAmount: {
    label: "Probability-weighted value",
    color: "var(--primary)",
  },
} satisfies ChartConfig

type MonthDatum = {
  sortKey: string
  month: string
  weightedValue: number
  /** Weighted value × the entity's recognized % (its own cut on interco deals). */
  recognizedValue: number
}
type StageDatum = {
  sortOrder: number
  stage: string
  stageCode: string
  weightedAmount: number
  opportunityCount: number
}

export function ForecastCharts({
  rows,
  pipeline,
}: {
  rows: ForecastRow[]
  pipeline: PipelineSummaryRow[]
}) {
  // Chart 1 — weighted forecast grouped by forecast_month, kept per currency so
  // amounts in different currencies are never summed (no implicit FX), mirroring
  // v_pipeline_summary's per-currency grouping.
  const monthByCurrency = React.useMemo(() => {
    const byCur = new Map<string, Map<string, MonthDatum>>()
    for (const r of rows) {
      const currency = r.currency ?? "MYR"
      const map = byCur.get(currency) ?? new Map<string, MonthDatum>()
      const sortKey = r.forecastMonth ?? "~~~" // push unscheduled to the end
      const existing = map.get(sortKey) ?? {
        sortKey,
        month: monthLabel(r.forecastMonth),
        weightedValue: 0,
        recognizedValue: 0,
      }
      existing.weightedValue += Number(r.weightedValue ?? 0)
      existing.recognizedValue += Number(r.recognizedWeightedValue ?? 0)
      map.set(sortKey, existing)
      byCur.set(currency, map)
    }
    const out = new Map<string, MonthDatum[]>()
    for (const [currency, map] of byCur) {
      out.set(
        currency,
        [...map.values()].sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      )
    }
    return out
  }, [rows])

  // Chart 2 — weighted value per stage, kept per currency, from the same rows as
  // the rest of the page. The pipeline summary only supplies the stage order;
  // stages it does not know (inbound deals) go last.
  const stageByCurrency = React.useMemo(() => {
    const order = new Map<string, number>()
    for (const p of pipeline) {
      const key = p.stageName ?? p.stageCode ?? "—"
      order.set(key, Math.min(order.get(key) ?? p.sortOrder, p.sortOrder))
    }
    const byCur = new Map<string, Map<string, StageDatum>>()
    for (const r of rows) {
      const currency = r.currency ?? "MYR"
      const map = byCur.get(currency) ?? new Map<string, StageDatum>()
      const key = r.stageName ?? r.stageCode ?? "—"
      const existing = map.get(key) ?? {
        sortOrder: order.get(key) ?? Number.MAX_SAFE_INTEGER,
        stage: key,
        stageCode: r.stageCode ?? key,
        weightedAmount: 0,
        opportunityCount: 0,
      }
      existing.weightedAmount += Number(r.weightedValue ?? 0)
      existing.opportunityCount += 1
      map.set(key, existing)
      byCur.set(currency, map)
    }
    const out = new Map<string, StageDatum[]>()
    for (const [currency, map] of byCur) {
      out.set(
        currency,
        [...map.values()].sort((a, b) => a.sortOrder - b.sortOrder)
      )
    }
    return out
  }, [rows, pipeline])

  const currencies = React.useMemo(() => {
    const set = new Set<string>()
    for (const c of monthByCurrency.keys()) set.add(c)
    for (const c of stageByCurrency.keys()) set.add(c)
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [monthByCurrency, stageByCurrency])

  if (currencies.length === 0) {
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>By expected month</CardDescription>
            <CardTitle>Weighted forecast</CardTitle>
          </CardHeader>
          <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
            <p className="flex h-[260px] items-center justify-center text-sm text-muted-foreground">
              No scheduled forecast to chart.
            </p>
          </CardContent>
        </Card>
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>By stage · ordered by funnel sequence</CardDescription>
            <CardTitle>Funnel weighted amount</CardTitle>
          </CardHeader>
          <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
            <p className="flex h-[260px] items-center justify-center text-sm text-muted-foreground">
              No funnel stages to chart.
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {currencies.map((currency) => {
        const byMonth = monthByCurrency.get(currency) ?? []
        const byStage = stageByCurrency.get(currency) ?? []
        const hasMonths = byMonth.length > 0
        const hasStages = byStage.length > 0

        return (
          <div key={currency} className="grid gap-4 lg:grid-cols-2">
            <Card className="@container/card">
              <CardHeader>
                <CardDescription>By expected month · {currency}</CardDescription>
                <CardTitle>Weighted forecast</CardTitle>
              </CardHeader>
              <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
                {hasMonths ? (
                  <ChartContainer
                    config={weightedConfig}
                    className="aspect-auto h-[260px] w-full"
                  >
                    <BarChart data={byMonth} margin={{ left: 12, right: 12 }}>
                      <CartesianGrid vertical={false} />
                      <XAxis
                        dataKey="month"
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        minTickGap={16}
                      />
                      <YAxis
                        tickLine={false}
                        axisLine={false}
                        width={64}
                        tickFormatter={(v) => formatMoneyCompact(Number(v), currency)}
                      />
                      <ChartTooltip
                        cursor={false}
                        content={
                          <ChartTooltipContent
                            indicator="dot"
                            formatter={(value) => (
                              <span className="font-mono font-medium tabular-nums">
                                {formatMoney(Number(value), currency)}
                              </span>
                            )}
                          />
                        }
                      />
                      <Bar
                        dataKey="weightedValue"
                        fill="var(--color-weightedValue)"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="recognizedValue"
                        fill="var(--color-recognizedValue)"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <p className="flex h-[260px] items-center justify-center text-sm text-muted-foreground">
                    No scheduled forecast to chart.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card className="@container/card">
              <CardHeader>
                <CardDescription>
                  By stage · ordered by funnel sequence · {currency}
                </CardDescription>
                <CardTitle>Funnel weighted amount</CardTitle>
              </CardHeader>
              <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
                <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label={`Stage names and weighted values (${currency})`}>{byStage.map(stage => <li key={stage.stage}>{stage.stageCode}: {stage.stage} · {formatMoney(stage.weightedAmount, currency)}</li>)}</ul>
                {hasStages ? (
                  <ChartContainer
                    config={stageConfig}
                    className="aspect-auto h-[260px] w-full"
                  >
                    <BarChart data={byStage} margin={{ left: 12, right: 12 }}>
                      <CartesianGrid vertical={false} />
                      <XAxis
                        dataKey="stageCode"
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        minTickGap={4}
                        interval={0}
                      />
                      <YAxis
                        tickLine={false}
                        axisLine={false}
                        width={64}
                        tickFormatter={(v) => formatMoneyCompact(Number(v), currency)}
                      />
                      <ChartTooltip
                        cursor={false}
                        content={
                          <ChartTooltipContent
                            indicator="dot"
                            formatter={(value, _name, item) => (
                              <div className="flex flex-1 justify-between gap-3 leading-none">
                                <span className="text-muted-foreground">
                                  {item?.payload?.opportunityCount ?? 0} funnel{item?.payload?.opportunityCount === 1 ? "" : "s"}
                                </span>
                                <span className="font-mono font-medium tabular-nums">
                                  {formatMoney(Number(value), currency)}
                                </span>
                              </div>
                            )}
                          />
                        }
                      />
                      <Bar
                        dataKey="weightedAmount"
                        fill="var(--color-weightedAmount)"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <p className="flex h-[260px] items-center justify-center text-sm text-muted-foreground">
                    No funnel stages to chart.
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        )
      })}
    </div>
  )
}
