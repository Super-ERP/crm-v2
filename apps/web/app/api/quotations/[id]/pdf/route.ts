import { NextResponse } from "next/server"
import { getQuotationDocument } from "@/app/(app)/quotations/actions"
import { ConcurrencyLimitError, createConcurrencyLimiter } from "@/lib/concurrency-limiter"
import { MaintenanceModeError } from "@/lib/server-context"

function resolveMaxConcurrent(): number {
  const parsed = Number(process.env.GOTENBERG_MAX_CONCURRENT || "3")
  if (!Number.isFinite(parsed)) return 3
  return Math.max(1, Math.min(10, Math.trunc(parsed)))
}

const gotenbergLimiter = createConcurrencyLimiter({
  maxConcurrent: resolveMaxConcurrent(),
  maxQueued: 12,
  queueTimeoutMs: 15_000,
})

function safeFilename(value: string): string {
  const filename = value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "")
  return `${filename || "quotation"}.pdf`
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  let document: Awaited<ReturnType<typeof getQuotationDocument>>
  try {
    document = await getQuotationDocument(id)
  } catch (error) {
    if (error instanceof MaintenanceModeError) {
      return NextResponse.json(
        { error: { code: "SERVICE_MAINTENANCE", message: error.message } },
        { status: 503 }
      )
    }
    throw error
  }
  if (!document) {
    return Response.json({ error: "Quotation not found" }, { status: 404 })
  }

  let release: (() => void) | undefined
  try {
    release = await gotenbergLimiter.acquire(request.signal)
    const cookieHeader = request.headers.get("cookie") ?? ""
    const form = new FormData()
    const previewOrigin = process.env.QUOTATION_PREVIEW_BASE_URL ?? "http://web:3000"
    form.set("url", new URL(`/quotation-preview/${encodeURIComponent(id)}`, previewOrigin).toString())
    // Forward the browser session exactly as received. Using Gotenberg's
    // cookie-object form field forces a synthetic `web` cookie domain and can
    // make Chromium reject secure/prefix cookies before loading the preview.
    form.set("extraHttpHeaders", JSON.stringify({ Cookie: cookieHeader }))
    form.set("paperWidth", "8.27")
    form.set("paperHeight", "11.69")
    form.set("marginTop", "0")
    form.set("marginBottom", "0")
    form.set("marginLeft", "0")
    form.set("marginRight", "0")
    form.set("printBackground", "true")
    form.set("preferCssPageSize", "true")
    form.set("failOnHttpStatusCodes", "[400,499,500,599]")

    const response = await fetch(
      `${process.env.GOTENBERG_URL ?? "http://gotenberg:3000"}/forms/chromium/convert/url`,
      { method: "POST", body: form, signal: AbortSignal.timeout(30_000) }
    )
    if (!response.ok) {
      throw new Error(`Gotenberg returned HTTP ${response.status}: ${await response.text()}`)
    }
    const pdf = new Uint8Array(await response.arrayBuffer())
    if (new TextDecoder().decode(pdf.slice(0, 5)) !== "%PDF-") {
      throw new Error("Gotenberg returned a non-PDF response")
    }

    return new Response(pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${safeFilename(document.quotation.quoteNumber)}"`,
        "Content-Length": String(pdf.length),
        "Cache-Control": "private, no-store",
      },
    })
  } catch (error) {
    if (error instanceof ConcurrencyLimitError) {
      return Response.json(
        { error: "PDF renderer is busy. Please retry shortly." },
        {
          status: 503,
          headers: { "Retry-After": "5", "Cache-Control": "no-store" },
        }
      )
    }
    console.error("[quotation-pdf] render failed", { quotationId: id, error })
    const detail = error instanceof Error ? error.message : "Unknown renderer error"
    return Response.json(
      { error: "Quotation PDF rendering failed", detail },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    )
  } finally {
    release?.()
  }
}
