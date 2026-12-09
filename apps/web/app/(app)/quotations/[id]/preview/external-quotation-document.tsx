import type { QuotationDocument } from "../../actions"
import { formatQuantity } from "@/lib/quotation-quantity"
import type { QuotationTemplateSpec } from "@/lib/quotation-template-registry"
import { ensureCustomerAddress, ensureNotes, renderQuotationTemplate } from "@/lib/quotation-template-renderer"
import { lineSubaccountLabel } from "@/lib/quotation-subaccount-label"
import { formatMalaysianPhone } from "@/lib/format"

function formatQuotationDate(value: Date | string | null | undefined): string {
  if (!value) return "—"
  const date = typeof value === "string" ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date)
}

function formatQuotationMoney(value: string | number | null | undefined): string {
  const amount = typeof value === "string" ? Number(value) : value ?? 0
  return new Intl.NumberFormat("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0)
}

function customerAddress(doc: QuotationDocument): string {
  const address = doc.account?.address
  if (!address) return ""
  return [
    address.line1,
    address.line2,
    [address.postcode, address.city, address.state].filter(Boolean).join(" "),
    address.country,
  ].filter((part): part is string => Boolean(part?.trim())).join(", ")
}

function taxLabel(doc: QuotationDocument): string {
  const rate = Number(doc.quotation.taxRateSnapshot)
  const subtotal = Number(doc.quotation.subtotal)
  const taxTotal = Number(doc.quotation.taxTotal)
  const derivedRate = subtotal > 0 && taxTotal > 0 ? (taxTotal / subtotal) * 100 : 0
  const displayRate = Number.isFinite(rate) && rate > 0 ? rate : derivedRate
  if (!Number.isFinite(displayRate) || displayRate <= 0) return "SST"
  return `SST @ ${new Intl.NumberFormat("en-MY", {
    maximumFractionDigits: 3,
  }).format(displayRate)}%`
}

function templateContext(doc: QuotationDocument) {
  const currency = doc.quotation.currency
  const contactName = doc.contact?.name ?? "—"

  return {
    entityName: doc.company.legalName || doc.entityName,
    entityRegistrationNo: doc.company.registrationNo ?? "",
    companyAddress: doc.company.address ?? "",
    companyPhone: formatMalaysianPhone(doc.company.phone),
    companyEmail: doc.company.email ?? "",
    companyWebsite: doc.company.website ?? "",
    logoUrl: `/api/tenant-logo?v=${encodeURIComponent(doc.company.logoVersion ?? "none")}`,
    quoteNumber: doc.quotation.quoteNumber,
    quoteDate: formatQuotationDate(doc.quotation.quoteDate ?? doc.quotation.createdAt),
    validUntil: formatQuotationDate(doc.quotation.validUntil),
    currency,
    customerName: doc.account?.name ?? "—",
    customerCode: doc.account?.code ?? "",
    customerAddress: customerAddress(doc),
    customerPhone: formatMalaysianPhone(doc.account?.phone),
    customerContact: contactName,
    customerEmail: doc.contact?.email ?? "",
    projectName: doc.projectName,
    delivery: doc.quotation.delivery ?? "",
    paymentTerm: doc.quotation.paymentTerm ?? "",
    quoteValidity: doc.quotation.validUntil ? formatQuotationDate(doc.quotation.validUntil) : "—",
    price: currency,
    subtotal: formatQuotationMoney(doc.quotation.subtotal),
    discountTotal: formatQuotationMoney(doc.quotation.discountTotal),
    taxTotal: formatQuotationMoney(doc.quotation.taxTotal),
    taxLabel: taxLabel(doc),
    total: formatQuotationMoney(doc.quotation.total),
    notes: doc.quotation.notes ?? "",
    preparedBy: doc.preparedBy?.name ?? "",
    preparedByEmail: doc.preparedBy?.email ?? "",
    lines: doc.lines.map((line) => {
      const subLabel = lineSubaccountLabel(doc.lines, doc.account?.name, line)
      return {
        sku: line.sku ?? "",
        description: subLabel ? `[${subLabel}]\n${line.description}` : line.description,
        quantity: formatQuantity(line.quantity),
        uom: line.uom ?? "",
        unitPrice: formatQuotationMoney(line.unitPrice),
        lineSubtotal: formatQuotationMoney(line.lineSubtotal),
        lineTotal: formatQuotationMoney(line.lineTotal),
      }
    }),
  }
}

export function ExternalQuotationDocument({
  doc,
  template,
}: {
  doc: QuotationDocument
  template: QuotationTemplateSpec
}) {
  if (!template.htmlTemplate) return null

  const withNotes = ensureNotes(ensureCustomerAddress(template.htmlTemplate), template.cssTemplate, doc.quotation.notes)
  const rendered = renderQuotationTemplate({
    htmlTemplate: withNotes.htmlTemplate,
    cssTemplate: withNotes.cssTemplate,
    context: templateContext(doc),
  })

  return (
    <div className="bg-muted/30 py-6 print:bg-white print:py-0">
      <div
        id="quote-doc"
        className="mx-auto min-h-[297mm] w-[210mm] max-w-full overflow-hidden bg-white shadow-lg print:min-h-[297mm] print:w-[210mm] print:shadow-none"
        data-template={template.code}
      >
        <style dangerouslySetInnerHTML={{ __html: rendered.css }} />
        <div dangerouslySetInnerHTML={{ __html: rendered.html }} />
      </div>
    </div>
  )
}
