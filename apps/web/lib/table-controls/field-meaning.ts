/** Business descriptions shared by Columns, filters, headers and CSV labels.
 * IDs remain stable so existing saved layouts continue to work. */
export type FieldMeaning = { label: string; description: string }
const dealValue: FieldMeaning = {label:'Deal value (excl. tax)',description:'BOM net, excluding tax; manual estimate if empty. No currency conversion is applied.'}
const quoteTotal: FieldMeaning = {label:'Total (incl. tax)',description:'Quotation total after line and header discounts, including tax, in the quotation currency.'}
const quoteNet: FieldMeaning = {label:'Net total (excl. tax)',description:'Quotation total after line and header discounts, before tax, in the quotation currency. This is the figure Funnels, BOM and payment milestones use.'}
const childTotal: FieldMeaning = {label:'Deal value total (excl. tax)',description:'Deal values of the linked Funnels, by currency: BOM net; manual estimate if empty. Includes Won and excludes Lost. Not a current-filter or invoiced total.'}
const planned: FieldMeaning = {label:'Planned amount (excl. tax)',description:'Scheduled payment milestone amount in its linked quotation or Funnel currency. Planning status does not prove invoice creation or cash received.'}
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
  'project-codes':{totalEstimatedFunnelAmount:{label:'Linked deal value total (excl. tax)',description:'Deal values of accessible active linked Funnels, by currency: BOM net; manual estimate if empty. Not invoiced or received money.'}},
  'project-code-funnels':{estimatedAmount:dealValue},
  'code-quotations':{amount:quoteNet},
  'payment-milestones':{amount:planned},
  quotations:{total:quoteTotal,subtotal:quoteNet,taxTotal:{label:'Tax',description:'Quotation tax on the net amount after header discount.'}},
  'account-quotations':{subtotal:quoteNet,total:quoteTotal},'opp-quotations':{subtotal:quoteNet,total:quoteTotal},'funnel-quotes':{subtotal:quoteNet,total:quoteTotal},'product-usage':{subtotal:quoteNet,total:quoteTotal},
}
export function tableFieldMeaning(listKey:string,fieldId:string):FieldMeaning|undefined{return meanings[listKey]?.[fieldId]}
