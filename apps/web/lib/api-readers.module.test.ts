import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"

import {
  accounts,
  funnels,
  funnelStageHistory,
  intercompanyDealParties,
  intercompanyDeals,
  leads,
  member,
  opportunities,
  persons,
  pipelineStages,
  projects,
  quotations,
  stageApprovalRequests,
} from "@/db/schema"
import { createDisabledModuleMap } from "@/lib/module-registry"
import { accountsList, funnelsFilterOptions, funnelsGet, funnelsList, leadsGet, leadsList, opportunitiesGet, opportunitiesList, personsGet, personsList, quotationsList, quotationsGet } from "@/lib/api-readers"
import type { QuotationStatus } from "@/lib/quotation-transitions"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"

const moduleState = vi.hoisted(() => ({
  map: {
    projects: false,
    salesOrders: false,
    finance: false,
    forecast: false,
    audit: false,
    advancedRoles: false,
    documentation: false,
  },
}))

vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: vi.fn(async () => moduleState.map),
}))

const ctx = {
  tenantId: "tenant-1",
  memberId: "member-1",
  isSuperadmin: true,
  can: () => true,
} as unknown as ServerContext

function tableTx(entries: Array<[object, unknown[]]>): Tx & {
  whereCalls: Array<{ table: object | undefined; condition: unknown }>
  joins: object[]
  limits: number[]
  offsets: number[]
  orderCalls: SQL[][]
} {
  const queues = new Map(entries.map(([table, values]) => [table, [...values]]))
  const whereCalls: Array<{ table: object | undefined; condition: unknown }> = []
  const joins: object[] = []
  const limits: number[] = []
  const offsets: number[] = []
  const orderCalls: SQL[][] = []
  return {
    execute: vi.fn(async () => []),
    select: vi.fn(() => {
      let value: unknown = []
      let currentTable: object | undefined
      const promise = () => Promise.resolve(value)
      const chain: Record<string, unknown> = {
        from: vi.fn((table: object) => {
          currentTable = table
          value = queues.get(table)?.shift() ?? []
          return chain
        }),
        innerJoin: vi.fn((table: object) => {
          joins.push(table)
          return chain
        }),
        leftJoin: vi.fn((table: object) => {
          joins.push(table)
          return chain
        }),
        where: vi.fn((condition: unknown) => {
          whereCalls.push({ table: currentTable, condition })
          return chain
        }),
        orderBy: vi.fn((...values: SQL[]) => { orderCalls.push(values); return chain }),
        groupBy: vi.fn(() => chain),
        limit: vi.fn((value: number) => {
          limits.push(value)
          return chain
        }),
        offset: vi.fn((value: number) => {
          offsets.push(value)
          return chain
        }),
        then: (resolve: (result: unknown) => unknown, reject: (error: unknown) => unknown) =>
          promise().then(resolve, reject),
      }
      return chain
    }),
    whereCalls,
    joins,
    limits,
    offsets,
    orderCalls,
  } as unknown as Tx & {
    whereCalls: Array<{ table: object | undefined; condition: unknown }>
    joins: object[]
    limits: number[]
    offsets: number[]
    orderCalls: SQL[][]
  }
}

describe("module-owned nested API readers", () => {
  beforeEach(() => {
    moduleState.map = createDisabledModuleMap()
  })

  it("totals all matching stage rows by currency independently of the loaded page", async () => {
    const tx = tableTx([[funnels, [[{id:"loaded", currency:"USD", estimatedAmount:"0", amount:"500"}],
      [{currency:"MYR",count:26,valueTotal:"2600"},{currency:"USD",count:2,valueTotal:"120"}]]]])
    const result = await funnelsList(tx, ctx, {limit:25,offset:25,stageId:"stage-1"})
    expect(result.total).toBe(28)
    expect(result.valueTotalsByCurrency).toEqual([{currency:"MYR",total:"2600"},{currency:"USD",total:"120"}])
    expect(tx.limits).toEqual([25])
    expect(tx.offsets).toEqual([25])
    const dialect = new PgDialect()
    for (const call of tx.whereCalls.filter(call=>call.table===funnels)) {
      expect(dialect.sqlToQuery(call.condition as SQL).params).toContain("stage-1")
    }
  })

  it("resolves Account owner separately from the internal Opportunity owner", async () => {
    const tx = tableTx([
      [opportunities, [[{id:"o", accountId:"a", ownerMemberId:"opp-owner"}]]],
      [accounts, [[{name:"Account",currency:"MYR",ownerMemberId:"account-owner"}]]],
      [member, [[{name:"Opportunity owner"}],[{name:"Account owner"}]]],
      [funnels, [[]]],
    ])
    const result = await opportunitiesGet(tx,ctx,"o")
    expect(result?.ownerName).toBe("Opportunity owner")
    // Deal value needs both figures: quotation or Deal Scope value first, estimate as the fallback.
    const childSelect = vi.mocked(tx.select).mock.calls.map(call => call[0] as unknown as Record<string, unknown>).find(fields => fields?.stageKind)
    expect(childSelect).toMatchObject({ amount: funnels.amount, estimatedAmount: funnels.estimatedAmount })
    expect(result?.accountOwnerName).toBe("Account owner")
  })

  it("resolves a converted lead's actual accessible Opportunity, independent of its Pipeline", async () => {
    const tx = tableTx([
      [leads, [[{id:"l",ownerMemberId:"member-1",pipelineId:null,convertedOpportunityId:"o"}]]],
      [opportunities, [[{name:"Modernization",code:"OPP-001"}]]],
    ])
    const result = await leadsGet(tx,ctx,"l")
    expect(result?.convertedOpportunityLabel).toBe("OPP-001 — Modernization")
    const query = new PgDialect().sqlToQuery(tx.whereCalls.find(call=>call.table===opportunities)!.condition as SQL)
    expect(query.sql).toContain('"opportunities"."deleted_at"')
  })

  it("hides an inaccessible parent's CRM code on an owned active funnel", async () => {
    const rep = { ...ctx, isSuperadmin: false, can: (permission: string) => permission === "opportunities.view" }
    const tx = tableTx([
      [funnels, [[{ id: "f", accountId: "a", opportunityId: "o", ownerMemberId: "member-1", currentStageId: "s", pipelineId: "p", status: "open", projectCode: "OWN-CODE", crossDealProjectCode: null }]]],
      [accounts, [[{ name: "Account" }]]],
      [opportunities, [[{ id: "o", ownerMemberId: "other", projectCode: "PRIVATE-CRM" }]]],
      [pipelineStages, [[{ id: "s", code: "4a", kind: "OPEN", name: "Commit" }], []]],
    ])
    const detail = await funnelsGet(tx, rep, "f")
    expect(detail?.opportunity.projectCode).toBe("OWN-CODE")
    expect(detail?.container?.projectCode).toBeNull()
  })

  it("uses the detail-page parent fallback for Funnel cards, filtering and sorting", async () => {
    const tx = tableTx([[funnels, [[], [{count:0}]]]])
    await funnelsList(tx, ctx, {limit:25,offset:0, query:{search:'',selections:{},
      sorting:[{id:'projectCode',desc:false}], filterTree:{kind:'group',id:'r',logic:'and',children:[
        {kind:'condition',id:'c',fieldId:'projectCode',operator:'equals',value:'PARENT-CODE'}]}}})
    const dialect = new PgDialect()
    const selection = (tx.select as ReturnType<typeof vi.fn>).mock.calls.find(([fields]) => fields?.projectCode)?.[0]
    for (const expression of [selection.projectCode, tx.orderCalls[0][0],
      ...tx.whereCalls.filter(call=>call.table===funnels).map(call=>call.condition as SQL)]) {
      const compiled = dialect.sqlToQuery(expression)
      expect(compiled.sql).toContain('coalesce')
      expect(compiled.sql).toContain('"opportunities"."project_code"')
      expect(compiled.sql).toContain('"opportunities"."deleted_at"')
    }
  })

  it("does not query or return project rows from a core person detail", async () => {
    const tx = tableTx([
      [persons, [[{ person: { id: "person-1" }, accountName: "Acme", accountOwner: "member-1" }]]],
      [funnels, [[{ id: "funnel-1", name: "Deal" }]]],
      [projects, [[{ id: "project-secret", name: "Secret project" }]]],
    ])

    const detail = await personsGet(tx, ctx, "person-1")

    expect(detail?.projects).toEqual([])
    expect((tx.select as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2)
  })

  it("orders funnel stage views by award/close timeline by default, keeps nulls last on explicit sorts, and broadens search", async () => {
    const dialect = new PgDialect()

    const defaultTx = tableTx([[funnels, [[], [{ count: 0 }]]]])
    await funnelsList(defaultTx, ctx, { limit: 25, offset: 0, stageId: "stage-1" })
    const defaultOrder = defaultTx.orderCalls[0]!.map((expr) => dialect.sqlToQuery(expr).sql)
    expect(defaultOrder[0]).toContain('coalesce("funnels"."award_date", "funnels"."expected_close_date", "funnels"."actual_close_date") DESC NULLS LAST')
    expect(defaultOrder[1]).toContain('"funnels"."updated_at" desc')

    for (const [field, descFlag, expectedClause] of [
      ["awardDate", false, '"funnels"."award_date" ASC NULLS LAST'],
      ["awardDate", true, '"funnels"."award_date" DESC NULLS LAST'],
      ["expectedCloseDate", false, '"funnels"."expected_close_date" ASC NULLS LAST'],
      ["expectedCloseDate", true, '"funnels"."expected_close_date" DESC NULLS LAST'],
      ["projectCode", false, "ASC NULLS LAST"],
      ["projectCode", true, "DESC NULLS LAST"],
    ] as const) {
      const sortTx = tableTx([[funnels, [[], [{ count: 0 }]]]])
      await funnelsList(sortTx, ctx, {
        limit: 25,
        offset: 0,
        query: { search: "", selections: {}, sorting: [{ id: field, desc: descFlag }] },
      })
      expect(dialect.sqlToQuery(sortTx.orderCalls[0]![0]!).sql).toContain(expectedClause)
    }

    const searchTx = tableTx([[funnels, [[], [{ count: 0 }]]]])
    await funnelsList(searchTx, ctx, {
      limit: 25,
      offset: 0,
      query: { search: "QMOPP-2026", selections: {} },
    })
    const whereSql = dialect.sqlToQuery(searchTx.whereCalls[0]!.condition as SQL).sql
    expect(whereSql).toContain('"funnels"."name"')
    expect(whereSql).toContain('"accounts"."name"')
    expect(whereSql).toContain('"opportunities"."code"')
    expect(whereSql).toContain('"funnels"."purchase_order_number"')
    expect(whereSql).toContain('"user"."name"')
  })

  it("orders stage filter options by pipeline sequence and returns award years descending", async () => {
    const tx = tableTx([[funnels, [[{
      expectedCloseYears: [{ value: "2025", label: "2025" }, { value: "2026", label: "2026" }],
      awardYears: [{ value: "2024", label: "2024" }, { value: "2026", label: "2026" }],
      accounts: [],
      opportunities: [],
      funnels: [],
      accountOwners: [],
      owners: [],
      stages: [
        { value: "s3", label: "Zeta", sortOrder: 1 },
        { value: "s1", label: "Alpha", sortOrder: 3 },
        { value: "s2", label: "Middle", sortOrder: 2 },
      ],
    }]]]])
    const options = await funnelsFilterOptions(tx, ctx)
    expect(options.expectedCloseYears).toEqual([
      { value: "2026", label: "2026" },
      { value: "2025", label: "2025" },
    ])
    expect(options.awardYears).toEqual([
      { value: "2026", label: "2026" },
      { value: "2024", label: "2024" },
    ])
    expect(options.stages).toEqual([
      { value: "s3", label: "Zeta" },
      { value: "s2", label: "Middle" },
      { value: "s1", label: "Alpha" },
    ])
  })

  it("sorts funnel relationship columns by their displayed labels", async () => {
    for (const [id, expression] of [["opportunityId", '"opportunities"."name"'], ["accountOwnerMemberId", '"funnel_account_owner_user"."name"'], ["stageId", '"pipeline_stages"."name"']]) {
      const tx = tableTx([[funnels, [[], [{ count: 0 }]]]])
      await funnelsList(tx, ctx, {limit:25,offset:0,query:{search:'',selections:{},sorting:[{id,desc:false}]}})
      expect(new PgDialect().sqlToQuery(tx.orderCalls[0][0]).sql).toContain(expression)
    }
  })

  it("does not query or return intercompany parties from the funnel list", async () => {
    const tx = tableTx([
      [funnels, [[{ id: "funnel-1", name: "Deal" }], [{ count: 1 }]]],
      [intercompanyDealParties, [[{
        funnelId: "funnel-1",
        partnerEntityId: "partner-secret",
        partnerName: "Secret partner",
        shareType: "percent",
        shareValue: "40",
        currency: "MYR",
        manualFxRate: null,
      }]]],
    ])

    const result = await funnelsList(tx, ctx, { limit: 50, offset: 0 })

    expect(result.rows[0]?.parties).toEqual([])
    expect((tx.select as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2)
  })

  it("returns typed soft-deleted quotation history for funnel revision actions", async () => {
    const deletedAt = new Date("2026-08-18T00:00:00Z")
    const tx = tableTx([
      [funnels, [[{
        id: "funnel-1",
        accountId: "account-1",
        opportunityId: "opportunity-1",
        ownerMemberId: "member-1",
        currentStageId: "stage-1",
        pipelineId: "pipeline-1",
        primaryPersonId: null,
        primaryQuotationId: null,
        isIntercompany: false,
      }]]],
      [accounts, [[{ name: "Acme" }]]],
      [opportunities, [[{ id: "opportunity-1" }]]],
      [member, [[{ name: "Owner" }]]],
      [pipelineStages, [[{ id: "stage-1", name: "Open" }], [{ id: "stage-1", name: "Open" }]]],
      [quotations, [[{
        id: "quote-1",
        quoteNumber: "Q10001-1",
        status: "sent",
        total: "100.00",
        currency: "MYR",
        isPrimary: false,
        deletedAt,
      }]]],
      [funnelStageHistory, [[]]],
      [stageApprovalRequests, [[]]],
    ])

    const detail = await funnelsGet(tx, ctx, "funnel-1")

    expect(detail).not.toBeNull()
    const quotation = detail!.quotations[0]!
    const status: QuotationStatus = quotation.status
    expect(status).toBe("sent")
    expect(quotation.deletedAt).toBe(deletedAt)

    const quotationSelection = (tx.select as ReturnType<typeof vi.fn>).mock.calls.find(
      ([selection]) =>
        selection &&
        typeof selection === "object" &&
        (selection as Record<string, unknown>).status === quotations.status &&
        (selection as Record<string, unknown>).deletedAt === quotations.deletedAt
    )
    expect(quotationSelection).toBeDefined()

    const quotationWhere = tx.whereCalls.find(({ table }) => table === quotations)
    expect(quotationWhere).toBeDefined()
    const query = new PgDialect().sqlToQuery(quotationWhere!.condition as SQL<unknown>)
    expect(query.sql).not.toContain('"quotations"."deleted_at"')
  })

  it("returns account, funnel, and parent opportunity details for quotation filters", async () => {
    const tx = tableTx([
      [quotations, [[{
        q: { id: "quote-1", quoteNumber: "Q10001-1", funnelId: "funnel-1" },
        accountId: "account-1",
        accountName: "Acme Ltd",
        accountCode: "ACM-01",
        funnelId: "funnel-1",
        funnelName: "ERP migration",
        projectCode: "SF-ORIGINAL-001",
        crossDealProjectCode: "SF-CROSS-002",
        opportunityId: "opportunity-1",
        opportunityCode: "OPP-27-001",
        opportunityName: "FY27 Modernization",
        lineItemCount: 2,
      }], [{ count: 1 }]]],
    ])

    const result = await quotationsList(tx, ctx, { limit: 500, offset: 0 })

    expect(result.rows[0]).toMatchObject({
      id: "quote-1",
      accountId: "account-1",
      accountName: "Acme Ltd",
      accountCode: "ACM-01",
      funnelName: "ERP migration",
      opportunityId: "opportunity-1",
      opportunityCode: "OPP-27-001",
      opportunityName: "FY27 Modernization",
    })
    expect(tx.joins).toContain(accounts)
    expect(result.rows[0]).toMatchObject({ projectCode: "SF-ORIGINAL-001", crossDealProjectCode: "SF-CROSS-002" })
    const selection = (tx.select as ReturnType<typeof vi.fn>).mock.calls[0]![0]
    expect(new PgDialect().sqlToQuery(selection.projectCode).sql).toContain("code_stage.kind = 'OPEN'")
    expect(new PgDialect().sqlToQuery(selection.crossDealProjectCode).sql).toContain("code_stage.kind = 'WON'")
    expect(tx.joins).not.toContain(projects)
    expect(tx.joins).toContain(opportunities)
  })

  it("returns the linked funnel codes on quotation detail with Projects disabled", async () => {
    const tx = tableTx([[quotations, [[{
      q: { id: "quote-1", funnelId: "funnel-1" },
      opportunityName: "Funnel", oppOwner: "member-1",
      projectCode: "SF-001", crossDealProjectCode: "SF-CROSS-001",
    }]]]])
    const detail = await quotationsGet(tx, ctx, "quote-1")
    expect(detail).toMatchObject({ projectCode: "SF-001", crossDealProjectCode: "SF-CROSS-001" })
    const selection = (tx.select as ReturnType<typeof vi.fn>).mock.calls[0]![0]
    expect(new PgDialect().sqlToQuery(selection.projectCode).sql).toContain("code_stage.kind = 'OPEN'")
    expect(new PgDialect().sqlToQuery(selection.crossDealProjectCode).sql).toContain("code_stage.kind = 'WON'")
    expect(tx.joins).not.toContain(projects)
  })

  it("rolls up distinct child codes separately from the opportunity identifier with Projects disabled", async () => {
    const tx = tableTx([
      [opportunities, [[{ id: "opp-1", code: "OPP-26-001" }], [{ count: 1 }]]],
      [funnels, [[{ opportunityId: "opp-1", n: 3, projectCodes: ["SF-001", "SF-002"], crossDealProjectCodes: ["CROSS-001"] }]]],
    ])
    const result = await opportunitiesList(tx, ctx, { limit: 25, offset: 0 })
    expect(result.rows[0]).toMatchObject({ code: "OPP-26-001", funnelCount: 3, projectCodes: ["SF-001", "SF-002"], crossDealProjectCodes: ["CROSS-001"] })
    const selection = (tx.select as ReturnType<typeof vi.fn>).mock.calls.find(([value]) => value?.projectCodes)?.[0]
    const query = new PgDialect().sqlToQuery(selection.projectCodes as SQL<unknown>)
    expect(query.sql).toContain('array_agg(distinct CASE WHEN')
    expect(query.sql).toContain("coalesce(nullif(\"funnels\".\"project_code\", '')")
    expect(query.sql).toContain('THEN "opportunities"."project_code" ELSE NULL END')
    expect(tx.joins).not.toContain(projects)
  })

  it("applies quotation search and filters before limiting a page", async () => {
    const tx = tableTx([[quotations, [[], [{ count: 42 }]]]])
    await quotationsList(tx, ctx, {
      limit: 25,
      offset: 50,
      query: { search: "Acme", accountIds: ["account-1"], statuses: ["draft"] },
    })

    expect(tx.limits).toEqual([25])
    expect(tx.offsets).toEqual([50])
    const where = tx.whereCalls.filter(({ table }) => table === quotations)
    expect(where).toHaveLength(2)
    for (const call of where) {
      const compiled = new PgDialect().sqlToQuery(call.condition as SQL<unknown>)
      expect(compiled.params).toContain("account-1")
      expect(compiled.params).toContain("draft")
      expect(compiled.params).toContain("%Acme%")
    }
  })

  it("uses the same bounded funnel stage, owner, and search conditions for rows and totals", async () => {
    const tx = tableTx([[funnels, [[], [{ currency:"MYR", count: 31, valueTotal: "130000" }]]]])
    const result = await funnelsList(tx, ctx, {
      limit: 25, offset: 25, stageId: "stage-1",
      query: { search: "Acme", selections: { accountOwnerMemberId: ["member-2"], status: ["open"] } },
    })
    expect(result).toMatchObject({ total: 31, valueTotalsByCurrency: [{currency:"MYR",total:"130000"}] })
    expect(tx.limits).toEqual([25])
    expect(tx.offsets).toEqual([25])
    const where = tx.whereCalls.filter(({ table }) => table === funnels)
    expect(where).toHaveLength(2)
    for (const call of where) {
      const params = new PgDialect().sqlToQuery(call.condition as SQL<unknown>).params
      expect(params).toContain("stage-1")
      expect(params).toContain("member-2")
      expect(params).toContain("open")
      expect(params).toContain("%Acme%")
    }
  })

  it("filters accounts, contacts, leads, and opportunities before their page limits", async () => {
    const cases = [
      { table: accounts, run: (tx: Tx) => accountsList(tx, ctx, { limit: 25, offset: 50, query: { search: "Acme", selections: { industry: ["Technology"] } } }), selected: "Technology" },
      { table: persons, run: (tx: Tx) => personsList(tx, ctx, { limit: 25, offset: 50, query: { search: "Acme", selections: { accountName: ["Acme"] } } }), selected: "Acme" },
      { table: leads, run: (tx: Tx) => leadsList(tx, ctx, { limit: 25, offset: 50, query: { search: "Acme", selections: { status: ["new"] } } }), selected: "new" },
      { table: opportunities, run: (tx: Tx) => opportunitiesList(tx, ctx, { limit: 25, offset: 50, query: { search: "Acme", selections: { accountId: ["account-1"] } } }), selected: "account-1" },
    ]
    for (const item of cases) {
      const tx = tableTx([[item.table, [[], [{ count: 0 }]]]])
      await item.run(tx)
      expect(tx.limits).toEqual([25])
      expect(tx.offsets).toEqual([50])
      const where = tx.whereCalls.filter(({ table }) => table === item.table)
      expect(where).toHaveLength(2)
      for (const call of where) {
        const params = new PgDialect().sqlToQuery(call.condition as SQL<unknown>).params
        expect(params).toContain("%Acme%")
        expect(params).toContain(item.selected)
      }
    }
  })

  it("does not query or return parties or partner responses from funnel detail", async () => {
    const tx = tableTx([
      [funnels, [[{
        id: "funnel-1",
        accountId: "account-1",
        opportunityId: "opportunity-1",
        ownerMemberId: "member-1",
        currentStageId: "stage-1",
        pipelineId: "pipeline-1",
        primaryPersonId: null,
        primaryQuotationId: null,
        isIntercompany: true,
      }]]],
      [accounts, [[{ name: "Acme" }]]],
      [opportunities, [[{ id: "opportunity-1" }]]],
      [intercompanyDealParties, [[{
        funnelId: "funnel-1",
        partnerEntityId: "partner-secret",
        partnerName: "Secret partner",
        shareType: "percent",
        shareValue: "40",
        currency: "MYR",
        manualFxRate: null,
      }]]],
      [intercompanyDeals, [[{
        partnerEntityId: "partner-secret",
        response: "accepted",
        reason: null,
        respondedAt: new Date("2026-01-01"),
      }]]],
      [member, [[{ name: "Owner" }]]],
      [pipelineStages, [[{ id: "stage-1", name: "Open" }], [{ id: "stage-1", name: "Open" }]]],
      [quotations, [[]]],
      [funnelStageHistory, [[]]],
      [stageApprovalRequests, [[]]],
    ])

    const detail = await funnelsGet(tx, ctx, "funnel-1")

    expect(detail?.parties).toEqual([])
    expect(detail?.partnerResponses).toEqual([])
    expect((tx.select as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(9)
  })
})
