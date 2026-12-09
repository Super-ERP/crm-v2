/**
 * One-time Cycle 1 data step: rebuild each Funnel's Product List from its source
 * quotation (net of tax) and link existing payment milestones to products.
 *
 *   tsx --conditions=react-server db/rebuild-products-and-link-milestones.ts --sf-dir "<Salesforce export dir>" [--out <dir>] [--apply]
 *
 * Dry run by default: everything runs, the reports are written, then each tenant's
 * transaction is rolled back. --apply commits.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { sql } from "drizzle-orm"
import { db, runInTenant, type Tx } from "@/db"
import { organization } from "@/db/schema"
import { withBusinessMutation } from "@/lib/mutation-context"
import { summarizeMilestonesByProduct } from "@/lib/billing-schedule"
import { buildSalesforceIndex, chooseSourceQuotation, linkMilestone, type LinkTier } from "@/lib/product-link-backfill"
import { syncFunnelProductsFromQuote } from "@/server/services/quote-sync"

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const apply = args.includes("--apply")
const sfDir = flag("--sf-dir")
const outDir = flag("--out") ?? "/tmp/claude-1000/p1/rebuild"
if (!sfDir) throw new Error("--sf-dir is required")

class DryRun extends Error {}

type Linked = { tenant: string; funnel: string; funnelName: string; milestone: string; title: string; amount: string; product: string; tier: LinkTier }
type Review = { tenant: string; funnel: string; funnelName: string; milestone: string; title: string; amount: string; status: string; reason: string }
type Mismatch = { tenant: string; funnel: string; funnelName: string; product: string; productTotal: string; milestoneTotal: string }
type FunnelNote = { tenant: string; funnel: string; funnelName: string; note: string; detail: string }

const linked: Linked[] = []
const review: Review[] = []
const mismatches: Mismatch[] = []
const notes: FunnelNote[] = []

const money = (cents: number) => (cents / 100).toFixed(2)

async function rebuildTenant(tx: Tx, tenant: string, sfIndex: Map<string, string[]>) {
  const funnels = await tx.execute<{ id: string; name: string; status: string; primary_quotation_id: string | null; deal_scope_mode: string | null }>(sql`
    select f.id, f.name, f.status::text as status, f.primary_quotation_id, coalesce(to_jsonb(f) ->> 'deal_scope_mode', 'synced') as deal_scope_mode
    from funnels f
    where f.tenant_id = ${tenant} and f.deleted_at is null
      and not exists (select 1 from record_void_requests r where r.tenant_id = f.tenant_id and r.entity_type = 'funnel' and r.entity_id = f.id and r.status = 'approved')
    order by f.created_at`)

  for (const funnel of funnels) {
    if (funnel.deal_scope_mode === "independent") {
      notes.push({
        tenant,
        funnel: funnel.id,
        funnelName: funnel.name,
        note: "independent-deal-scope",
        detail: "deal_scope_mode = independent; existing Deal Scope rows preserved",
      })
      continue
    }
    const quotes = await tx.execute<{ id: string; status: string; is_primary: boolean; net: string }>(sql`
      select id, status::text as status, is_primary, (coalesce(subtotal,0) - coalesce(discount_total,0))::text as net
      from quotations where tenant_id = ${tenant} and funnel_id = ${funnel.id} and deleted_at is null`)
    const source = chooseSourceQuotation(
      { status: funnel.status, primaryQuotationId: funnel.primary_quotation_id },
      quotes.map(q => ({ id: q.id, status: q.status, isPrimary: q.is_primary }))
    )
    const milestones = await tx.execute<{ id: string; title: string; amount: string; status: string; quotation_line_item_id: string | null; opportunity_product_id: string | null }>(sql`
      select m.id, m.title, m.amount::text as amount, m.status::text as status, m.quotation_line_item_id, m.opportunity_product_id
      from payment_milestones m
      where m.tenant_id = ${tenant} and m.funnel_id = ${funnel.id} and m.deleted_at is null
        and not exists (select 1 from record_void_requests r where r.tenant_id = m.tenant_id and r.entity_type = 'payment_milestone' and r.entity_id = m.id and r.status = 'approved')
      order by m.sort_order, m.created_at`)

    if (!source.quotationId) {
      if (milestones.length) notes.push({ tenant, funnel: funnel.id, funnelName: funnel.name, note: source.note ?? "no-source", detail: `${milestones.length} milestones stay unlinked` })
      for (const m of milestones) review.push({ tenant, funnel: funnel.id, funnelName: funnel.name, milestone: m.id, title: m.title, amount: m.amount, status: m.status, reason: "no source quotation" })
      continue
    }
    if (source.note) notes.push({ tenant, funnel: funnel.id, funnelName: funnel.name, note: source.note, detail: `source ${source.quotationId}, primary ${funnel.primary_quotation_id}` })

    await tx.transaction(async sp => {
      await syncFunnelProductsFromQuote(sp, tenant, funnel.id, source.quotationId!)
    })

    const products = await tx.execute<{ id: string; description: string | null; total_price: string | null; quotation_line_item_id: string | null }>(sql`
      select id, description, total_price::text as total_price, quotation_line_item_id
      from opportunity_products where tenant_id = ${tenant} and funnel_id = ${funnel.id}
      order by sort_order, id`)
    if (!products.length) {
      for (const m of milestones.filter(m => !m.opportunity_product_id)) review.push({ tenant, funnel: funnel.id, funnelName: funnel.name, milestone: m.id, title: m.title, amount: m.amount, status: m.status, reason: "source quotation has no lines" })
      continue
    }

    const tiers: Record<string, number> = {}
    for (const m of milestones) {
      if (m.opportunity_product_id && products.some(p => p.id === m.opportunity_product_id)) continue
      const result = linkMilestone(
        { id: m.id, quotationLineItemId: m.quotation_line_item_id, sfLineItemIds: sfIndex.get(m.id) ?? [] },
        products.map(p => ({ id: p.id, quotationLineItemId: p.quotation_line_item_id }))
      )
      if (!result.productId) {
        review.push({ tenant, funnel: funnel.id, funnelName: funnel.name, milestone: m.id, title: m.title, amount: m.amount, status: m.status, reason: "no single, line or Salesforce match" })
        continue
      }
      await tx.execute(sql`update payment_milestones set opportunity_product_id = ${result.productId}, updated_at = now() where id = ${m.id} and tenant_id = ${tenant}`)
      m.opportunity_product_id = result.productId
      tiers[result.tier] = (tiers[result.tier] ?? 0) + 1
      const product = products.find(p => p.id === result.productId)!
      linked.push({ tenant, funnel: funnel.id, funnelName: funnel.name, milestone: m.id, title: m.title, amount: m.amount, product: product.description ?? "", tier: result.tier })
    }

    if (milestones.length) {
      const balance = summarizeMilestonesByProduct(
        milestones.map(m => ({ amount: m.amount, opportunityProductId: m.opportunity_product_id })),
        products.map(p => ({ id: p.id, description: p.description ?? "Product", totalPrice: p.total_price ?? "0" }))
      )
      for (const item of balance) {
        if (item.milestoneCents !== item.productCents) {
          mismatches.push({ tenant, funnel: funnel.id, funnelName: funnel.name, product: item.description, productTotal: money(item.productCents), milestoneTotal: money(item.milestoneCents) })
        }
      }
    }

    await tx.execute(sql`
      insert into audit_log (tenant_id, action, entity_type, entity_id, outcome, source, metadata)
      values (${tenant}, 'product_list.rebuilt', 'funnel', ${funnel.id}, 'success', 'admin',
        ${JSON.stringify({ script: "rebuild-products-and-link-milestones", sourceQuotationId: source.quotationId, note: source.note, linked: tiers })}::jsonb)`)
  }
}

function writeCsv(name: string, rows: Record<string, string>[]) {
  const header = rows[0] ? Object.keys(rows[0]) : []
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  writeFileSync(join(outDir, name), [header.join(","), ...rows.map(r => header.map(h => esc(String(r[h] ?? ""))).join(","))].join("\n") + "\n")
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  const tenants = await db.select({ id: organization.id, name: organization.name }).from(organization)
  for (const tenant of tenants) {
    const sfIndex = buildSalesforceIndex(sfDir!, tenant.id)
    try {
      await withBusinessMutation(() =>
        runInTenant(tenant.id, async tx => {
          await rebuildTenant(tx, tenant.id, sfIndex)
          if (!apply) throw new DryRun()
        })
      )
    } catch (error) {
      if (!(error instanceof DryRun)) throw error
    }
    console.log(`${apply ? "applied" : "dry run"}: ${tenant.name}`)
  }
  writeCsv("linked.csv", linked)
  writeCsv("review.csv", review)
  writeCsv("product-mismatch.csv", mismatches)
  writeCsv("funnel-notes.csv", notes)
  const byTier = linked.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.tier]: (acc[row.tier] ?? 0) + 1 }), {})
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", linked: byTier, review: review.length, productMismatches: mismatches.length, funnelNotes: notes.length, outDir }))
  process.exit(0)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
