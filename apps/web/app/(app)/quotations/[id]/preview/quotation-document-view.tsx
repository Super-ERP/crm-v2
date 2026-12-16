import type { QuotationDocument } from "../../actions"
import { resolveQuotationPdfTemplate } from "@/lib/quotation-pdf-template"
import { DefaultQuotationDocument } from "./default-quotation-document"
import { EntityQuotationDocument } from "./entity-quotation-document"
import { ExternalQuotationDocument } from "./external-quotation-document"
import { QmQuotationDocument } from "./qm-quotation-document"

/**
 * The customer's quotation in its company's format. The Preview tab, the print
 * page and the PDF all render this, so what staff see is what is sent.
 */
export function QuotationDocumentView({ doc }: { doc: QuotationDocument }) {
  if (doc.quotationTemplate?.renderMode === "html" && doc.quotationTemplate.htmlTemplate) {
    return <ExternalQuotationDocument doc={doc} template={doc.quotationTemplate} />
  }
  const template = resolveQuotationPdfTemplate({
    accountTemplateCode: doc.accountQuotationTemplateCode,
    rawTemplateCode: doc.resolvedTemplateCode,
    entityCode: doc.entityCode,
    entitySlug: doc.entitySlug,
    entityName: doc.entityName,
    legacyKey: doc.pdfTemplateKey,
  })
  if (template === "qm" || template === "qa") return <QmQuotationDocument doc={doc} template={template} />
  if (template === "default") return <DefaultQuotationDocument doc={doc} />
  return <EntityQuotationDocument doc={doc} template={template} />
}
