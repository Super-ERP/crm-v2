/** Business descriptions shared by Columns, filters, headers and CSV labels.
 * IDs remain stable so existing saved layouts continue to work. */
export type FieldMeaning = { label: string; description: string }
const dealValue: FieldMeaning = {label:'Deal value (excl. tax)',description:'Deal Scope or primary quotation net, excluding tax; manual estimate if neither exists. No currency conversion is applied.'}
const quoteTotal: FieldMeaning = {label:'Total (incl. tax)',description:'Quotation total after line and header discounts, including tax, in the quotation currency.'}
const quoteNet: FieldMeaning = {label:'Net total (excl. tax)',description:'Quotation total after line and header discounts, before tax, in the quotation currency. This is the figure Funnels, Deal Scope and payment milestones use.'}
const childTotal: FieldMeaning = {label:'Deal value total (excl. tax)',description:'Deal values of the linked Funnels, by currency: Deal Scope or primary quotation net; manual estimate if neither exists. Includes Won and excludes Lost. Not a current-filter or invoiced total.'}
const documentTotal: FieldMeaning = {label:'Document total (as recorded)',description:'The amount recorded on the finance document in its own currency. Historical tax components are not separately recorded; this is not a net Project value.'}
const planned: FieldMeaning = {label:'Planned amount (excl. tax)',description:'Scheduled payment milestone amount in its linked quotation, Funnel or Project currency. Planning status does not prove invoice creation or cash received.'}
const meanings: Record<string, Record<string, FieldMeaning>> = {
  funnel:{
    id:{label:'Funnel / deal name',description:'The commercial deal, within a parent Opportunity and configured sales pipeline.'},
    accountId:{label:'End customer',description:'The customer Account for this deal. A quotation can have a different Bill To account.'},
    opportunityId:{label:'Parent Opportunity',description:'The parent pursuit/container. Its generated number is distinct from the Funnel name and project code.'},
    amount:dealValue,
  },
  opportunities:{totalEstimatedFunnelAmount:childTotal,name:{label:'Opportunity number / name',description:'The parent pursuit/container identifier; child Funnels contain individual deal descriptions.'}},
  'account-opportunities':{totalEstimatedFunnelAmount:childTotal},
  'account-pipelines':{amount:dealValue},'person-pipelines':{amount:dealValue},'opp-funnels':{estimatedAmount:dealValue},
  'project-codes':{totalEstimatedFunnelAmount:{label:'Linked deal value total (excl. tax)',description:'Deal values of accessible active linked Funnels, by currency: Deal Scope or primary quotation net; manual estimate if neither exists. Not invoiced or received money.'}},
  'project-code-funnels':{estimatedAmount:dealValue},
  'code-quotations':{amount:quoteNet},'code-projects':{amount:{label:'Project value (excl. tax)',description:'Current net Project value, excluding tax.'}},
  'payment-milestones':{amount:planned},'so-milestones':{amount:planned},
  'finance-sale':{amount:documentTotal},'finance-purchase':{amount:documentTotal},'so-finance-docs':{amount:documentTotal},
  quotations:{total:quoteTotal,subtotal:quoteNet,taxTotal:{label:'Tax',description:'Quotation tax on the net amount after header discount.'}},
  'account-quotations':{subtotal:quoteNet,total:quoteTotal},'opp-quotations':{subtotal:quoteNet,total:quoteTotal},'funnel-quotes':{subtotal:quoteNet,total:quoteTotal},'product-usage':{subtotal:quoteNet,total:quoteTotal},
  forecast:{
    opportunityName:{label:'Funnel / deal name',description:'Source Funnel for own records; inbound rows refer to the linked intercompany allocation.'},
    opportunityValue:{label:'Deal value / allocated basis',description:'Own rows use Deal Scope or primary quotation net; manual estimate if neither exists. Inbound rows use our allocated share of quoted net, falling back to estimate.'},
    weightedValue:{label:'Probability-weighted value',description:'The row basis multiplied by its stage probability. Amounts remain separated by currency.'},
    recognizedWeightedValue:{label:'Our weighted share',description:'Our commercial share of the probability-weighted value. Not accounting revenue recognition, an invoice or a receipt.'},
  },
  'intercompany-inbound':{dealValue:{label:'Deal basis (excl. tax)',description:'Origin quotation net amount, falling back to its estimate; no implicit currency conversion.'},yourShare:{label:'Our allocated share (excl. tax)',description:'Our commercial allocation of the origin deal, not realized invoiced or received revenue.'}},
  projects:{value:{label:'Project value (excl. tax)',description:'Current net Project value, excluding tax. Distinct from finance document totals and receipts.'}},
}
export function tableFieldMeaning(listKey:string,fieldId:string):FieldMeaning|undefined{return meanings[listKey]?.[fieldId]}
