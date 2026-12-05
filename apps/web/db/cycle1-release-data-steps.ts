/**
 * One-time Cycle 1 release data steps (decided 5 Dec 2026):
 *   JIE-141  Won deals with no close date: close date = award date (all entities).
 *   JIE-142  Demo Entity: remove test accounts Cyberdyne Systems and Hooli Ventures,
 *            after making their child accounts (Acme Corporation) standalone.
 *
 *   tsx --conditions=react-server db/cycle1-release-data-steps.ts --out <dir> [--apply]
 *
 * Dry run by default: everything runs and the reports are written, then each
 * entity's transaction is rolled back. --apply commits. Safe to run again:
 * a second run finds nothing to change.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { db, runInTenant } from "@/db"
import { organization } from "@/db/schema"
import { withBusinessMutation } from "@/lib/mutation-context"
import {
  backfillWonCloseDates,
  removeTestAccounts,
  type CloseDateRow,
  type TestAccountRow,
} from "@/server/services/cycle1-release-data"

const TEST_DATA_ENTITY = "Demo Entity"
const TEST_ACCOUNTS = ["Cyberdyne Systems", "Hooli Ventures"]

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const apply = args.includes("--apply")
const outDir = flag("--out")
if (!outDir) throw new Error("--out <dir> is required (keep the reports with the release backups)")

class DryRun extends Error {}

function writeCsv(name: string, rows: Record<string, string>[]) {
  const header = rows[0] ? Object.keys(rows[0]) : []
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  writeFileSync(join(outDir!, name), [header.join(","), ...rows.map(r => header.map(h => esc(String(r[h] ?? ""))).join(","))].join("\n") + "\n")
}

async function main() {
  mkdirSync(outDir!, { recursive: true })
  const closeDates: (CloseDateRow & { entity: string })[] = []
  const testAccounts: (TestAccountRow & { entity: string })[] = []
  const tenants = await db.select({ id: organization.id, name: organization.name }).from(organization)
  if (!tenants.some(t => t.name === TEST_DATA_ENTITY)) console.warn(`warning: no entity named ${TEST_DATA_ENTITY}; test accounts skipped`)

  for (const tenant of tenants) {
    try {
      await withBusinessMutation(() =>
        runInTenant(tenant.id, async tx => {
          for (const row of await backfillWonCloseDates(tx, tenant.id)) closeDates.push({ entity: tenant.name, ...row })
          if (tenant.name === TEST_DATA_ENTITY) {
            for (const row of await removeTestAccounts(tx, tenant.id, TEST_ACCOUNTS)) testAccounts.push({ entity: tenant.name, ...row })
          }
          if (!apply) throw new DryRun()
        })
      )
    } catch (error) {
      if (!(error instanceof DryRun)) throw error
    }
    console.log(`${apply ? "applied" : "dry run"}: ${tenant.name}`)
  }

  writeCsv("close-dates.csv", closeDates)
  writeCsv("test-accounts.csv", testAccounts)
  const set = closeDates.filter(r => r.action === "close date set").length
  console.log(`close dates set: ${set}; owners fill: ${closeDates.length - set}`)
  for (const r of testAccounts) console.log(`test accounts: ${r.account}: ${r.action}${r.detail ? ` (${r.detail})` : ""}`)
  console.log(`${apply ? "APPLIED" : "DRY RUN, nothing saved"}. Reports in ${outDir}`)
}

main()
  .then(() => process.exit(0))
  .catch(error => {
    console.error(error)
    process.exit(1)
  })
