import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "./ui/table"
import { formatAccounting, toCents } from "@/lib/format"
import { summarizeMilestonesByAccount, summarizeMilestonesByProduct } from "@/lib/billing-schedule"

type Line = { key: string; label: string; scopeCents: number | null; scheduledCents: number; productId?: string }

const numeric = "text-right whitespace-nowrap tabular-nums"

function BalanceTable({ title, subject, lines, currency, showScope }: {
  title: string
  subject: string
  lines: Line[]
  currency: string
  showScope: boolean
}) {
  const scope = lines.reduce((sum, line) => sum + (line.scopeCents ?? 0), 0)
  const scheduled = lines.reduce((sum, line) => sum + line.scheduledCents, 0)
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="overflow-hidden rounded-md border">
        <Table className={showScope ? "min-w-[30rem] text-xs" : "text-xs"}>
          <TableHeader>
            <TableRow>
              <TableHead className="h-8 w-2/5">{subject}</TableHead>
              {showScope ? <TableHead className="h-8 text-right">Deal Scope ({currency})</TableHead> : null}
              <TableHead className="h-8 text-right">Scheduled ({currency})</TableHead>
              {showScope ? <TableHead className="h-8 text-right">Difference</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map(line => {
              const difference = line.scheduledCents - (line.scopeCents ?? 0)
              return (
                <TableRow key={line.key} data-product-balance={line.productId}>
                  <TableCell className="py-1.5">{line.label}</TableCell>
                  {showScope ? <TableCell className={`${numeric} py-1.5`}>{line.scopeCents === null ? "—" : formatAccounting(line.scopeCents)}</TableCell> : null}
                  <TableCell className={`${numeric} py-1.5`}>{formatAccounting(line.scheduledCents)}</TableCell>
                  {showScope ? <TableCell className={`${numeric} py-1.5 ${difference ? "text-warning" : "text-muted-foreground"}`}>{formatAccounting(difference)}</TableCell> : null}
                </TableRow>
              )
            })}
          </TableBody>
          <TableFooter className="bg-transparent">
            <TableRow>
              <TableCell className="py-1.5">Total</TableCell>
              {showScope ? <TableCell className={`${numeric} py-1.5`}>{formatAccounting(scope)}</TableCell> : null}
              <TableCell className={`${numeric} py-1.5`}>{formatAccounting(scheduled)}</TableCell>
              {showScope ? <TableCell className={`${numeric} py-1.5 ${scheduled !== scope ? "text-warning" : ""}`}>{formatAccounting(scheduled - scope)}</TableCell> : null}
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </div>
  )
}

/**
 * Guide only: how the plan splits by product and by subaccount. Each table is
 * left out when it would say nothing, i.e. no milestone names a product, or
 * everything belongs to one customer.
 */
export function MilestoneBalances({ rows, products, accounts, currency = "MYR", fallbackAccountName, defaultAccountId }: {
  rows: readonly { amount: string; opportunityProductId?: string | null; accountId?: string | null }[]
  products: readonly { id: string; description: string; accountId?: string | null; totalPrice: string }[]
  accounts: readonly { id: string; name: string }[]
  currency?: string
  fallbackAccountName: string
  defaultAccountId?: string | null
}) {
  const productIds = new Set(products.map(product => product.id))
  const wholeDeal = rows.filter(row => !row.opportunityProductId || !productIds.has(row.opportunityProductId))
  const productLines: Line[] =
    wholeDeal.length < rows.length
      ? [
          ...summarizeMilestonesByProduct(rows, products).map(item => ({
            key: item.productId,
            productId: item.productId,
            label: item.description,
            scopeCents: item.productCents,
            scheduledCents: item.milestoneCents,
          })),
          ...(wholeDeal.length
            ? [{ key: "whole-deal", label: "Whole deal (no product)", scopeCents: null, scheduledCents: wholeDeal.reduce((sum, row) => sum + toCents(row.amount), 0) }]
            : []),
        ]
      : []
  const accountLines: Line[] =
    accounts.length > 1 || products.length
      ? summarizeMilestonesByAccount(rows, products, accounts, fallbackAccountName, defaultAccountId).map(item => ({
          key: item.accountId ?? "unassigned",
          label: item.accountName,
          scopeCents: item.productCents,
          scheduledCents: item.milestoneCents,
        }))
      : []
  if (!productLines.length && accountLines.length < 2) return null
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {productLines.length ? <BalanceTable title="Per-Product Balance (excl. tax)" subject="Product" lines={productLines} currency={currency} showScope /> : null}
      {accountLines.length > 1 ? <BalanceTable title="Per-Subaccount Balance (excl. tax)" subject="Subaccount" lines={accountLines} currency={currency} showScope={products.length > 0} /> : null}
    </div>
  )
}
