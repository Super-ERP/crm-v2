import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { Tx } from "@/db"
import type { ServerContext } from "@/lib/server-context"
import { PERMISSIONS } from "@/lib/permissions"
import { toDateString } from "@/lib/dates"

const runtime = vi.hoisted(() => ({ run: vi.fn(), ctx: null as unknown as ServerContext }))
vi.mock("@/db", () => ({ db: {}, runInTenant: runtime.run }))
vi.mock("@/lib/modules.server", () => ({
  getEntitledModuleMap: async () => ({ finance: false, projects: false, advancedRoles: true }),
  requireEntitledModule: vi.fn(async () => true),
}))
vi.mock("@/lib/actions", () => ({
  withTenant: async (_p: string, work: (tx: Tx, ctx: ServerContext) => unknown) =>
    runtime.run(runtime.ctx.tenantId, (tx: Tx) => work(tx, runtime.ctx)),
  requireContext: async () => runtime.ctx,
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/server/services/mailer", () => ({ scheduleOutboxDrain: vi.fn() }))

import { saveBillingSchedule } from "@/server/services/billing-schedule"
import { saveFunnelProducts } from "@/server/services/funnel-products"
import { markQuotationWon, type StoredFile } from "@/server/services/quotation-won"

const url = process.env.TEST_DATABASE_ADMIN_URL

type JournalEntry = { idx: number; tag: string }

describe.skipIf(!url)("0116 -> 0129 migration upgrade & reseller attribution fixes", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  let journal: JournalEntry[]

  const tenant = randomUUID()
  const memberId = "m-0129"
  const userId = "u-0129"
  const zurichId = randomUUID()
  const zurichBranchId = randomUUID()
  const zurichContactId = randomUUID()
  const psmbId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const st4aId = randomUUID()
  const stWonId = randomUUID()
  const prodId = randomUUID()
  const fResellerId = randomUUID()
  const fSubId = randomUUID()
  const fVoidedId = randomUUID()
  const qResellerId = randomUUID()
  const qSubId = randomUUID()
  const mResellerId = randomUUID()
  const mSubId = randomUUID()
  const mVoidedId = randomUUID()
  const mVoidedPost117Id = randomUUID()
  const ownerRoleId = randomUUID()
  const adminRoleId = randomUUID()
  const salesAdminRoleId = randomUUID()
  const managerRoleId = randomUUID()

  const proof: StoredFile = {
    fileName: "po.pdf",
    contentType: "application/pdf",
    byteSize: 128,
    storageKey: "test-0129/po.pdf",
  }

  const fullCtx: ServerContext = {
    tenantId: tenant,
    memberId,
    userId,
    userName: "Owner Reviewer",
    userEmail: "owner@0129.invalid",
    isSuperadmin: false,
    tierLevel: 100,
    roleName: "Owner",
    status: "active",
    tenantSuspended: false,
    subscriptionInactive: false,
    permissions: new Set(Object.values(PERMISSIONS)),
    can: () => true,
  }

  async function runMigrationsRange(fromIdx: number, toIdx: number) {
    const migDir = resolve(process.cwd(), "db/migrations")
    for (const entry of journal) {
      if (entry.idx < fromIdx || entry.idx > toIdx) continue
      const sqlText = readFileSync(resolve(migDir, `${entry.tag}.sql`), "utf8")
      const stmts = sqlText
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean)
      for (const stmt of stmts) {
        await pg.unsafe(stmt)
      }
    }
  }

  beforeAll(async () => {
    const uri = new URL(url!)
    uri.pathname = "/postgres"
    admin = postgres(uri.toString(), { max: 1, onnotice: () => {} })
    dbName = "crm_m0129_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2, onnotice: () => {} })

    const parsedJournal = JSON.parse(
      readFileSync(resolve(process.cwd(), "db/migrations/meta/_journal.json"), "utf8")
    ) as { entries: JournalEntry[] }
    journal = parsedJournal.entries

    // Baseline schema at v1.2.216 (migrations 0000..0116)
    await runMigrationsRange(0, 116)

    runtime.ctx = fullCtx
    runtime.run.mockImplementation(async (_t: string, work: (tx: Tx) => unknown) =>
      drizzle(pg).transaction(async (tx) => work(tx as unknown as Tx))
    )
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("upgrades 0116 -> 0129 safely: repairs 0117 reseller milestones, preserves subaccounts, expands funnel months, grants records.manage_all to Owner/Admin", async () => {
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Upgrade 0129 Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES (${userId}, 'Owner Reviewer', 'owner@0129.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES (${memberId}, ${tenant}, ${userId})`
    await pg`INSERT INTO tenant_settings(organization_id, entity_code, quote_next_number, quote_pad_width, product_types, currencies, default_currency)
      VALUES (${tenant}, 'QM', 500, 4, '[{"code":"L","name":"License"}]', '["MYR"]'::jsonb, 'MYR')`

    await pg`INSERT INTO roles(id, tenant_id, name, is_system) VALUES
      (${ownerRoleId}, ${tenant}, 'Owner', true),
      (${adminRoleId}, ${tenant}, 'Admin', true),
      (${salesAdminRoleId}, ${tenant}, 'Sales Admin', true),
      (${managerRoleId}, ${tenant}, 'Manager', true)`
    await pg`INSERT INTO membership_profiles(member_id, tenant_id, role_id, status)
      VALUES (${memberId}, ${tenant}, ${ownerRoleId}, 'active')`

    await pg`INSERT INTO products(id, tenant_id, name, product_code, standard_price, uom, currency)
      VALUES (${prodId}, ${tenant}, 'Tableau License', 'TBL', 1000, 'Seat', 'MYR')`

    await pg`INSERT INTO accounts(id, tenant_id, parent_account_id, name, code, account_type, is_customer, owner_member_id, currency) VALUES
      (${zurichId}, ${tenant}, NULL, 'Zurich Life', 'ZUR', 'client', true, ${memberId}, 'MYR'),
      (${zurichBranchId}, ${tenant}, ${zurichId}, 'Zurich Branch', 'ZURB', 'client', false, ${memberId}, 'MYR'),
      (${psmbId}, ${tenant}, NULL, 'PSMB Reseller', 'PSMB', 'reseller', false, ${memberId}, 'MYR')`

    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, email, owner_member_id, is_primary)
      VALUES (${zurichContactId}, ${tenant}, ${zurichId}, 'Zurich Contact', 'contact@zurich.invalid', ${memberId}, true)`

    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES (${pipelineId}, ${tenant}, 'Sales', true)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, probability, sort_order) VALUES
      (${st4aId}, ${tenant}, ${pipelineId}, '4a', '4a', 'OPEN', 90, 4),
      (${stWonId}, ${tenant}, ${pipelineId}, 'Closed Won', 'won', 'WON', 100, 5)`

    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, owner_contact_id, opportunity_year, opportunity_number, code, name, currency, project_nature_code, project_natures)
      VALUES (${oppId}, ${tenant}, ${zurichId}, ${memberId}, ${zurichContactId}, 2026, 1, 'QMOPP-2026-0001', 'QMOPP-2026-0001', 'MYR', 'L', '["L"]'::jsonb)`

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, account_id, pipeline_id, current_stage_id, owner_member_id, name, status, amount, currency, expected_invoice_month, expected_invoice_year) VALUES
      (${fResellerId}, ${tenant}, ${oppId}, ${zurichId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Reseller Funnel', 'open', 10000, 'MYR', 'Mar', 2026),
      (${fSubId}, ${tenant}, ${oppId}, ${zurichId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Subsidiary Funnel', 'open', 8000, 'MYR', 'Sep', 2026),
      (${fVoidedId}, ${tenant}, ${oppId}, ${zurichId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Voided Funnel', 'open', 500, 'MYR', 'Jan', 2026)`

    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, version, is_primary, status, currency, subtotal, discount_total, tax_total, total, bill_to_account_id) VALUES
      (${qResellerId}, ${tenant}, ${fResellerId}, 'Q10001-1', 1, true, 'sent', 'MYR', 10000, 0, 0, 10000, ${psmbId}),
      (${qSubId}, ${tenant}, ${fSubId}, 'Q10002-1', 1, true, 'sent', 'MYR', 8000, 0, 0, 8000, ${zurichBranchId})`

    await pg`UPDATE funnels SET primary_quotation_id = ${qResellerId} WHERE id = ${fResellerId}`
    await pg`UPDATE funnels SET primary_quotation_id = ${qSubId} WHERE id = ${fSubId}`

    await pg`INSERT INTO payment_milestones(id, tenant_id, funnel_id, quotation_id, title, amount, expected_invoice_month, expected_invoice_year, sort_order) VALUES
      (${mResellerId}, ${tenant}, ${fResellerId}, ${qResellerId}, 'Reseller Full', 10000, 'Mar', 2026, 0),
      (${mSubId}, ${tenant}, ${fSubId}, ${qSubId}, 'Branch Full', 8000, 'Sep', 2026, 0),
      (${mVoidedId}, ${tenant}, ${fVoidedId}, NULL, 'Voided Reseller MS', 100, 'Jan', 2026, 9)`

    // Mark voided funnel & voided milestone via approved record_void_requests (read-only guard active)
    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, status, reason, impact, requester_member_id) VALUES
      (${tenant}, 'funnel', ${fVoidedId}, 'approved', 'void funnel test', '{}'::jsonb, ${memberId}),
      (${tenant}, 'payment_milestone', ${mVoidedId}, 'approved', 'void ms test', '{}'::jsonb, ${memberId})`

    // Run released migrations 0117..0128 first (simulating Staging before 0129)
    await runMigrationsRange(117, 128)

    // Inject out-of-family reseller contamination that occurred under v1.2.218 before 0129
    const badProdId = randomUUID()
    const goodProdId = randomUUID()
    await pg`INSERT INTO opportunity_products(id, tenant_id, funnel_id, account_id, description, quantity, unit_price, total_price) VALUES
      (${badProdId}, ${tenant}, ${fResellerId}, ${psmbId}, 'Contaminated Reseller Line', 1, 10000, 10000),
      (${goodProdId}, ${tenant}, ${fSubId}, ${zurichBranchId}, 'Valid Branch Line', 1, 8000, 8000)`

    const badQuoteLineId = randomUUID()
    const goodQuoteLineId = randomUUID()
    await pg`INSERT INTO quotation_line_items(id, tenant_id, quotation_id, account_id, description, quantity, unit_price, line_subtotal, line_total) VALUES
      (${badQuoteLineId}, ${tenant}, ${qResellerId}, ${psmbId}, 'Reseller Quote Line', 1, 10000, 10000, 10000),
      (${goodQuoteLineId}, ${tenant}, ${qSubId}, ${zurichBranchId}, 'Branch Quote Line', 1, 8000, 8000, 8000)`

    // Also simulate an approved-voided milestone that already carries out-of-family account_id + 'Sept' before 0129
    await pg`INSERT INTO payment_milestones(id, tenant_id, funnel_id, quotation_id, account_id, title, amount, expected_invoice_month, expected_invoice_year, sort_order)
      VALUES (${mVoidedPost117Id}, ${tenant}, ${fVoidedId}, NULL, ${psmbId}, 'Voided Post-0117 MS', 50, 'Sept', 2026, 10)`
    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, status, reason, impact, requester_member_id)
      VALUES (${tenant}, 'payment_milestone', ${mVoidedPost117Id}, 'approved', 'void post-0117 ms test', '{}'::jsonb, ${memberId})`

    // Apply repair migration 0129
    await runMigrationsRange(129, 129)

    // 1. Out-of-family reseller milestone repaired to End Customer (Zurich), subaccount milestone kept, voided untouched
    const [mRes] = await pg`SELECT account_id, expected_invoice_month, expected_invoice_year FROM payment_milestones WHERE id = ${mResellerId}`
    expect(mRes).toEqual({ account_id: zurichId, expected_invoice_month: "March", expected_invoice_year: 2026 })

    const [mSub] = await pg`SELECT account_id, expected_invoice_month FROM payment_milestones WHERE id = ${mSubId}`
    expect(mSub).toEqual({ account_id: zurichBranchId, expected_invoice_month: "September" })

    const [mVoid] = await pg`SELECT account_id, expected_invoice_month FROM payment_milestones WHERE id = ${mVoidedId}`
    expect(mVoid).toEqual({ account_id: null, expected_invoice_month: "Jan" })

    const [mVoidPost117] = await pg`SELECT account_id, expected_invoice_month FROM payment_milestones WHERE id = ${mVoidedPost117Id}`
    expect(mVoidPost117).toEqual({ account_id: psmbId, expected_invoice_month: "Sept" })

    // 2. Funnel expected_invoice_month normalized while voided funnel stays untouched
    expect((await pg`SELECT expected_invoice_month FROM funnels WHERE id = ${fResellerId}`)[0].expected_invoice_month).toBe("March")
    expect((await pg`SELECT expected_invoice_month FROM funnels WHERE id = ${fSubId}`)[0].expected_invoice_month).toBe("September")
    expect((await pg`SELECT expected_invoice_month FROM funnels WHERE id = ${fVoidedId}`)[0].expected_invoice_month).toBe("Jan")

    // Saving the billing schedule on the repaired reseller funnel must now succeed and sync the funnel month
    await runtime.run(tenant, async (tx: Tx) => {
      await saveBillingSchedule(tx, {
        funnelId: fResellerId,
        rows: [
          {
            id: mResellerId,
            title: "Reseller Full",
            amount: "10000.00",
            accountId: mRes.account_id,
            expectedInvoiceMonth: "April",
            expectedInvoiceYear: 2026,
          },
        ],
      })
    })
    const [mSaved] = await pg`SELECT expected_invoice_month FROM payment_milestones WHERE id = ${mResellerId}`
    expect(mSaved.expected_invoice_month).toBe("April")
    expect((await pg`SELECT expected_invoice_month FROM funnels WHERE id = ${fResellerId}`)[0].expected_invoice_month).toBe("April")

    // 3. Out-of-family opportunity_products & quotation_line_items cleared; valid branch links preserved
    expect((await pg`SELECT account_id FROM opportunity_products WHERE id = ${badProdId}`)[0].account_id).toBeNull()
    expect((await pg`SELECT account_id FROM opportunity_products WHERE id = ${goodProdId}`)[0].account_id).toBe(zurichBranchId)
    expect((await pg`SELECT account_id FROM quotation_line_items WHERE id = ${badQuoteLineId}`)[0].account_id).toBeNull()
    expect((await pg`SELECT account_id FROM quotation_line_items WHERE id = ${goodQuoteLineId}`)[0].account_id).toBe(zurichBranchId)

    // 4. Owner, Admin, and Sales Admin all hold records.manage_all; Manager does not
    const rbacRows = await pg<{ name: string; has_manage_all: boolean }[]>`
      SELECT r.name,
             EXISTS(
               SELECT 1 FROM role_permissions rp
               JOIN permissions p ON p.id = rp.permission_id
               WHERE rp.role_id = r.id AND p.key = 'records.manage_all'
             ) AS has_manage_all
      FROM roles r
      WHERE r.tenant_id = ${tenant}
      ORDER BY r.name
    `
    expect(rbacRows).toEqual([
      { name: "Admin", has_manage_all: true },
      { name: "Manager", has_manage_all: false },
      { name: "Owner", has_manage_all: true },
      { name: "Sales Admin", has_manage_all: true },
    ])
  })

  it("keeps out-of-family Reseller billTo off Partial/Addendum milestones while preserving in-family Subaccount attribution", async () => {
    await runMigrationsRange(130, journal[journal.length - 1].idx)
    const today = toDateString()
    const funnelId = randomUUID()
    const qBaseId = randomUUID()
    const qPartialResellerId = randomUUID()
    const qAddendumResellerId = randomUUID()
    const qAddendumBranchId = randomUUID()

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, account_id, pipeline_id, current_stage_id, owner_member_id, name, status, amount, currency, product_type_code, project_natures, project_code)
      VALUES (${funnelId}, ${tenant}, ${oppId}, ${zurichId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Multi-Realised Reseller Test', 'open', 10000, 'MYR', 'L', '["L"]'::jsonb, 'ZUR-L-26-001')`

    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, version, status, currency, quote_date, subtotal, discount_total, tax_total, total, bill_to_account_id) VALUES
      (${qBaseId}, ${tenant}, ${funnelId}, 'Q10500-1', 1, 'approved', 'MYR', ${today}, 10000, 0, 0, 10000, ${zurichId}),
      (${qPartialResellerId}, ${tenant}, ${funnelId}, 'Q10501-1', 1, 'approved', 'MYR', ${today}, 4000, 0, 0, 4000, ${psmbId})`

    await pg`INSERT INTO opportunity_products(tenant_id, funnel_id, product_id, description, quantity, unit_price, total_price, sort_order)
      VALUES (${tenant}, ${funnelId}, ${prodId}, 'Baseline BOM', 10, 1000, 10000, 0)`

    // 1. Mark Reseller Partial quote Won on Funnel with 0 milestones yet -> seeds milestones with account_id = NULL (never PSMB)
    await runtime.run(tenant, async (tx: Tx) => {
      await markQuotationWon(tx, fullCtx, {
        quotationId: qPartialResellerId,
        acceptedOn: today,
        note: "Partial via reseller",
        proof,
        noProofReason: null,
        realisationKind: "partial",
        source: "manual",
      })
    })

    const partialMilestones = await pg<{ id: string; title: string; amount: string; account_id: string | null; quotation_id: string | null }[]>`
      SELECT id, title, amount::text, account_id, quotation_id
      FROM payment_milestones
      WHERE funnel_id = ${funnelId} AND deleted_at IS NULL
      ORDER BY sort_order
    `
    expect(partialMilestones.map((m) => ({ title: m.title, accountId: m.account_id }))).toEqual([
      { title: "Q10501-1 (Realised)", accountId: null },
      { title: "Remaining BOM (planned)", accountId: null },
    ])

    // Saving billing schedule with those rows succeeds
    await runtime.run(tenant, async (tx: Tx) => {
      await saveBillingSchedule(tx, {
        funnelId,
        rows: partialMilestones.map((m, idx) => ({
          id: m.id,
          quotationId: m.quotation_id,
          accountId: m.account_id,
          title: m.title,
          amount: m.amount,
          expectedInvoiceMonth: idx === 0 ? "May" : "June",
          expectedInvoiceYear: 2026,
        })),
      })
    })

    const appendBomLine = async (row: {
      accountId: string | null
      productId: string
      description: string
      quantity: string
      unitPrice: string
      discount: string
    }) => {
      const existingProds = await pg<{
        id: string
        account_id: string | null
        product_id: string | null
        project_nature_code: string | null
        description: string
        uom: string | null
        quantity: string
        unit_price: string
        discount: string
        total_price: string
      }[]>`
        SELECT id, account_id, product_id, project_nature_code, description, uom, quantity::text, unit_price::text, discount::text, total_price::text
        FROM opportunity_products WHERE funnel_id = ${funnelId} ORDER BY sort_order
      `
      await runtime.run(tenant, async (tx: Tx) => {
        await saveFunnelProducts(tx, fullCtx, funnelId, [
          ...existingProds.map((p) => ({
            id: p.id,
            accountId: p.account_id,
            productId: p.product_id,
            projectNatureCode: p.project_nature_code,
            description: p.description,
            uom: p.uom,
            quantity: p.quantity,
            unitPrice: p.unit_price,
            discount: p.discount,
            totalPrice: p.total_price,
          })),
          row,
        ])
      })
    }

    // 2. Add Reseller Addendum BOM scope (10,000 -> 12,500), insert quote after BOM update, then mark Won -> seeded milestone keeps account_id = NULL (never PSMB)
    await appendBomLine({ accountId: null, productId: prodId, description: "Reseller Addendum Scope", quantity: "1", unitPrice: "2500.00", discount: "0" })
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, version, status, currency, quote_date, subtotal, discount_total, tax_total, total, bill_to_account_id)
      VALUES (${qAddendumResellerId}, ${tenant}, ${funnelId}, 'Q10502-1', 1, 'approved', 'MYR', ${today}, 2500, 0, 0, 2500, ${psmbId})`
    await pg`INSERT INTO quotation_line_items(tenant_id, quotation_id, product_id, description, quantity, unit_price, line_subtotal, line_total, sort_order)
      VALUES (${tenant}, ${qAddendumResellerId}, ${prodId}, 'Reseller Addendum Scope', 1, 2500, 2500, 2500, 0)`
    await runtime.run(tenant, async (tx: Tx) => {
      await markQuotationWon(tx, fullCtx, {
        quotationId: qAddendumResellerId,
        acceptedOn: today,
        note: "Addendum via reseller",
        proof,
        noProofReason: null,
        realisationKind: "addendum",
        source: "manual",
      })
    })

    const [resellerMs] = await pg<{ account_id: string | null }[]>`
      SELECT account_id FROM payment_milestones WHERE funnel_id = ${funnelId} AND quotation_id = ${qAddendumResellerId} AND deleted_at IS NULL
    `
    expect(resellerMs.account_id).toBeNull()

    // 3. Add Subsidiary Addendum BOM scope (12,500 -> 15,500), insert quote after BOM update, then mark Won -> preserves in-family subaccount Zurich Branch
    await appendBomLine({ accountId: zurichBranchId, productId: prodId, description: "Branch Addendum Scope", quantity: "1", unitPrice: "3000.00", discount: "0" })
    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, version, status, currency, quote_date, subtotal, discount_total, tax_total, total, bill_to_account_id)
      VALUES (${qAddendumBranchId}, ${tenant}, ${funnelId}, 'Q10503-1', 1, 'approved', 'MYR', ${today}, 3000, 0, 0, 3000, ${zurichBranchId})`
    await pg`INSERT INTO quotation_line_items(tenant_id, quotation_id, product_id, description, quantity, unit_price, line_subtotal, line_total, sort_order)
      VALUES (${tenant}, ${qAddendumBranchId}, ${prodId}, 'Branch Addendum Scope', 1, 3000, 3000, 3000, 0)`
    await runtime.run(tenant, async (tx: Tx) => {
      await markQuotationWon(tx, fullCtx, {
        quotationId: qAddendumBranchId,
        acceptedOn: today,
        note: "Branch addendum",
        proof,
        noProofReason: null,
        realisationKind: "addendum",
        source: "manual",
      })
    })

    const [branchMs] = await pg<{ account_id: string | null }[]>`
      SELECT account_id FROM payment_milestones WHERE funnel_id = ${funnelId} AND quotation_id = ${qAddendumBranchId} AND deleted_at IS NULL
    `
    expect(branchMs.account_id).toBe(zurichBranchId)

    // 4. Subsequent Billing Schedule save matching BOM total (15,500) succeeds cleanly

    const allMilestones = await pg<{
      id: string
      quotation_id: string | null
      account_id: string | null
      title: string
      amount: string
      expected_invoice_month: string | null
      expected_invoice_year: number | null
    }[]>`
      SELECT id, quotation_id, account_id, title, amount::text, expected_invoice_month, expected_invoice_year
      FROM payment_milestones WHERE funnel_id = ${funnelId} AND deleted_at IS NULL ORDER BY sort_order
    `
    await runtime.run(tenant, async (tx: Tx) => {
      await saveBillingSchedule(tx, {
        funnelId,
        rows: allMilestones.map((m) => ({
          id: m.id,
          quotationId: m.quotation_id,
          accountId: m.account_id,
          title: m.title,
          amount: m.amount,
          expectedInvoiceMonth: m.expected_invoice_month || "July",
          expectedInvoiceYear: m.expected_invoice_year || 2026,
        })),
      })
    })
  })
})
