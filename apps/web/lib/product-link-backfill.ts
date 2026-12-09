import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/** Same id scheme the Salesforce importer used (Super-ERP crm-v2 db/import/plan.ts). */
export function migrationId(tenant: string, object: string, sourceId: string): string {
  const bytes = createHash("sha256").update(JSON.stringify(["salesforce-v2", tenant, object, sourceId])).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const SOURCE_STATUSES = new Set(["approved", "sent", "won"])

/** Won Funnel: its Won quotation. Otherwise the Primary; a Draft or Rejected Primary is flagged. */
export function chooseSourceQuotation(
  funnel: { status: string; primaryQuotationId: string | null },
  quotes: readonly { id: string; status: string; isPrimary: boolean }[]
): { quotationId: string | null; note: string | null } {
  if (funnel.status === "won") {
    const won = quotes.filter(q => q.status === "won")
    const pick = won.find(q => q.id === funnel.primaryQuotationId) ?? won.find(q => q.isPrimary) ?? won[0]
    if (pick) return { quotationId: pick.id, note: pick.id === funnel.primaryQuotationId ? null : "won-not-primary" }
  }
  const primary = quotes.find(q => q.id === funnel.primaryQuotationId)
  if (primary) return { quotationId: primary.id, note: SOURCE_STATUSES.has(primary.status) ? null : "ineligible-primary" }
  return { quotationId: null, note: "no-source-quotation" }
}

export type LinkTier = "single" | "line" | "salesforce" | "review"

export function linkMilestone(
  milestone: { id: string; quotationLineItemId: string | null; sfLineItemIds: readonly string[] },
  products: readonly { id: string; quotationLineItemId: string | null }[]
): { productId: string | null; tier: LinkTier } {
  if (products.length === 1) return { productId: products[0].id, tier: "single" }
  const byLine = (lineId: string | null) => (lineId ? products.find(p => p.quotationLineItemId === lineId) : undefined)
  const line = byLine(milestone.quotationLineItemId)
  if (line) return { productId: line.id, tier: "line" }
  const sf = milestone.sfLineItemIds.map(byLine).filter((p): p is NonNullable<typeof p> => !!p)
  if (new Set(sf.map(p => p.id)).size === 1) return { productId: sf[0].id, tier: "salesforce" }
  return { productId: null, tier: "review" }
}

/** Minimal RFC 4180 reader: quoted fields, doubled quotes, embedded newlines. */
function readCsv(path: string): Record<string, string>[] {
  const text = readFileSync(path, "utf8").replace(/^﻿/, "")
  const records: string[][] = []
  let field = ""
  let record: string[] = []
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ",") { record.push(field); field = "" }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      record.push(field); field = ""
      if (record.some(v => v !== "")) records.push(record)
      record = []
    } else field += ch
  }
  if (field !== "" || record.length) { record.push(field); records.push(record) }
  const [header = [], ...body] = records
  return body.map(values => Object.fromEntries(header.map((h, i) => [h, values[i] ?? ""])))
}

/**
 * CRM milestone id → candidate CRM quotation line ids, following Salesforce:
 * Payment_Milestone__c.Project_Items_List__c → Payment_Forecast__c.Opportunity_Product__c
 * → QuoteLineItem.OpportunityLineItemId. The caller keeps the candidate on its source quotation.
 */
export function buildSalesforceIndex(csvDir: string, tenantId: string): Map<string, string[]> {
  const forecastProduct = new Map(
    readCsv(join(csvDir, "Payment_Forecast__c.csv")).map(r => [r.Id, r.Opportunity_Product__c])
  )
  const linesByOli = new Map<string, string[]>()
  for (const r of readCsv(join(csvDir, "QuoteLineItem.csv"))) {
    if (!r.OpportunityLineItemId) continue
    const list = linesByOli.get(r.OpportunityLineItemId) ?? []
    list.push(migrationId(tenantId, "QuoteLineItem", r.Id))
    linesByOli.set(r.OpportunityLineItemId, list)
  }
  const index = new Map<string, string[]>()
  for (const r of readCsv(join(csvDir, "Payment_Milestone__c.csv"))) {
    const oli = forecastProduct.get(r.Project_Items_List__c)
    const lines = oli ? linesByOli.get(oli) : undefined
    if (lines?.length) index.set(migrationId(tenantId, "Payment_Milestone__c", r.Id), lines)
  }
  return index
}
