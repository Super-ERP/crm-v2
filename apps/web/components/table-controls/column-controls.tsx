"use client"
import * as React from "react"
import type { Table as TableInstance } from "@tanstack/react-table"
import { ArrowDown, ArrowUp, SlidersHorizontal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DIALOG_FORM_BODY_CLASS,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const PIN_OPTIONS = [
  { value: "none", label: "Unpinned" },
  { value: "left", label: "Pin left" },
  { value: "right", label: "Pin right" },
] as const

export function ColumnControls<T>({
  table,
  onReset,
  labels,
}: {
  table: TableInstance<T>
  onReset: () => void
  labels: Record<string, string>
}) {
  const [search, setSearch] = React.useState("")
  const columns = table.getAllLeafColumns()
  const order = table.getState().columnOrder
  const ordered = [...columns].sort(
    (a, b) =>
      (order.indexOf(a.id) < 0 ? columns.indexOf(a) : order.indexOf(a.id)) -
      (order.indexOf(b.id) < 0 ? columns.indexOf(b) : order.indexOf(b.id))
  )

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            <SlidersHorizontal className="size-4" />
            Columns
          </Button>
        }
      />
      <DialogContent size="wide">
        <DialogHeader>
          <DialogTitle>Table columns</DialogTitle>
          <DialogDescription>
            Choose visible columns, their order, width and pinned position. Changes are saved to your layout.
          </DialogDescription>
        </DialogHeader>
        <div className={DIALOG_FORM_BODY_CLASS}>
          <Input
            aria-label="Search table columns"
            placeholder="Search columns…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {columns.some((column) => column.id.startsWith("related.")) ? (
            <p className="text-xs text-muted-foreground">
              Related summaries include all accessible linked records. Relationship filters select parent rows; they do not narrow the summaries. Money totals stay separate by currency.
            </p>
          ) : null}
          <div className="space-y-2">
            {ordered.map((column, index) => {
              const title =
                labels[column.id] ??
                (typeof column.columnDef.header === "string"
                  ? column.columnDef.header
                  : column.id.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " "))
              if (search && !title.toLowerCase().includes(search.toLowerCase())) return null
              function move(delta: number) {
                const ids = ordered.map((c) => c.id)
                ;[ids[index], ids[index + delta]] = [ids[index + delta], ids[index]]
                table.setColumnOrder(ids)
              }
              return (
                <div key={column.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                  <label className="flex min-w-32 flex-1 cursor-pointer items-center gap-2 text-sm capitalize">
                    <Checkbox
                      checked={column.getIsVisible()}
                      disabled={!column.getCanHide()}
                      onCheckedChange={(checked) => column.toggleVisibility(checked === true)}
                    />
                    {title}
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === 0}
                    aria-label={`Move ${title} up`}
                    onClick={() => move(-1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === ordered.length - 1}
                    aria-label={`Move ${title} down`}
                    onClick={() => move(1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Input
                    className="w-20"
                    type="number"
                    min={48}
                    max={800}
                    value={Math.round(column.getSize())}
                    aria-label={`${title} width in pixels`}
                    onChange={(event) => {
                      const value = event.target.valueAsNumber
                      if (Number.isFinite(value)) {
                        table.setColumnSizing((current) => ({
                          ...current,
                          [column.id]: Math.max(48, Math.min(800, value)),
                        }))
                      }
                    }}
                  />
                  <Select
                    value={column.getIsPinned() || "none"}
                    onValueChange={(value) =>
                      column.pin(value === "none" ? false : (value as "left" | "right"))
                    }
                    items={[...PIN_OPTIONS]}
                  >
                    <SelectTrigger size="sm" className="w-28" aria-label={`${title} pinned position`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PIN_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )
            })}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="sm:mr-auto" onClick={onReset}>
            Reset column layout
          </Button>
          <DialogClose render={<Button type="button">Done</Button>} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
