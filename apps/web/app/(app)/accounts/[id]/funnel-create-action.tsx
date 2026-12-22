"use client"

import { useId, useState } from "react"
import Link from "next/link"
import { Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

/** Never infer a deal from reader ordering, even for an Account's empty related lists. */
export function FunnelCreateAction({ funnels, accountId, kind, billToAccountId }: {
  funnels: Array<{funnelId: string; name: string}>
  accountId: string
  kind: "project" | "quotation"
  billToAccountId?: string
}) {
  const id = useId()
  const [selected, setSelected] = useState("")
  const funnel = funnels.find(row => row.funnelId === selected)
  const items = funnels.map(row => ({ value: row.funnelId, label: row.name }))
  const href = funnel
    ? kind === "project"
      ? `/projects?new=1&funnelId=${funnel.funnelId}&accountId=${accountId}`
      : `/quotations/new?funnelId=${funnel.funnelId}${billToAccountId ? `&billToAccountId=${billToAccountId}` : ""}`
    : null
  return <div className="flex flex-wrap items-end gap-2 text-left">
    <div className="grid min-w-0 max-w-full gap-1 text-xs">
      <label htmlFor={id}>Choose Funnel for new {kind}</label>
      <Select
        value={selected || null}
        onValueChange={(next) => setSelected(next ?? "")}
        items={items}
      >
        <SelectTrigger
          id={id}
          width="full"
          className="min-w-[12rem]"
          aria-label={`Choose Funnel for new ${kind}`}
        >
          <SelectValue placeholder="Select a Funnel…">
            {funnel ? funnel.name : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {funnels.map(row => (
            <SelectItem key={row.funnelId} value={row.funnelId}>
              {row.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
    {href ? <Button size="sm" nativeButton={false} render={<Link href={href} />}><Plus className="size-4" />New {kind}</Button> : <Button size="sm" disabled><Plus className="size-4" />New {kind}</Button>}
  </div>
}
