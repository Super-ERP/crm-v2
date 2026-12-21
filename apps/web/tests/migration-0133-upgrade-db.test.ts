import { readFileSync } from "node:fs"
import { randomBytes, randomUUID } from "node:crypto"
import { resolve } from "node:path"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const url = process.env.TEST_DATABASE_ADMIN_URL

type JournalEntry = { idx: number; tag: string }

describe.skipIf(!url)("0132 -> 0133 BOM-driven quotations migration upgrade", () => {
  let admin: ReturnType<typeof postgres>
  let pg: ReturnType<typeof postgres>
  let dbName: string
  let journal: JournalEntry[]

  const tenant = randomUUID()
  const memberId = "m-0133"
  const userId = "u-0133"
  const accountId = randomUUID()
  const contactId = randomUUID()
  const oppId = randomUUID()
  const pipelineId = randomUUID()
  const pipeline2Id = randomUUID()
  const st4aId = randomUUID()
  const st4aAlreadyQuotedId = randomUUID()
  const stWonId = randomUUID()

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
    dbName = "crm_m0133_" + randomBytes(5).toString("hex")
    await admin.unsafe(`CREATE DATABASE "${dbName}"`)
    uri.pathname = "/" + dbName
    pg = postgres(uri.toString(), { max: 2, onnotice: () => {} })

    const parsed = JSON.parse(
      readFileSync(resolve(process.cwd(), "db/migrations/meta/_journal.json"), "utf8")
    ) as { entries: JournalEntry[] }
    journal = parsed.entries

    await runMigrationsRange(0, 132)
  }, 60000)

  afterAll(async () => {
    await pg?.end()
    if (dbName) await admin.unsafe(`DROP DATABASE "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  it("migrates sent -> approved, backfills BOM, stamps bom_version, requires quote at 4a, drops obsolete columns, and preserves persons.is_primary", async () => {
    await pg`INSERT INTO organization(id, name, slug) VALUES (${tenant}, 'Upgrade 0133 Org', ${tenant})`
    await pg`INSERT INTO "user"(id, name, email) VALUES (${userId}, 'Owner', 'owner@0133.invalid')`
    await pg`INSERT INTO member(id, organization_id, user_id) VALUES (${memberId}, ${tenant}, ${userId})`
    await pg`INSERT INTO accounts(id, tenant_id, name, code, owner_member_id, currency, is_customer)
      VALUES (${accountId}, ${tenant}, 'Acme Bhd', 'ACME', ${memberId}, 'MYR', true)`
    await pg`INSERT INTO persons(id, tenant_id, account_id, first_name, owner_member_id, is_primary)
      VALUES (${contactId}, ${tenant}, ${accountId}, 'Primary Contact', ${memberId}, true)`
    await pg`INSERT INTO pipelines(id, tenant_id, name, is_default) VALUES
      (${pipelineId}, ${tenant}, 'Sales', true),
      (${pipeline2Id}, ${tenant}, 'Sales 2', false)`
    await pg`INSERT INTO pipeline_stages(id, tenant_id, pipeline_id, name, code, kind, probability, sort_order, required_fields) VALUES
      (${st4aId}, ${tenant}, ${pipelineId}, '4A Commit', '4a', 'OPEN', 90, 4, '["estimate"]'::jsonb),
      (${st4aAlreadyQuotedId}, ${tenant}, ${pipeline2Id}, '4A Quoted', '4a', 'OPEN', 90, 5, '["estimate","quote"]'::jsonb),
      (${stWonId}, ${tenant}, ${pipelineId}, 'Won', 'won', 'WON', 100, 6, '[]'::jsonb)`
    await pg`INSERT INTO opportunities(id, tenant_id, account_id, owner_member_id, opportunity_year, opportunity_number, code, name, currency)
      VALUES (${oppId}, ${tenant}, ${accountId}, ${memberId}, 2026, 1, 'OPP-0133', 'Upgrade Deal', 'MYR')`

    const fPrimary = randomUUID()
    const qPrimarySent = randomUUID()
    const qNewerApproved = randomUUID()
    const qLinePrimary = randomUUID()
    const qLineNewer = randomUUID()

    const fVoided = randomUUID()
    const qVoidedSent = randomUUID()
    const qLineVoided = randomUUID()

    const fNoPrimary = randomUUID()
    const qLatestWon = randomUUID()
    const qLineWon = randomUUID()

    await pg`INSERT INTO funnels(id, tenant_id, opportunity_id, account_id, pipeline_id, current_stage_id, owner_member_id, name, status, currency, amount, deal_scope_mode) VALUES
      (${fPrimary}, ${tenant}, ${oppId}, ${accountId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Primary Deal', 'open', 'MYR', 999, 'synced'),
      (${fVoided}, ${tenant}, ${oppId}, ${accountId}, ${pipelineId}, ${st4aId}, ${memberId}, 'Voided Deal', 'open', 'MYR', 500, 'independent'),
      (${fNoPrimary}, ${tenant}, ${oppId}, ${accountId}, ${pipelineId}, ${stWonId}, ${memberId}, 'Won Deal No Primary', 'won', 'MYR', 100, 'synced')`

    await pg`INSERT INTO quotations(id, tenant_id, funnel_id, quote_number, series_key, version, is_primary, status, currency, subtotal, discount_total, tax_total, total, created_at) VALUES
      (${qPrimarySent}, ${tenant}, ${fPrimary}, 'Q-P-1', 'Q-P-1', 1, true, 'sent', 'MYR', 1200, 0, 0, 1200, now() - interval '2 days'),
      (${qNewerApproved}, ${tenant}, ${fPrimary}, 'Q-P-2', 'Q-P-2', 1, false, 'approved', 'MYR', 9999, 0, 0, 9999, now() - interval '1 day'),
      (${qVoidedSent}, ${tenant}, ${fVoided}, 'Q-V-1', 'Q-V-1', 1, true, 'sent', 'MYR', 500, 0, 0, 500, now() - interval '2 days'),
      (${qLatestWon}, ${tenant}, ${fNoPrimary}, 'Q-W-1', 'Q-W-1', 1, false, 'won', 'MYR', 2500, 0, 0, 2500, now() - interval '1 day')`

    await pg`UPDATE funnels SET primary_quotation_id = ${qPrimarySent} WHERE id = ${fPrimary}`
    await pg`UPDATE funnels SET primary_quotation_id = ${qVoidedSent} WHERE id = ${fVoided}`

    await pg`INSERT INTO quotation_line_items(id, tenant_id, quotation_id, description, quantity, unit_price, discount_percent, line_subtotal, line_total, sort_order) VALUES
      (${qLinePrimary}, ${tenant}, ${qPrimarySent}, 'Legacy Primary Line', 2, 600, 0, 1200, 1200, 0),
      (${qLineNewer}, ${tenant}, ${qNewerApproved}, 'Ignored Newer Line', 1, 9999, 0, 9999, 9999, 0),
      (${qLineVoided}, ${tenant}, ${qVoidedSent}, 'Voided Line', 1, 500, 0, 500, 500, 0),
      (${qLineWon}, ${tenant}, ${qLatestWon}, 'Won Line', 1, 2500, 0, 2500, 2500, 0)`

    // Mark fVoided & qVoidedSent as approved-voided (read-only trigger active).
    await pg`INSERT INTO record_void_requests(tenant_id, entity_type, entity_id, status, reason, impact, requester_member_id) VALUES
      (${tenant}, 'funnel', ${fVoided}, 'approved', 'void funnel', '{}'::jsonb, ${memberId}),
      (${tenant}, 'quotation', ${qVoidedSent}, 'approved', 'void quote', '{}'::jsonb, ${memberId})`

    await runMigrationsRange(133, 133)

    // 1. Live 'sent' migrated to 'approved'; voided 'sent' left untouched.
    const [qP] = await pg`SELECT status::text, bom_version FROM quotations WHERE id = ${qPrimarySent}`
    expect(qP).toEqual({ status: "approved", bom_version: 1 })
    const [qV] = await pg`SELECT status::text, bom_version FROM quotations WHERE id = ${qVoidedSent}`
    expect(qV).toEqual({ status: "sent", bom_version: null })
    const [qW] = await pg`SELECT status::text, bom_version FROM quotations WHERE id = ${qLatestWon}`
    expect(qW).toEqual({ status: "won", bom_version: 1 })

    // 2. Empty BOM backfilled from legacy primary (preferred over newer approved) and latest won; voided skipped.
    const primaryBom = await pg`SELECT id, description, total_price::text, quotation_line_item_id FROM opportunity_products WHERE funnel_id = ${fPrimary}`
    expect(primaryBom).toHaveLength(1)
    expect(primaryBom[0]).toMatchObject({
      description: "Legacy Primary Line",
      total_price: "1200.00",
      quotation_line_item_id: qLinePrimary,
    })
    const [primaryLine] = await pg`SELECT opportunity_product_id FROM quotation_line_items WHERE id = ${qLinePrimary}`
    expect(primaryLine.opportunity_product_id).toBe(primaryBom[0].id)

    const wonBom = await pg`SELECT description, total_price::text FROM opportunity_products WHERE funnel_id = ${fNoPrimary}`
    expect(wonBom).toEqual([{ description: "Won Line", total_price: "2500.00" }])

    const voidedBom = await pg`SELECT id FROM opportunity_products WHERE funnel_id = ${fVoided}`
    expect(voidedBom).toHaveLength(0)

    // 3. funnels.amount recomputed from BOM on live funnels; voided funnel untouched.
    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${fPrimary}`)[0].amount).toBe("1200.00")
    expect((await pg`SELECT amount::text, estimated_amount::text FROM funnels WHERE id = ${fNoPrimary}`)[0]).toEqual({
      amount: "2500.00",
      estimated_amount: "2500.00",
    })
    expect((await pg`SELECT amount::text FROM funnels WHERE id = ${fVoided}`)[0].amount).toBe("500.00")

    // 4. Stage 4a requires 'quote' without duplicating an existing 'quote'.
    const [s4a] = await pg`SELECT required_fields FROM pipeline_stages WHERE id = ${st4aId}`
    expect(s4a.required_fields).toEqual(["estimate", "quote"])
    const [s4aDup] = await pg`SELECT required_fields FROM pipeline_stages WHERE id = ${st4aAlreadyQuotedId}`
    expect(s4aDup.required_fields).toEqual(["estimate", "quote"])

    // 5. Obsolete columns/index/constraint dropped; persons.is_primary preserved.
    const droppedCols = await pg<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'funnels' AND column_name IN ('primary_quotation_id', 'deal_scope_mode'))
          OR (table_name = 'quotations' AND column_name = 'is_primary')
        )
    `
    expect(droppedCols).toEqual([])
    const [personCol] = await pg<{ is_primary: boolean }[]>`SELECT is_primary FROM persons WHERE id = ${contactId}`
    expect(personCol.is_primary).toBe(true)
    const droppedIdx = await pg`SELECT indexname FROM pg_indexes WHERE indexname = 'quotations_primary_uq'`
    expect(droppedIdx).toEqual([])
  })
})
