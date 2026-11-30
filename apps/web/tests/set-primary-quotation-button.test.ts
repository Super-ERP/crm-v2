import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { SetPrimaryQuotationButton } from "@/app/(app)/quotations/set-primary-quotation-button"

it("places independent help and confirmation action within one outlined group", async () => {
  const action = vi.fn()
  const html = renderToStaticMarkup(
    createElement(SetPrimaryQuotationButton, {
      onSetPrimary: action,
      disabled: false,
      quoteNumber: "Q1001",
      netLabel: "RM 1,000.00",
    })
  )
  expect(html).toContain('role="group"')
  expect(html).toContain("Set as primary")
  expect(html.match(/<button/g)).toHaveLength(2)
  expect(action).not.toHaveBeenCalled()
})
