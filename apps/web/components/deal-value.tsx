import { dealValue } from "@/lib/deal-value"
import { formatMoney } from "@/lib/format"

export function DealValue({ row }: { row: {
  estimatedAmount: string | null
  amount: string | null
  currency: string
} }) {
  const value = dealValue(row)
  return <span className="flex min-w-0 flex-col gap-0.5">
    <span className="tabular-nums">{value.amount === null ? "Not set" : formatMoney(value.amount, row.currency)}</span>
    {value.amount !== null ? <span className="text-xs font-normal text-muted-foreground">{value.source}</span> : null}
  </span>
}
