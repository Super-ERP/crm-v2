import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import type { Metadata } from "next"
import { ArrowLeftIcon } from "lucide-react"

import { MaintenanceModeError } from "@/lib/server-context"

import { Button } from "@/components/ui/button"
import { getQuotationDocument } from "../../actions"
import { PrintButton } from "./print-button"
import { QuotationDocumentView } from "./quotation-document-view"

export default async function QuotationPreviewPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  let doc: Awaited<ReturnType<typeof getQuotationDocument>>
  try {
    doc = await getQuotationDocument(id)
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      redirect("/maintenance")
    }
    throw error
  }
  if (!doc) notFound()
  const { quotation: q } = doc

  return (
    <div className="bg-muted/30 py-6 print:bg-white print:py-0">
      {/* Action bar — hidden when printing */}
      <div className="no-print mx-auto mb-4 flex max-w-3xl items-center justify-between px-4">
        <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/quotations/${q.id}`} />}>
          <ArrowLeftIcon className="size-4" /> Back to quotation
        </Button>
        <PrintButton quotationId={q.id} quoteNumber={q.quoteNumber} />
      </div>
      <QuotationDocumentView doc={doc} />
    </div>
  )
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const { id } = await params
  try {
    const doc = await getQuotationDocument(id)
    return { title: doc?.quotation.quoteNumber ?? "Quotation" }
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      return { title: "Maintenance" }
    }
    throw error
  }
}
