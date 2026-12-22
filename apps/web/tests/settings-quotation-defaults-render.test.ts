import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { TenantSettingsView } from "@/app/(app)/settings/actions"
import { DocumentsClient } from "@/app/(app)/settings/documents/documents-client"

const settings = {
  quoteDefaultNotes: "Default notes",
  quoteDefaultDelivery: "Default delivery",
  quoteDefaultPaymentTerm: "30 days",
} as TenantSettingsView

describe("quotation-default settings ownership", () => {
  it("renders the quotation-default form on Documents Settings", () => {
    const html = renderToStaticMarkup(
      createElement(DocumentsClient, { settings })
    )

    expect(html).toMatch(/<form(?:\s|>)/)
    expect(html).toContain("Quotation defaults")
    expect(html).not.toContain("Notes copied to new quotations")
    expect(html).toContain("Delivery")
    expect(html).toContain("Payment Term")
    expect(html).toContain("Save quotation defaults")
  })
})
