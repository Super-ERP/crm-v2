import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import { createIsolatedMigratedDb, type IsolatedMigratedDb } from "./_helpers/pg-test"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { toDateString } from "@/lib/dates"

const runtime = vi.hoisted(() => ({ run: vi.fn(), ctx: null as unknown as ServerContext }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({ getEntitledModuleMap: async () => ({ finance: false }), requireEntitledModule: vi.fn() }))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) =>
    runtime.run(runtime.ctx.tenantId, (tx: Tx) => work(tx, runtime.ctx)),
  requireContext: async () => runtime.ctx,
}))
vi.mock("@/lib/action-result", () => ({
  runAction: async (fn: () => Promise<unknown>) => {
    try {
      return { ok: true, data: await fn() }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { saveFunnelProducts } from "@/server/services/funnel-products"
import { markQuotationWon, type StoredFile } from "@/server/services/quotation-won"
import { createQuotation, updateQuotation } from "@/app/(app)/quotations/actions"

const url = process.env.TEST_DATABASE_ADMIN_URL

describe.skipIf(!url)("Quotation line description sync, approved freeze & BOM tally guard", () => {
  let dbHandle: IsolatedMigratedDb
  let pg: IsolatedMigratedDb["pg"]
  const tenant = randomUUID()
  const account = randomUUID()
  const parent = randomUUID()
  const pipeline = randomUUID()
  const s4a = randomUUID()
  const sWon = randomUUID()
  const today = toDateString()
  const proof: StoredFile = {
    fileName: "po.pdf",
    contentType: "application/pdf",
    byteSize: 12,
    storageKey: "won/po-sync.pdf",
  }

  const mgrCtx = {
    tenantId: tenant,
    memberId: "sync-mgr",
    userId: "sync-mgr",
    isSuperadmin: false,
    can: () => true,
  } as unknown as ServerContext

  const inTx = <T,>(work: (tx: Tx) => Promise<T>) =>
    runtime.run(tenant, work) as Promise<T>

  async function seedFunnelWithBom(prices: string[]) {
    const funnelId = randomUUID()
    await pg`
      insert into funnels(id, tenant_id, opportunity_id, name, account_id, pipeline_id, current_stage_id, owner_member_id, currency, product_type_code, project_natures, project_code, status)
      values(${funnelId}, ${tenant}, ${parent}, ${`Sync Deal ${funnelId.slice(0, 6)}`}, ${account}, ${pipeline}, ${s4a}, 'sync-mgr', 'USD', 'L', '["L"]'::jsonb, ${`SYNC-${funnelId.slice(0, 6)}`}, 'open')
    `
    const saved = await inTx((tx) =>
      saveFunnelProducts(
        tx,
        mgrCtx,
        funnelId,
        prices.map((price, idx) => ({
          description: `Item ${idx + 1}`,
          quantity: "1",
          unitPrice: price,
          discount: "0",
        }))
      )
    )
    return { funnelId, bomIds: saved.rows.map((r) => r.id) }
  }

  beforeAll(async () => {
    dbHandle = await createIsolatedMigratedDb("quote_desc_sync", { max: 4 })
    pg = dbHandle.pg
    await pg`insert into organization(id, name, slug) values(${tenant}, 'Sync test', ${tenant})`
    await pg`insert into "user"(id, name, email) values('sync-mgr', 'Manager', 'sync-mgr@example.invalid')`
    await pg`insert into member(id, organization_id, user_id) values('sync-mgr', ${tenant}, 'sync-mgr')`
    const roleId = randomUUID()
    await pg`insert into roles(id, tenant_id, name) values(${roleId}, ${tenant}, 'Admin')`
    await pg`insert into member_roles(tenant_id, member_id, role_id) values(${tenant}, 'sync-mgr', ${roleId})`
    await pg`insert into membership_profiles(tenant_id, member_id, manager_member_id, role_id, status) values(${tenant}, 'sync-mgr', null, ${roleId}, 'active')`
    await pg`insert into tenant_settings(organization_id, entity_code, product_types, currencies) values(${tenant}, 'SY', '[{"code":"L","name":"License"}]', '["USD"]')`
    await pg`insert into accounts(id, tenant_id, name, code, owner_member_id) values(${account}, ${tenant}, 'Crescent', 'CRES', 'sync-mgr')`
    await pg`insert into opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name) values(${parent}, ${tenant}, ${account}, 'sync-mgr', 2026, 1, 'SYOPP-1', 'SYOPP-1')`
    await pg`insert into pipelines(id, tenant_id, name) values(${pipeline}, ${tenant}, 'Sales')`
    await pg`insert into pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, sort_order, required_fields) values
      (${s4a}, ${tenant}, ${pipeline}, '4a Commit', '4a', 'OPEN', 0, '[]'::jsonb),
      (${sWon}, ${tenant}, ${pipeline}, 'Closed Won', 'won', 'WON', 1, '[]'::jsonb)`
    runtime.ctx = mgrCtx
    runtime.run.mockImplementation(async (tenantId: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.current_tenant', ${tenantId}, true)`)
        return work(tx as unknown as Tx)
      })
    )
  }, 60000)

  afterAll(() => dbHandle?.cleanup())

  it("syncs Markdown descriptions two-way across Funnel BOM and Draft quotes while keeping Approved quotes frozen", async () => {
    const { funnelId, bomIds } = await seedFunnelWithBom(["1000.00"])
    const draftARes = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      opportunityProductIds: [bomIds[0]],
    })
    const draftBRes = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      opportunityProductIds: [bomIds[0]],
    })
    expect(draftARes.ok).toBe(true)
    expect(draftBRes.ok).toBe(true)
    if (!draftARes.ok || !draftBRes.ok) return
    const draftA = draftARes.data.id
    const draftB = draftBRes.data.id

    // 1. Editing Funnel BOM syncs Markdown description into both Draft quotations.
    const fromBom = "# Platform License\n- **Year 1** support\n- ++SLA 99.9%++"
    await inTx((tx) =>
      saveFunnelProducts(tx, mgrCtx, funnelId, [
        { id: bomIds[0], description: fromBom, quantity: "1", unitPrice: "1000.00", discount: "0" },
      ])
    )
    const draftLinesAfterBom = await pg`
      select quotation_id, description from quotation_line_items
      where quotation_id in (${draftA}, ${draftB})
    `
    expect(draftLinesAfterBom.every((r) => r.description === fromBom)).toBe(true)

    // Freeze draftB as Approved with that exact snapshot.
    await pg`update quotations set status = 'approved', approved_at = now() where id = ${draftB}`

    // 2. Editing line description on Draft A syncs back to Funnel BOM, freezes Approved draftB, and marks draftB superseded.
    const fromDraft = "# Platform License v2\nUpdated scope wording"
    const updRes = await updateQuotation(draftA, {
      taxSettingId: null,
      validUntil: null,
      notes: null,
      lines: [{ opportunityProductId: bomIds[0], description: fromDraft }],
    })
    expect(updRes.ok).toBe(true)

    const [bomRow] = await pg`select description from opportunity_products where id = ${bomIds[0]}`
    expect(bomRow.description).toBe(fromDraft)

    const [lineA] = await pg`select description from quotation_line_items where quotation_id = ${draftA}`
    expect(lineA.description).toBe(fromDraft)

    const [lineB] = await pg`select description from quotation_line_items where quotation_id = ${draftB}`
    expect(lineB.description).toBe(fromBom)

    const [quoteB] = await pg`select status::text, bom_superseded_at, bom_superseded_by_id from quotations where id = ${draftB}`
    expect(quoteB.status).toBe("approved")
    expect(quoteB.bom_superseded_at).not.toBeNull()
    expect(quoteB.bom_superseded_by_id).toBe(draftA)
  })

  it("blocks editing Won-linked line descriptions from both Funnel BOM and Draft quotations", async () => {
    const { funnelId, bomIds } = await seedFunnelWithBom(["500.00"])
    const qWonRes = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      opportunityProductIds: [bomIds[0]],
    })
    const qDraftRes = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      opportunityProductIds: [bomIds[0]],
    })
    expect(qWonRes.ok && qDraftRes.ok).toBe(true)
    if (!qWonRes.ok || !qDraftRes.ok) return

    await pg`update quotations set status = 'approved', approved_at = now() where id = ${qWonRes.data.id}`
    await inTx((tx) =>
      markQuotationWon(tx, mgrCtx, {
        quotationId: qWonRes.data.id,
        acceptedOn: today,
        note: "Signed",
        proof,
        noProofReason: null,
        realisationKind: "full",
        source: "manual",
      })
    )

    await expect(
      inTx((tx) =>
        saveFunnelProducts(tx, mgrCtx, funnelId, [
          { id: bomIds[0], description: "Tampered via BOM", quantity: "1", unitPrice: "500.00", discount: "0" },
        ])
      )
    ).rejects.toThrow("active Won quotation")

    const draftEdit = await updateQuotation(qDraftRes.data.id, {
      taxSettingId: null,
      validUntil: null,
      notes: null,
      lines: [{ opportunityProductId: bomIds[0], description: "Tampered via Draft" }],
    })
    expect(draftEdit.ok).toBe(false)
    if (!draftEdit.ok) expect(draftEdit.error).toContain("active Won quotation")
  })

  it("rejects Full realisation on a partial quotation and seeds split milestones for Partial realisation", async () => {
    const { funnelId, bomIds } = await seedFunnelWithBom(["1000.00", "250.00"])
    const qPartialRes = await createQuotation({
      funnelId,
      taxSettingId: null,
      validUntil: null,
      opportunityProductIds: [bomIds[0]],
    })
    expect(qPartialRes.ok).toBe(true)
    if (!qPartialRes.ok) return
    const qId = qPartialRes.data.id
    await pg`update quotations set status = 'approved', approved_at = now() where id = ${qId}`

    await expect(
      inTx((tx) =>
        markQuotationWon(tx, mgrCtx, {
          quotationId: qId,
          acceptedOn: today,
          note: "Wrong mode",
          proof,
          noProofReason: null,
          realisationKind: "full",
          source: "manual",
        })
      )
    ).rejects.toThrow("does not cover the full Funnel BOM")

    const okPartial = await inTx((tx) =>
      markQuotationWon(tx, mgrCtx, {
        quotationId: qId,
        acceptedOn: today,
        note: "Partial PO",
        proof,
        noProofReason: null,
        realisationKind: "partial",
        source: "manual",
      })
    )
    expect(okPartial.outcome).toBe("moved")
    const msRows = await pg`
      select title, amount::text, quotation_id
      from payment_milestones
      where funnel_id = ${funnelId} and deleted_at is null
      order by sort_order
    `
    expect(msRows).toHaveLength(2)
    expect(msRows[0].amount).toBe("1000.00")
    expect(msRows[0].quotation_id).toBe(qId)
    expect(msRows[1].amount).toBe("250.00")
    expect(msRows[1].quotation_id).toBeNull()
  })
})
