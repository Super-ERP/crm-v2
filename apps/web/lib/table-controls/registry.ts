import { PRODUCT_FIELD_LABELS } from "../crm-terminology"
import { tableFieldMeaning } from "./field-meaning"
import {tableRelationshipFields} from "./relationships"
import catalog from "./catalog.json"
import { OPTIONAL_TABLE_FIELDS, tableFieldOptions } from "./fields"
import { FIELD_TYPES } from "./field-types"
import type { FilterOperator, TableFieldDefinition, TableFieldType } from "./types"
export const TABLE_CATALOG = catalog
const GLOBAL_DEFAULT_HIDDEN: readonly string[] = ["crossDealProjectCode", "crossDealProjectCodes"]
const COMPACT_NUMERIC_COLUMNS: readonly string[] = ["lineItemCount", "funnelCount", "quoteCount", "quantity", "order", "year"]
export const DEFAULT_HIDDEN_COLUMNS: Record<string, readonly string[]> = {
  quotations: ["lineItemCount", "taxTotal", "accountOwnerMemberId"],
  "account-opportunities": ["funnelCount"],
  funnel: ["accountOwnerMemberId", "awardDate"],
  accounts: ["currency", "createdAt"],
  leads: ["phone", "converted"],
  "project-codes": ["relationship", "funnelCount", "expectedCloseDate"],
  "project-code-funnels": ["relationship", "account", "opportunity"],
}
const REQUIRED_IDENTIFIERS:Record<string,string>={'account-quotations':'quoteNumber','opp-quotations':'quoteNumber','funnel-quotes':'quoteNumber','opp-products':'description','product-usage':'quoteNumber','product-deals':'opportunityName','so-milestones':'title','so-finance-docs':'number','funnel-costs':'supplierName','settings-funnel-stages':'name'}
const FIELD_LABELS:Record<string,string>={...PRODUCT_FIELD_LABELS,accountId:'Account',accountOwnerMemberId:'Account owner',ownerMemberId:'Salesperson',awardDate:'Award date',opportunityId:'Opportunity',funnelId:'Funnel',ownerName:'Owner',primary:'Primary',totalEstimatedFunnelAmount:'Estimated funnel amount',recordCode:'Code',crmProjectCode:'CRM code',crossDealProjectCode:'Cross-deal reference',crossDealProjectCodes:'Cross-deal references',relationship:'Relationship',from:'From',amountBase:'Amount in base currency'}
/** Use the same labels in headers, column selection, filters and saved views. */
const TABLE_FIELD_LABELS: Record<string, Record<string, string>> = {
  products: { name: "Product name", uom: "Unit of measure", isActive: "Active" },
  "project-codes": { code: "Project code", relationship: "Used as", funnelCount: "Linked funnels", accountName: "Account", funnelName: "Funnel", ownerName: "Owner", stageName: "Stage", totalEstimatedFunnelAmount: "Est. amount", expectedCloseDate: "Earliest expected close date" },
  "project-code-funnels": { name: "Funnel", stageName: "Stage", estimatedAmount: "Est. amount" },
  "code-opportunities": { name: "Opportunity" },
  "code-quotations": { name: "Quotation" },
  "code-accounts": { name: "Account", role: "Relationship", status: "Type" },
  "code-contacts": { name: "Contact", title: "Designation" },
  "code-projects": { name: "Project" },
}
const empty: FilterOperator[] = ["empty", "not-empty"]
export const FIELD_OPERATORS: Record<TableFieldType, readonly FilterOperator[]> = {
  collection: ["some","none","every","empty","not-empty"],
  text: ["contains", "not-contains", "equals", "not-equals", "starts-with", "ends-with", ...empty],
  number: ["equals", "not-equals", "greater-than", "greater-or-equal", "less-than", "less-or-equal", "between", ...empty],
  money: ["equals", "not-equals", "greater-than", "greater-or-equal", "less-than", "less-or-equal", "between", ...empty],
  date: ["on", "before", "after", "between", "year", "relative", ...empty],
  boolean: ["equals", ...empty], enum: ["any-of", "none-of", ...empty], relation: ["contains", "equals", "any-of", "none-of", ...empty], action: [],
}
export function tableExists(listKey: string) { return catalog.some(entry => entry.keys.includes(listKey)) }
export function getTableFields(listKey: string, columnIds?: readonly string[]): TableFieldDefinition[] {
  const entry = catalog.find(entry => entry.keys.includes(listKey))
  if (!entry) throw new Error("Unknown table")
  const extras = OPTIONAL_TABLE_FIELDS[listKey] ?? []
  const related = tableRelationshipFields(listKey)
  const ids = columnIds ?? [...new Set([...entry.fields, ...extras.map(field => field.id),...related.map(field=>field.id)])]
  return ids.map(id => {
    const relationship=related.find(field=>field.id===id)
    if(relationship)return relationship
    const extra = extras.find(field => field.id === id)
    const type = extra?.type ?? FIELD_TYPES[id]
    if ((!entry.fields.includes(id) && !extra) || !type) throw new Error(`Unavailable table field: ${id}`)
    const milestoneColumnMinWidth = listKey === "funnel-milestones" || listKey === "project-milestones"
      ? ({ expectedInvoice: 152, amount: 144, status: 152, actions: 48 } as Record<string, number>)[id]
      : undefined
    return { id, optional: !!extra && !entry.fields.includes(id), options: tableFieldOptions(listKey,id), description: tableFieldMeaning(listKey,id)?.description, label: tableFieldMeaning(listKey,id)?.label ?? TABLE_FIELD_LABELS[listKey]?.[id] ?? extra?.label ?? (listKey === "funnel" && id === "id" ? "Funnel" : FIELD_LABELS[id] ?? id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())), type, operators: id === "order" ? [] : FIELD_OPERATORS[type],
      required: id === (REQUIRED_IDENTIFIERS[listKey] ?? (entry.fields.includes("name") ? "name" : entry.fields[0])) || type === "action", sortable: type !== "action" && id !== "relationship", defaultVisible: (!extra || entry.fields.includes(id)) && !GLOBAL_DEFAULT_HIDDEN.includes(id) && !(DEFAULT_HIDDEN_COLUMNS[listKey]?.includes(id)), minWidth: milestoneColumnMinWidth ?? 48, defaultWidth: type === "action" ? 56 : id === "description" ? 260 : id === "subcategory" ? 220 : id === "productCode" ? 200 : ["name", "title", "id"].includes(id) ? 280 : ["uom", "unit"].includes(id) ? 88 : COMPACT_NUMERIC_COLUMNS.includes(id) ? 104 : type === "relation" ? 200 : type === "money" ? 176 : type === "date" ? 168 : type === "boolean" ? 96 : type === "enum" ? Math.max(120, milestoneColumnMinWidth ?? 0) : 160 }
  })
}

/** Include approved additions without exposing unrelated union-catalogue fields. */
export function getAvailableTableFields(listKey: string, columnIds: readonly string[]) {
  return getTableFields(listKey, [...new Set([...columnIds, ...(OPTIONAL_TABLE_FIELDS[listKey] ?? []).map(field => field.id),...tableRelationshipFields(listKey).map(field=>field.id)])]).map(field => columnIds.includes(field.id) ? field : {...field,optional:true,defaultVisible:false})
}
export function tableSupportsAdvancedFilters(listKey: string) {
  const entry = catalog.find(entry => entry.keys.includes(listKey))
  return !!entry?.adapters[listKey as keyof typeof entry.adapters]
}
