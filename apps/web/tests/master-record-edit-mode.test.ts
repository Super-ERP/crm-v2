import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
const mode = vi.hoisted(() => ({ saving: false, permitted: true }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/components/command-palette", () => ({ usePermissions: () => ({ has: () => mode.permitted }) }))
vi.mock("@/hooks/use-direct-record", () => ({
  useDirectRecord: ({ initial }: { initial: object }) => ({
    record: initial,
    saving: mode.saving,
    pendingCount: mode.saving ? 1 : 0,
    error: "",
    savePatch: vi.fn().mockResolvedValue(true),
  }),
}))
vi.mock("@/components/record-void-button", () => ({ RecordVoidButton: () => createElement("button", null, "More") }))
vi.mock("@/app/(app)/leads/actions", () => ({ updateLead: vi.fn(), setLeadStatus: vi.fn(), setLeadStage: vi.fn() }))
vi.mock("@/app/(app)/persons/actions", () => ({ updatePerson: vi.fn() }))
vi.mock("@/app/(app)/products/actions", () => ({ updateProduct: vi.fn(), listProductUsagePage: vi.fn() }))
vi.mock("@/app/(app)/opportunities/actions", () => ({ updateOpportunityContainer: vi.fn() }))
vi.mock("@/components/activity/activity-timeline", () => ({ ActivityTimeline: () => null }))
vi.mock("@/components/documents-section", () => ({ DocumentsSection: () => null }))
vi.mock("@/components/stage-path-view", () => ({ StagePathView: ({ onStepClick }: { onStepClick?: unknown }) => createElement("button", { disabled: !onStepClick }, "Progress stage") }))
vi.mock("@/components/opportunity-analysis", () => ({ OpportunityAnalysis: () => null }))
vi.mock("@/components/phone-input", () => ({ PhoneNumberDisplay: ({ value }: { value: string }) => createElement("span", null, value) }))
vi.mock("@/components/record-phone-field", () => ({ RecordPhoneField: ({ value }: { value: string }) => createElement("input", { "aria-label": "Phone", value, readOnly: true }) }))
vi.mock("@/components/data-table", () => ({ DataTable: () => null, SortableHeader: () => null, linkCell: () => null, moneyCell: () => null, rightHeader: () => null }))
vi.mock("@/components/ui/tabs", () => {
  const container = ({ children }: { children: ReactNode }) => createElement("div", null, children)
  return { TabsContent: container, TabsList: container, TabsTrigger: container }
})
vi.mock("@/components/detail-page", () => {
  const container = ({ children }: { children: ReactNode }) => createElement("div", null, children)
  return { DetailAside: container, DetailTabs: container, TabsCard: container, FieldSection: container, FieldRow: container, CountTab: container, RelatedCard: () => null, DetailCardHeader: ({ actions }: { actions: ReactNode }) => createElement("header", null, actions) }
})
import { LeadDetailBody, type LeadDetailData } from "@/app/(app)/leads/[id]/lead-detail-body"
import { PersonDetailBody, type PersonDetailData } from "@/app/(app)/persons/[id]/person-detail-body"
import { ProductDetailBody } from "@/app/(app)/products/product-detail-body"
import { OpportunityDetailBody } from "@/app/(app)/opportunities/[id]/opportunity-detail-body"

const lead = { leadId: "l", canVoid: true, status: "new", record: { name: "Lead", email: "lead@example.com", phone: "+60123456789" }, sections: [{ title: "Details", fields: [{ label: "Phone", value: "+60123456789", editKey: "phone" }, { label: "Email", value: "lead@example.com", editKey: "email" }] }], leadSteps: [], activity: [], files: [] } as unknown as LeadDetailData
const person = { personId: "p", canEdit: true, record: { firstName: "Contact", accountId: "a" }, sections: [{ title: "Details", fields: [{ label: "First name", value: "Contact", editKey: "firstName" }] }], accounts: [], funnels: [], activity: [], documents: [] } as unknown as PersonDetailData
const product = { product: { id: "r", name: "Product", standardPrice: "100", currency: "MYR", isActive: true, description: "Desc", uom: "Day" }, productCodes: [], usage: [], deals: [], canEdit: true } as unknown as React.ComponentProps<typeof ProductDetailBody>
const opportunity = { detail: { opportunity: { id: "o", name: "Opportunity", currency: "MYR", projectNatures: [], estimatedTotalsByCurrency: [], ownerBudgetLimit: null }, funnels: [], quotations: [], products: [], accountId: "a" }, activity: [], documents: [], projectNatures: [{ code: "T", name: "Training" }], persons: [], canEdit: true } as unknown as React.ComponentProps<typeof OpportunityDetailBody>
const render = (element: React.ReactElement) => renderToStaticMarkup(element)

beforeEach(() => { mode.saving = false; mode.permitted = true })

describe("master record Attio-style inline editing", () => {
  it("opens all four records as clean click-to-edit values with no Edit/Save buttons", () => {
    for (const element of [createElement(LeadDetailBody, lead), createElement(PersonDetailBody, person), createElement(ProductDetailBody, product), createElement(OpportunityDetailBody, opportunity)]) {
      const html = render(element)
      expect(html).not.toContain(">Edit</button>")
      expect(html).not.toContain("Save changes")
      expect(html).not.toMatch(/<input(?![^>]*aria-hidden="true")/)
    }
  })

  it("renders click-to-edit phone and email triggers on editable leads", () => {
    const html = render(createElement(LeadDetailBody, lead))
    expect(html).toContain('aria-label="Edit phone"')
    expect(html).toContain('aria-label="Edit email"')
  })

  it("keeps lead progress and conversion actions active while idle and locks progress while saving", () => {
    const props = { ...lead, workflowActions: createElement("button", null, "Convert lead") }
    const viewing = render(createElement(LeadDetailBody, props))
    expect(viewing).toContain("Convert lead")
    expect(viewing).toContain(">Progress stage</button>")
    mode.saving = true
    const saving = render(createElement(LeadDetailBody, props))
    expect(saving).toContain("Saving…")
    expect(saving).toContain('<button disabled="">Progress stage</button>')
  })

  it("consolidates Product Details with live Active switch and removes old retirement prose", () => {
    const inUseProduct = { ...product, usage: [{ quotationId: "q1" }], deals: [{ id: "d1" }] } as unknown as React.ComponentProps<typeof ProductDetailBody>
    const html = render(createElement(ProductDetailBody, inUseProduct))
    expect(html).toContain('aria-label="Active"')
    expect(html).not.toContain("Used in existing deals/quotations")
    expect(html).not.toContain("toggle Active off in Edit mode")
    expect(html).not.toContain("Void unavailable")
    expect(html).not.toContain("Available for new quotes")
    expect(html).not.toContain("At a glance")
    expect(html).not.toContain(">Details</div>")
    expect(html).toContain('aria-label="Edit standard price"')
    expect(html).toContain('aria-label="Edit description"')
    expect(html).toContain('aria-label="Edit unit"')
  })

  it("retains terminal lead locks and update permission gates", () => {
    expect(render(createElement(LeadDetailBody, { ...lead, status: "converted" }))).not.toContain('aria-label="Edit phone"')
    expect(render(createElement(PersonDetailBody, { ...person, canEdit: false }))).not.toContain('aria-label="Edit first name"')
    expect(render(createElement(ProductDetailBody, { ...product, canEdit: false }))).not.toContain('aria-label="Active"')
    expect(render(createElement(OpportunityDetailBody, { ...opportunity, canEdit: false }))).not.toContain('aria-label="Edit budget limit"')
  })
})
