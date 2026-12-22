import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { DemoAmbientHint } from "@/components/demo-ambient-hint"
import { RecordApprovalBanner } from "@/components/record-approval-banner"
import { OBJECT_TILES, RelatedQuickLinks } from "@/components/object-tile"

function readWeb(rel: string) {
  return readFileSync(resolve(process.cwd(), rel), "utf8")
}

describe("visual hints rollout", () => {
  it("renders DemoAmbientHint as a fixed dismissible corner pill", () => {
    const html = renderToStaticMarkup(createElement(DemoAmbientHint))
    expect(html).toContain("data-demo-ambient-hint")
    expect(html).toContain("Demo")
    expect(html).toContain("Fictional sample data")
    expect(html).toContain('aria-label="Dismiss demo notice"')
    expect(html).toContain("fixed right-3 bottom-3")
  })

  it("renders RecordApprovalBanner calmly for non-danger tones and prominently for danger", () => {
    const warningHtml = renderToStaticMarkup(
      createElement(RecordApprovalBanner, {
        tone: "warning",
        title: "Pending approval",
      })
    )
    expect(warningHtml).toContain("bg-card/80")
    expect(warningHtml).toContain("bg-warning")
    expect(warningHtml).not.toContain("bg-warning-soft")

    const infoHtml = renderToStaticMarkup(
      createElement(RecordApprovalBanner, {
        tone: "info",
        title: "Heads up",
      })
    )
    expect(infoHtml).toContain("bg-card/80")
    expect(infoHtml).toContain("bg-info")
    expect(infoHtml).not.toContain("bg-info-soft")

    const dangerHtml = renderToStaticMarkup(
      createElement(RecordApprovalBanner, {
        tone: "danger",
        title: "Rejected: Margin too low",
      })
    )
    expect(dangerHtml).toContain("bg-destructive/10")
    expect(dangerHtml).toContain("Rejected: Margin too low")
  })

  it("assigns distinct colors to every core CRM object tile", () => {
    const coreKinds = [
      "lead",
      "account",
      "contact",
      "opportunity",
      "funnel",
      "quotation",
      "product",
      "projectCode",
      "milestone",
      "document",
    ] as const
    const colors = coreKinds.map((kind) => OBJECT_TILES[kind].color)
    expect(new Set(colors).size).toBe(coreKinds.length)
  })

  it("renders RelatedQuickLinks as a single-column list with larger tinted tiles and meta captions", () => {
    const html = renderToStaticMarkup(
      createElement(RelatedQuickLinks, {
        items: [
          { kind: "funnel", label: "Globex Platform Expansion", meta: "Funnel", href: "/funnel/f-1" },
          { kind: "milestone", label: "Payment milestones", count: 3, onSelect: () => undefined },
        ],
      })
    )
    expect(html).toContain("data-related-quick-links")
    expect(html).toContain("size-7")
    expect(html).toContain("size-4")
    expect(html).toContain("ring-1")
    expect(html).toContain("Globex Platform Expansion")
    expect(html).toContain(">Funnel<")
    expect(html).toContain(">3<")
  })

  it("mounts DemoAmbientHint instead of a top-of-page info banner in app layout", () => {
    const layout = readWeb("app/(app)/layout.tsx")
    expect(layout).toContain("<DemoAmbientHint />")
    expect(layout).not.toContain('Interactive demo · All companies, people and transactions are fictional.')
    expect(layout).toContain('deploymentAccess.mode === "maintenance"')
  })

  it("converts stacked quotation notices to a single compact status-chip strip", () => {
    const quoteForm = readWeb("app/(app)/quotations/quotation-form.tsx")
    expect(quoteForm).not.toContain("StatusCallout")
    expect(quoteForm).toContain("data-quotation-status-hints")
    expect(quoteForm).toContain("data-quotation-lapsed-hint")
    expect(quoteForm).toContain("data-quotation-reopen-hint")
    expect(quoteForm).toContain("data-quotation-approval-bar")
    expect(quoteForm).toContain('tone="danger"')
  })

  it("converts Funnel BOM hints and left-rail collapsed badges cleanly", () => {
    const bomPanel = readWeb("components/funnel-products-panel.tsx")
    expect(bomPanel).toContain("data-bom-supersede-badge")
    expect(bomPanel).toContain("data-bom-won-scope-hint")
    expect(bomPanel).not.toContain("border-warning/40 bg-warning/10 text-warning")

    const funnelBody = readWeb("app/(app)/funnel/[id]/funnel-detail-body.tsx")
    expect(funnelBody).not.toContain("Needed next")
    expect(funnelBody).toContain('title="Required for next stage"')

    const inlineBar = readWeb("app/(app)/funnel/[id]/inline-approval-bar.tsx")
    expect(inlineBar).not.toContain("border-warning/20")
  })

  it("converts Mark Won non-blockers, Stage Advance submitted state, and Milestone Split meter", () => {
    const markWon = readWeb("app/(app)/quotations/mark-won-dialog.tsx")
    expect(markWon).toContain("When you mark as Won")
    expect(markWon).not.toContain("What happens next")
    expect(markWon).not.toContain("CHECK_TONE[check.level]} className=\"py-2 text-xs\"")
    expect(markWon).toContain('tone="danger"')

    const stageAdvance = readWeb("app/(app)/funnel/stage-advance-dialog.tsx")
    expect(stageAdvance).not.toContain("Your request is pending approval.")
    expect(stageAdvance).toContain("Pending approval")

    const splitDialog = readWeb("components/milestone-split-dialog.tsx")
    expect(splitDialog).toContain("data-split-diff-meter")
    expect(splitDialog).not.toContain("border-warning/30 text-warning")
  })

  it("converts inline hints on Reassign Account, Opportunity, Account, Lead Convert, and DataTable", () => {
    const reassign = readWeb("app/(app)/opportunities/[id]/reassign-account-dialog.tsx")
    expect(reassign).not.toContain("text-amber-700")
    expect(reassign).not.toContain("bg-amber-500/10")

    const oppForm = readWeb("app/(app)/funnel/opportunity-form.tsx")
    expect(oppForm).not.toContain("text-amber-700")

    const accountForm = readWeb("app/(app)/accounts/account-form.tsx")
    expect(accountForm).not.toContain("double-check before creating a duplicate")

    const convertForm = readWeb("app/(app)/leads/[id]/convert/convert-form.tsx")
    expect(convertForm).toContain("data-convert-readiness-hint")
    expect(convertForm).not.toContain("Required fields:")
    expect(convertForm).toContain("How subaccount links work")

    const dataTable = readWeb("components/data-table.tsx")
    expect(dataTable).toContain("data-table-layout-hint")
    expect(dataTable).toContain("data-table-filter-url-hint")
    expect(dataTable).not.toContain('tone="warning"')
    expect(dataTable).toContain('tone="danger"')
  })
})
