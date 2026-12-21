import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  withTenant: vi.fn(),
  runAction: vi.fn(async (work: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await work() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }),
  visibleMemberIds: vi.fn(async () => ["member-1"]),
  canManageAllRecords: vi.fn(() => false),
  ownsOrManages: vi.fn<(visible: string[] | null, owner: string | null | undefined) => boolean>(() => true),
  nextQuoteNumber: vi.fn(),
  writeAudit: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock("@/lib/actions", () => ({ withTenant: mocks.withTenant }))
vi.mock("@/lib/action-result", () => ({ runAction: mocks.runAction }))
vi.mock("@/lib/access-scope", () => ({
  visibleMemberIds: mocks.visibleMemberIds,
  canManageAllRecords: mocks.canManageAllRecords,
  ownsOrManages: mocks.ownsOrManages,
  ownerScope: vi.fn(),
}))
vi.mock("@/server/services/numbering", () => ({ nextQuoteNumber: mocks.nextQuoteNumber }))
vi.mock("@/server/audit", () => ({ writeAudit: mocks.writeAudit }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock("@/server/services/activity", () => ({ logActivity: vi.fn() }))
vi.mock("@/server/services/value", () => ({
  syncOpportunityAmount: vi.fn(),
  quoteNet: vi.fn(),
}))
vi.mock("@/app/(app)/payment-milestones/actions", () => ({
  seedDefaultFunnelMilestone: vi.fn(),
}))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: vi.fn(async () => ({ projects: false })),
}))

import { createQuotation, createQuotationRevision, duplicateQuotation } from "@/app/(app)/quotations/actions"

type Chain = {
  from: ReturnType<typeof vi.fn>
  where: ReturnType<typeof vi.fn>
  limit: ReturnType<typeof vi.fn>
  for: ReturnType<typeof vi.fn>
  orderBy: ReturnType<typeof vi.fn>
  insert: ReturnType<typeof vi.fn>
  values: ReturnType<typeof vi.fn>
  returning: ReturnType<typeof vi.fn>
  then: Promise<unknown>["then"]
}

function chain(value: unknown, inserts: unknown[]): Chain {
  const promise = Promise.resolve(value)
  const q = {} as Chain
  Object.assign(q, { leftJoin: vi.fn(() => q) })
  q.from = vi.fn(() => q)
  q.where = vi.fn(() => q)
  q.limit = vi.fn(() => q)
  q.for = vi.fn(() => q)
  q.orderBy = vi.fn(() => q)
  q.insert = vi.fn(() => q)
  q.values = vi.fn((payload: unknown) => {
    inserts.push(payload)
    return q
  })
  q.returning = vi.fn(() => q)
  q.then = promise.then.bind(promise)
  return q
}

function txWithSelects(values: unknown[], returning: unknown[] = []) {
  const queue = [...values]
  const returnQueue = [...returning]
  const inserts: unknown[] = []
  const tx = {
    select: vi.fn(() => chain(queue.shift() ?? [], inserts)),
    insert: vi.fn(() => chain(returnQueue.shift() ?? [], inserts)),
  }
  return { tx, inserts }
}

const ctx = {
  tenantId: "tenant-1",
  memberId: "member-1",
  userId: "user-1",
  can: () => false,
}

const source = {
  id: "quote-source",
  tenantId: "tenant-1",
  funnelId: "funnel-1",
  quoteNumber: "Q10001-2",
  version: 2,
  status: "won",
  deletedAt: null,
  currency: "MYR",
  projectNatureCode: "WEB",
  taxSettingId: "tax-1",
  taxRateSnapshot: "8.00",
  taxInclusive: false,
  subtotal: "100.00",
  headerDiscount: "5.00",
  discountTotal: "5.00",
  taxTotal: "7.60",
  total: "102.60",
  quoteDate: "2026-08-18",
  validUntil: "2099-09-18",
  notes: "Approved notes",
  delivery: "30 days",
  paymentTerm: "Net 30",
  attentionContactId: "contact-1",
  approverMemberId: "approver-1",
  approvedAt: new Date("2026-08-10T00:00:00Z"),
  rejectionReason: null,
  sentAt: new Date("2026-08-11T00:00:00Z"),
  acceptedAt: new Date("2026-08-12T00:00:00Z"),
}

const sourceBomRow = {
  id: "bom-1",
  accountId: null,
  productId: "product-1",
  projectNatureCode: "WEB",
  uom: "month",
  description: "Editable snapshot",
  productName: null,
  quantity: "2",
  unitPrice: "50.00",
  discount: "0.00",
  sortOrder: 0,
}

const sourceLine = {
  id: "line-source",
  tenantId: "tenant-1",
  quotationId: "quote-source",
  opportunityProductId: "bom-1",
  productId: "product-1",
  projectNatureCode: "WEB",
  description: "Editable snapshot",
  uom: "month",
  quantity: "2",
  unitPrice: "50.00",
  discountAmount: "0.00",
  taxSettingId: "tax-1",
  lineSubtotal: "100.00",
  lineTax: "8.00",
  lineTotal: "108.00",
  sortOrder: 0,
}

type SourceFixture = Omit<typeof source, "deletedAt"> & { deletedAt: Date | null }

describe("quotation revisions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.nextQuoteNumber.mockResolvedValue({ quoteNumber: "Q10001-3", version: 3 })
  })

  let currentTx: ReturnType<typeof txWithSelects>["tx"]

  it("clones the full snapshot into a Draft revision and audits the lineage", async () => {
    const sourceBefore = { ...source }
    const created = { id: "quote-revision", quoteNumber: "Q10001-3" }
    const fixture = txWithSelects([
      [source],
      [{ ownerMemberId: "member-1" }],
      [sourceLine],
      [{ accountId: "account-1", currency: "MYR", bomVersion: 2 }],
      [sourceBomRow],
      [{ accountType: "customer", endUserAccountId: null }],
      [{ accountId: "account-1" }],
    ], [[created]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))

    const result = await createQuotationRevision(source.id)

    expect(result).toEqual({ ok: true, data: { id: "quote-revision", quoteNumber: "Q10001-3" } })
    expect(mocks.nextQuoteNumber).toHaveBeenCalledWith(currentTx, ctx, "funnel-1", {sourceQuoteNumber:source.quoteNumber,sourceSeriesKey:undefined})
    expect(fixture.inserts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        tenantId: "tenant-1",
        funnelId: "funnel-1",
        quoteNumber: "Q10001-3",
        version: 3,
        revisionOfId: "quote-source",
        status: "draft",
        bomVersion: 2,
        currency: "MYR",
        projectNatureCode: "WEB",
        taxSettingId: "tax-1",
        taxRateSnapshot: "8.00",
        taxInclusive: false,
        subtotal: "100.00",
        headerDiscount: "0.00",
        discountTotal: "0.00",
        taxTotal: "8.00",
        total: "108.00",
        quoteDate: "2026-08-18",
        validUntil: "2099-09-18",
        attentionContactId: "contact-1",
        notes: "Approved notes",
        delivery: "30 days",
        paymentTerm: "Net 30",
        approverMemberId: null,
        approvedAt: null,
        rejectionReason: null,
        sentAt: null,
        acceptedAt: null,
        deletedAt: null,
      }),
      expect.arrayContaining([
        expect.objectContaining({
          tenantId: "tenant-1",
          quotationId: "quote-revision",
          opportunityProductId: "bom-1",
          description: "Editable snapshot",
          productId: "product-1",
          lineTotal: "108.00",
        }),
      ]),
    ]))
    expect(mocks.writeAudit).toHaveBeenCalledWith(
      currentTx,
      ctx,
      expect.objectContaining({
        action: "quotation.revision_created",
        entityType: "quotation",
        entityId: "quote-revision",
        after: expect.objectContaining({ revisionOfId: "quote-source", version: 3 }),
      })
    )
    expect(source).toEqual(sourceBefore)
  })

  function configureRevision(
    overrides: Partial<SourceFixture> = {},
    created = { id: "quote-revision", quoteNumber: "Q10001-3" }
  ) {
    const fixture = txWithSelects([
      [{ ...source, attentionContactId: null, ...overrides }],
      [{ ownerMemberId: "member-1" }],
      [],
      [{ accountId: null, currency: "MYR", bomVersion: 1 }],
      [sourceBomRow],
    ], [[created]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))
    return fixture
  }

  it("drops a Valid Until date that has already passed, so the revision can be approved and won", async () => {
    mocks.ownsOrManages.mockReturnValue(true)
    mocks.nextQuoteNumber.mockResolvedValue({ quoteNumber: "Q10001-3", version: 3, seriesKey: "Q10001" })
    const fixture = configureRevision({ validUntil: "2020-01-01" })
    expect(await createQuotationRevision(source.id)).toMatchObject({ ok: true })
    expect(fixture.inserts[0]).toMatchObject({ validUntil: null })
  })

  it.each(["draft", "pending_approval", "approved", "won"])(
    "duplicates a live %s quotation in the same funnel with a clean Draft",
    async (status) => {
      mocks.ownsOrManages.mockReturnValue(true)
      mocks.nextQuoteNumber.mockResolvedValue({quoteNumber:"Q10002-1",version:1,seriesKey:"Q10002"})
      const fixture = configureRevision({ status })
      const result = await duplicateQuotation(source.id)
      expect(result).toMatchObject({ ok: true, data: { id: "quote-revision" } })
      expect(mocks.nextQuoteNumber).toHaveBeenCalledWith(currentTx, ctx, source.funnelId, {newSeries:true, attentionContactId:null})
      expect(fixture.inserts[0]).toMatchObject({
        funnelId: source.funnelId, revisionOfId: null, status: "draft",
        version: 1, seriesKey:"Q10002", approvedAt: null, approverMemberId: null,
        sentAt: null, acceptedAt: null, validUntil: null,
        subtotal: source.subtotal, headerDiscount: "0.00", notes: source.notes,
      })
      expect(mocks.writeAudit).toHaveBeenCalledWith(currentTx, ctx,
        expect.objectContaining({ action: "quotation.duplicated" }))
    }
  )

  it("does not duplicate deleted history", async () => {
    configureRevision({ deletedAt: new Date() })
    expect(await duplicateQuotation(source.id)).toMatchObject({ ok: false })
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()
  })

  it.each(["approved", "won", "rejected", "expired", "void"] as const)(
    "allows a live %s source",
    async (status) => {
      const fixture = configureRevision({ status })

      const result = await createQuotationRevision(source.id)

      expect(result).toMatchObject({ ok: true, data: { id: "quote-revision" } })
      expect(fixture.inserts[0]).toEqual(expect.objectContaining({ status: "draft", version: 3 }))
    }
  )

  it.each(["pending_approval", "approved", "won", "rejected", "expired", "void"] as const)(
    "allows soft-deleted non-Draft %s history",
    async (status) => {
      configureRevision({ status, deletedAt: new Date("2026-08-18T00:00:00Z") })

      const result = await createQuotationRevision(source.id)

      expect(result).toMatchObject({ ok: true, data: { id: "quote-revision" } })
    }
  )

  it("rejects every Draft source, including soft-deleted Draft history", async () => {
    const fixture = txWithSelects([[{ ...source, status: "draft", deletedAt: null }]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))

    const rejected = await createQuotationRevision(source.id)

    expect(rejected).toEqual({ ok: false, error: "Only eligible non-draft quotations can be revised" })
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()

    const deletedSource = { ...source, status: "draft", deletedAt: new Date("2026-08-17T00:00:00Z") }
    const deletedFixture = txWithSelects([[deletedSource]])
    currentTx = deletedFixture.tx

    const deletedResult = await createQuotationRevision(source.id)

    expect(deletedResult).toEqual({ ok: false, error: "Only eligible non-draft quotations can be revised" })
  })

  it("rejects a live pending_approval source", async () => {
    const fixture = txWithSelects([[{ ...source, status: "pending_approval", deletedAt: null }]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))

    const result = await createQuotationRevision(source.id)

    expect(result).toEqual({ ok: false, error: "Only eligible non-draft quotations can be revised" })
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()
  })

  it.each([createQuotationRevision, duplicateQuotation])("recovers a mismatched historical contact into a draft without changing Bill To", async (copy) => {
    const fixture = txWithSelects([
      [{...source,billToAccountId:"reseller",billingSnapshot:{account:{name:"Reseller"},contact:{name:"Old contact"}}}],
      [{ ownerMemberId: "member-1" }],
      [],
      [{ accountId: "account-1", currency: "MYR", bomVersion: 1 }],
      [sourceBomRow],
      [{ accountType: "customer", endUserAccountId: null }],
      [{ accountId: "another-account" }],
    ], [[{id:"recovered",quoteNumber:"Q10001-3"}]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))

    const result = await copy(source.id)

    expect(result).toEqual({ok:true,data:{id:"recovered",quoteNumber:"Q10001-3",attentionNeedsSelection:true}})
    expect(fixture.inserts[0]).toMatchObject({funnelId:source.funnelId,billToAccountId:"reseller",attentionContactId:null,billingSnapshot:{account:{name:"Reseller"},contact:null}})
    expect(mocks.nextQuoteNumber).toHaveBeenCalled()
  })

  it("rejects a source outside the authenticated tenant before allocation", async () => {
    const fixture = txWithSelects([[]])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) =>
      work(currentTx, { ...ctx, tenantId: "tenant-other" })
    )

    const result = await createQuotationRevision(source.id)

    expect(result).toEqual({ ok: false, error: "Quotation not found" })
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()
  })

  it("rejects a quotation the authenticated member cannot manage", async () => {
    const fixture = txWithSelects([
      [{ ...source, attentionContactId: null }],
      [{ ownerMemberId: "member-owner" }],
    ])
    currentTx = fixture.tx
    mocks.withTenant.mockImplementation(async (_permission, work) => work(currentTx, ctx))
    mocks.ownsOrManages.mockReturnValue(false)

    const result = await createQuotationRevision(source.id)

    expect(result).toEqual({ ok: false, error: "FORBIDDEN: not permitted on this quotation" })
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()
  })
})

it.each([createQuotationRevision, duplicateQuotation])("preserves the quote-specific reseller billing snapshot without using the end-user contact", async (copy) => {
  vi.clearAllMocks()
  mocks.ownsOrManages.mockReturnValue(true)
  mocks.visibleMemberIds.mockResolvedValue(["member-1"])
  const billingSnapshot = { account: { name: "Uniti", code: null, phone: null, address: null }, contact: { name: "Billing Contact", email: null, phone: null } }
  const fixture = txWithSelects([
    [{ ...source, billToAccountId: "reseller", billingSnapshot }],
    [{ ownerMemberId: "member-1" }], [sourceLine], [{ accountId: "end-user", currency: "MYR", bomVersion: 1 }],
    [sourceBomRow],
    [{ accountType: "reseller", endUserAccountId: "another-end-user" }], [{ accountId: "reseller" }],
  ], [[{ id: "duplicate", quoteNumber: "Q10001-4" }]])
  mocks.withTenant.mockImplementation(async (_permission, work) => work(fixture.tx, ctx))
  mocks.nextQuoteNumber.mockResolvedValue({ quoteNumber: "Q10001-4", version: 4 })
  expect(await copy(source.id)).toEqual({ ok: true, data: { id: "duplicate", quoteNumber: "Q10001-4" } })
  expect(fixture.inserts[0]).toMatchObject({ funnelId: "funnel-1", billToAccountId: "reseller", billingSnapshot, attentionContactId: "contact-1", status: "draft" })
})

it.each([createQuotationRevision, duplicateQuotation])('copies a legacy reseller recipient without following its default end user', async (copy) => {
  vi.clearAllMocks()
  mocks.ownsOrManages.mockReturnValue(true)
  mocks.visibleMemberIds.mockResolvedValue(['member-1'])
  const fixture = txWithSelects([
    [{...source, billToAccountId:null}],
    [{ownerMemberId:'member-1'}], [sourceLine], [{accountId:'reseller', currency:'MYR', bomVersion:1}],
    [sourceBomRow],
    [{accountType:'reseller',endUserAccountId:'end-user'}], [{accountId:'reseller'}],
  ], [[{id:'copied',quoteNumber:'Q10001-4'}]])
  mocks.withTenant.mockImplementation(async (_permission,work)=>work(fixture.tx,ctx))
  mocks.nextQuoteNumber.mockResolvedValue({quoteNumber:'Q10001-4',version:4})
  expect(await copy(source.id)).toEqual({ok:true,data:{id:'copied',quoteNumber:'Q10001-4'}})
  expect(fixture.inserts[0]).toMatchObject({billToAccountId:null,attentionContactId:'contact-1'})
})

it.each(['reseller','destination-customer'])('duplicates into an authorized destination with Attention from %s',async(contactAccountId)=>{
  vi.clearAllMocks();mocks.ownsOrManages.mockReturnValue(true)
  const fixture=txWithSelects([
    [source],[{ownerMemberId:'member-1'}],[sourceLine],
    [{accountId:'destination-customer',ownerMemberId:'member-1',currency:'MYR',bomVersion:1}],
    [sourceBomRow],
    [{id:'reseller',accountType:'reseller',ownerMemberId:'peer'}],
    [{id:'reseller'}],[{accountId:contactAccountId}],
    [{name:'Reseller',code:null,phone:null,address:null}],
    [{firstName:'Billing',lastName:'Contact',email:null,phone:null}],
  ],[[{id:'duplicate',quoteNumber:'Q10600-1'}]])
  mocks.withTenant.mockImplementation(async(_permission,work)=>work(fixture.tx,ctx))
  mocks.nextQuoteNumber.mockResolvedValue({quoteNumber:'Q10600-1',version:1})
  expect(await duplicateQuotation(source.id,{funnelId:'destination',billToAccountId:'reseller',attentionContactId:'billing-contact'})).toEqual({ok:true,data:{id:'duplicate',quoteNumber:'Q10600-1'}})
  expect(mocks.nextQuoteNumber).toHaveBeenCalledWith(fixture.tx,ctx,'destination',{newSeries:true,attentionContactId:'billing-contact',billToAccountId:'reseller'})
  expect(fixture.inserts[0]).toMatchObject({funnelId:'destination',revisionOfId:null,version:1,billToAccountId:'reseller',attentionContactId:'billing-contact',billingSnapshot:{account:{name:'Reseller'},contact:{name:'Billing Contact'}}})
})
it.each([
  {funnel:undefined,error:'Destination funnel not found'},
  {funnel:{accountId:'account',ownerMemberId:'peer',currency:'MYR'},error:'FORBIDDEN'},
  {funnel:{accountId:'account',ownerMemberId:'member-1',currency:'USD'},error:'same currency'},
])('rejects unavailable, unauthorized or incompatible destinations before numbering: $error',async({funnel,error})=>{
  vi.clearAllMocks();mocks.ownsOrManages.mockImplementation((_visible,owner)=>owner==='member-1')
  const fixture=txWithSelects([[source],[{ownerMemberId:'member-1'}],[],funnel?[funnel]:[]])
  mocks.withTenant.mockImplementation(async(_permission,work)=>work(fixture.tx,ctx))
  expect(await duplicateQuotation(source.id,{funnelId:'destination'})).toMatchObject({ok:false,error:expect.stringContaining(error)})
  expect(mocks.nextQuoteNumber).not.toHaveBeenCalled();expect(fixture.inserts).toEqual([])
})


it.each([createQuotationRevision, duplicateQuotation])("preserves customer Attention while the quotation is billed to PSMB", async (copy) => {
  vi.clearAllMocks()
  mocks.ownsOrManages.mockReturnValue(true)
  const billingSnapshot = { account: { name: "PSMB", code: null, phone: null, address: null }, contact: { name: "Dell Customer", email: "customer@example.test", phone: null } }
  const fixture = txWithSelects([
    [{ ...source, billToAccountId: "psmb", billingSnapshot }],
    [{ ownerMemberId: "member-1" }], [sourceLine],
    [{ accountId: "dell", currency: "MYR", bomVersion: 1 }], [sourceBomRow], [{ id: "psmb" }], [{ accountId: "dell" }],
  ], [[{ id: "copy", quoteNumber: "Q10600-1" }]])
  mocks.withTenant.mockImplementation(async (_permission, work) => work(fixture.tx, ctx))
  mocks.nextQuoteNumber.mockResolvedValue({ quoteNumber: "Q10600-1", version: 1 })
  expect(await copy(source.id)).toMatchObject({ ok: true, data: { id: "copy" } })
  expect(fixture.inserts[0]).toMatchObject({ billToAccountId: "psmb", attentionContactId: "contact-1", billingSnapshot })
})


it.each(["dell", "psmb", "unrelated"])("creates PSMB billing with Attention from %s only when related", async (contactAccountId) => {
  vi.clearAllMocks()
  mocks.ownsOrManages.mockReturnValue(true)
  const fixture = txWithSelects([
    [{ id: "funnel-1", accountId: "dell", ownerMemberId: "member-1", currency: "MYR", bomVersion: 1 }],
    [sourceBomRow],
    [{ taxInclusive: false }],
    [{ id: "psmb", accountType: "reseller", ownerMemberId: "member-1" }], [{ accountId: contactAccountId }],
    [{}], [{ name: "PSMB", code: null, phone: null, address: { line1: "PSMB billing street" } }],
    [{ firstName: "Selected", lastName: "Contact", email: null, phone: null }],
  ], [[{ id: "created", quoteNumber: "Q10600-1" }]])
  mocks.withTenant.mockImplementation(async (_permission, work) => work(fixture.tx, ctx))
  mocks.nextQuoteNumber.mockResolvedValue({ quoteNumber: "Q10600-1", version: 1, seriesKey: "Q10600" })
  const result = await createQuotation({ funnelId: "funnel-1", billToAccountId: "psmb", attentionContactId: "chosen", taxSettingId: null, validUntil: null, opportunityProductIds: ["bom-1"] })
  if (contactAccountId === "unrelated") {
    expect(result).toMatchObject({ ok: false })
    expect(fixture.inserts).toEqual([])
    expect(mocks.nextQuoteNumber).not.toHaveBeenCalled()
  } else {
    expect(result).toMatchObject({ ok: true })
    expect(fixture.inserts[0]).toMatchObject({ billToAccountId: "psmb", attentionContactId: "chosen", billingSnapshot: { account: { name: "PSMB" }, contact: { name: "Selected Contact" } } })
  }
})
