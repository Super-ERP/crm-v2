import type { TableFieldDefinition, TableFieldType } from './types'
import { MILESTONE_PHASE_OPTIONS } from "@/lib/payment-milestone-lifecycle"
import { LEAD_STATUS_OPTIONS, MILESTONE_STATUS_OPTIONS } from '@/lib/status-meta'
import { QUOTATION_STATUSES } from '@/lib/quotation-transitions'

export type OptionalTableField = Pick<TableFieldDefinition, 'id' | 'label' | 'type'> & { dateOnly?: boolean }
const field = (id: string, label: string, type: TableFieldType = 'text', dateOnly = false): OptionalTableField => ({ id, label, type, dateOnly })
const dates = [field('createdAt', 'Created date', 'date'), field('updatedAt', 'Updated date', 'date')]
const currency = field('currency', 'Currency', 'text')
const owner = field('salespersonName', 'Salesperson', 'relation')
const funnel = [field('funnelStageName', 'Funnel → Stage', 'enum'), field('funnelStatus', 'Funnel → Status', 'enum')]
/** Approved additions only. Existing panel columns and their IDs remain authoritative. */
export const OPTIONAL_TABLE_FIELDS: Record<string, readonly OptionalTableField[]> = {
  leads: [field('stage', 'Stage', 'enum'), field('country', 'Country'), field('convertedAt', 'Converted date', 'date'), ...dates],
  accounts: [field('website', 'Website'), field('phone', 'Phone'), field('registrationNumber', 'Registration number'), field('isCustomer', 'Is customer', 'boolean'), field('budgetingDate', 'Budgeting date', 'date', true), ...dates],
  persons: [field('country', 'Country'), ...dates],
  opportunities: [owner, currency, ...dates],
  funnel: [owner, field('stageName', 'Funnel stage', 'enum'), currency, ...dates],
  quotations: [owner, ...funnel, field('quoteDate', 'Quotation date', 'date', true), currency, ...dates],
  products: [currency, ...dates],
  'product-usage': [field('createdAt', 'Created date', 'date')],
  'payment-milestones': [field('expectedInvoiceMonth', 'Expected invoice month'), field('expectedInvoiceYear', 'Expected invoice year', 'number'), field('description', 'Description'), field('dueDate', 'Payment due date', 'date', true), ...funnel, field('quotationStatus', 'Quotation → Status', 'enum'), field('customerName', 'Funnel → Customer', 'relation'), owner, currency, ...dates],
  'account-contacts': [field('country','Country'), ...dates],
  'account-opportunities': [currency],
  'account-pipelines': [field('status','Funnel status','enum'),field('stageCode','Stage code','enum'),currency],
  'account-quotations': [currency],
  'person-pipelines': [field('status','Funnel status','enum'),currency],
  'opp-funnels': [field('status','Funnel status','enum'),currency],
  'opp-quotations': [currency],
  'opp-products': [currency],
  'funnel-quotes': [currency],
  'funnel-contract': [field('notes','Notes'),currency,...dates],
  'team-members': [field('email','Email'),field('status','Membership status','enum')],
  'settings-api-keys': [field('revokedAt','Revoked date','date')],
}
export const choices = (values: readonly string[]) => values.map(value => ({ value, label: value.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()) }))
const funnelStatuses = choices(['open', 'won', 'lost', 'on_hold'])
const quotationStatuses = choices(QUOTATION_STATUSES)
/** Dataset semantics, never a global guess about what a column named status means. */
export function tableFieldOptions(listKey: string, fieldId: string): TableFieldDefinition['options'] {
  if (fieldId === 'funnelStatus') return funnelStatuses
  if (fieldId === 'quotationStatus') return quotationStatuses
  if (fieldId === 'phase' && listKey === 'payment-milestones') return MILESTONE_PHASE_OPTIONS
  if (fieldId !== 'status') return undefined
  if (['leads'].includes(listKey)) return LEAD_STATUS_OPTIONS
  if (['funnel','account-pipelines','person-pipelines','opp-funnels'].includes(listKey)) return funnelStatuses
  if (['quotations','account-quotations','opp-quotations','funnel-quotes','code-quotations','product-usage'].includes(listKey)) return quotationStatuses
  if (['payment-milestones','funnel-milestones'].includes(listKey)) return MILESTONE_STATUS_OPTIONS
  if (listKey === 'team-members') return choices(['active','invited','disabled'])
  return undefined
}
