import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { QueryProvider } from "@/components/query-provider"
import { FunnelProductsPanel } from "@/components/funnel-products-panel"
import {
  ApiV2Error,
  CLEAN_VOID_ENTITY_TYPES,
  isCleanVoidEntityType,
  unwrapApiV2,
  type paths,
} from "@/lib/api-v2/client"

// Compile-time assertions that generated OpenAPI schema exposes expected paths.
type RequiredApiPaths =
  | "/api/v2/me"
  | "/api/v2/funnels/{id}/bom"
  | "/api/v2/quotations/{id}/won"
  | "/api/v2/quotations/{id}/undo-won-preflight"
  | "/api/v2/quotations/{id}/undo-won"
  | "/api/v2/quotations/{id}/swap-won"
  | "/api/v2/payment-milestones/{id}/status"
  | "/api/v2/payment-milestones/{id}/revert-invoiced"
  | "/api/v2/approvals/stage/{id}/decide"
  | "/api/v2/approvals/quotation/{id}/decide"
  | "/api/v2/voids/impact"
  | "/api/v2/voids/request"
  | "/api/v2/voids/{id}/decide"
  | "/api/v2/voids/{id}/cancel"
  | "/api/v2/reversals/request"
  | "/api/v2/reversals/{id}/decide"

const _assertPathsExist: RequiredApiPaths extends keyof paths ? true : never = true
void _assertPathsExist

describe("api-v2 client", () => {
  it("unwraps { ok: true, data } responses cleanly", () => {
    const data = unwrapApiV2<{ id: string }>({
      data: { ok: true, data: { id: "abc" } },
      response: new Response(null, { status: 200 }),
    })
    expect(data).toEqual({ id: "abc" })
  })

  it("normalizes { ok: false, error: { code, message, details } } into ApiV2Error", () => {
    expect(() =>
      unwrapApiV2({
        error: {
          ok: false,
          error: { code: "CONFLICT", message: "Row is locked by Won quotation", details: { quote: "Q-001" } },
        },
        response: new Response(null, { status: 409 }),
      })
    ).toThrowError(ApiV2Error)

    try {
      unwrapApiV2({
        error: {
          ok: false,
          error: { code: "CONFLICT", message: "Row is locked by Won quotation", details: { quote: "Q-001" } },
        },
        response: new Response(null, { status: 409 }),
      })
    } catch (err) {
      expect(err).toBeInstanceOf(ApiV2Error)
      const apiErr = err as ApiV2Error
      expect(apiErr.code).toBe("CONFLICT")
      expect(apiErr.message).toBe("Row is locked by Won quotation")
      expect(apiErr.status).toBe(409)
      expect(apiErr.details).toEqual({ quote: "Q-001" })
    }
  })

  it("falls back to HTTP status text on non-JSON errors and rejects empty 200 bodies", () => {
    expect(() =>
      unwrapApiV2({
        response: new Response(null, { status: 502, statusText: "Bad Gateway" }),
      })
    ).toThrow("Bad Gateway")

    expect(() =>
      unwrapApiV2({
        response: new Response(null, { status: 200 }),
      })
    ).toThrow("Unexpected empty response from API.")
  })

  it("distinguishes clean OpenAPI void entity types from payment_milestone", () => {
    expect(CLEAN_VOID_ENTITY_TYPES).toHaveLength(9)
    expect(isCleanVoidEntityType("funnel")).toBe(true)
    expect(isCleanVoidEntityType("contract_year")).toBe(true)
    expect(isCleanVoidEntityType("payment_milestone")).toBe(false)
  })

  it("exports all required /api/v2/* paths in schema.d.ts", () => {
    const schema = readFileSync(resolve(process.cwd(), "lib/api-v2/schema.d.ts"), "utf8")
    for (const p of [
      '"/api/v2/me"',
      '"/api/v2/funnels/{id}/bom"',
      '"/api/v2/quotations/{id}/won"',
      '"/api/v2/voids/impact"',
      '"/api/v2/reversals/request"',
    ]) {
      expect(schema).toContain(p)
    }
  })

  it("renders QueryProvider children cleanly", () => {
    const html = renderToStaticMarkup(
      createElement(QueryProvider, null, createElement("span", null, "query-ready"))
    )
    expect(html).toContain("query-ready")
  })

  it("shows Won lock badge on edit-mode FunnelProductsPanel rows linked to a Won quotation", () => {
    const html = renderToStaticMarkup(
      createElement(FunnelProductsPanel, {
        funnelId: "f-1",
        initialRows: [
          {
            id: "r-1",
            funnelId: "f-1",
            accountId: null,
            accountName: null,
            quotationId: "q-1",
            quotationLineItemId: "l-1",
            quoteNumber: "Q-0099",
            wonQuoteNumber: "Q-0099",
            productId: null,
            productName: null,
            productCode: null,
            projectNatureCode: null,
            description: "Locked license line",
            uom: "Unit",
            quantity: "1.000",
            unitPrice: "1000.00",
            discount: "0.00",
            totalPrice: "1000.00",
            sortOrder: 0,
          },
        ],
        currency: "MYR",
        canEdit: true,
        initialEditing: true,
        catalogProducts: [],
      })
    )
    expect(html).toContain("data-bom-won-lock")
    expect(html).toContain("Won · Q-0099")
  })
})
