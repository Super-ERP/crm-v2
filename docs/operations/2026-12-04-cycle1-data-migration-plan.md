# Cycle 1 data migration plan: production v1.2.216 to Cycle 1 (`0117`–`0129`)

Updated: 15 Dec 2026. Schedule as re-planned on 10 Dec (`JIE-126`, `JIE-150`): Rehearsal #1 **Wed 16 – Thu 17 Dec**, user testing **Fri 18 – Wed 23 Dec**, fix buffer and Rehearsal #2 **Thu 24 – Tue 29 Dec** with Go/No-Go **Tue 29 Dec**, production cutover **Wed 30 Dec 2026 (evening)**, hypercare to **Fri 8 Jan 2027**. Fallback if No-Go: **Tue 5 Jan 2027**. Cycle 2 starts **Mon 11 Jan 2027**.
Production baseline audited read-only on 4 Dec 2026 and **re-audited against live `crm-v2-db-1` on 8 Dec 2026** — see the complete deadlock & `0117`–`0129` migration inventory in [2026-12-08-cycle1-production-audit-and-migrations.md](2026-12-08-cycle1-production-audit-and-migrations.md).

## Status on 15 Dec 2026

This section is the current state. The 4 and 8 Dec counts further down are kept as history.

| Item | State |
|---|---|
| Cycle 1 code | On `main` as v1.2.218 (`0117`–`0128`). Migration `0129` and its fixes are on local branch `fix/cycle1-migration-reseller-rbac`, **not pushed or merged** |
| Production | v1.2.216, migration `0116`. Cycle 1 is not live |
| Staging | v1.2.218, migration `0128`, production data from 9 Dec. One-time data steps **not run**. Nobody has signed in yet |
| Microsoft sign-in on staging | **Blocked**, waiting for Din (see [crm-environments.md](crm-environments.md)) |
| Data decisions | **Open** (list below) |
| Staging Rehearsal #1 and user testing | **Not started.** Rehearsal #1 is planned for 16–17 Dec and user testing for 18–23 Dec; user testing can't start until the two blockers above clear |
| Local rehearsal on today's production data | **Passed 15 Dec**, results in step 5b |

**Release date:** **Wed 30 Dec 2026, evening**, if Go/No-Go passes on Tue 29 Dec. Fallback **Tue 5 Jan 2027**.

**All open data decisions are collected for the meeting in `JIE-170`**, with newer counts than the table below. The RM 0.00 question is answered: keep them, they are FOC items (Ms Choo, 14 Dec). The payment plan still rejects a pending RM 0.00 row on save, so that needs a code change.

### Decisions still open (live counts, 15 Dec)

| # | Decision | Who | Cases |
|---|---|---|---|
| 1 | Link pending milestones to the quotation | Ms Choo | Kobelco (1), Sandisk (1), PDRM ASN (9, once its quotation is Won). Bursa DQ was moved to Q10286-4 on 15 Dec; SICPA is resolved |
| 2 | Keep or remove RM 0.00 pending milestones (`JIE-138`) | Ms Choo | 5 in QM: ABM PTVA EKYC ×2, MCMC IAAS & PAAS ×2, PDRM ASN ×1 |
| 3 | Reseller accounts with live opportunities: also a Client? | Zafirah / Ms Choo | 16 in QM: ABYRES, AMALAN FOKUS, CYBER VILLAGE, IGS PROTECH, KUMPULAN ABEX, PSMB, PSDC, POS DIGICERT, QUANDATICS ACADEMY, QUANDATICS OMNITECH, SARAWAK INFORMATION SYSTEMS, SOCOE, STATWORKS, SZAR, THETA, ZEN COMPUTER |
| 4 | Pending void requests | Zafirah / Ms Choo | 3: QAR funnel "double entry", CC opportunity, one Demo milestone (cancel) |
| 5 | Won deals whose quotation isn't accepted | Zafirah | 8 to settle: Q-0626, Q-0628, Q-0645, Q10615-1 (Approved), Q-0635 (Sent), Q10613-1 and TT Dotcom ×2 (Draft). Any left over can use **Won backfill** after release, except Drafts |

Owners fix after release (not blockers): plans that don't match the quotation, now 6 in QM: TM Renewal, UMB Coaching, Zurich Training, KPKT Tableau, Kobelco, Sandisk. No QM milestone is missing its invoice month any more. Two opportunities still differ from their funnel's account: `QMOPP-2027-0364` and `CCOPP-2026-0006`.

### Next steps, in order

1. Din fixes Microsoft sign-in; Ms Choo and Zafirah answer decisions 1–4.
2. Push and merge the `0129` branch (needs the user's go). This builds a new release and deploys it to staging.
3. Refresh staging, run step 2 and step 9a on it with `--apply`, and check the verification queries.
4. User testing, then Go/No-Go.

## The setup Cycle 1 enforces (`0117`–`0129`)

```
Deal Scope total  =  sum of payment milestones  =  Funnel Contract Amount (funnels.amount)
```

*(What was formerly called **"Funnel Product List"** is renamed **Deal Scope** in the UI; the underlying table remains `opportunity_products`.)*

- **Primary & Realised Quotations (`0128`):** Each Funnel has `0..1` **Primary Quotation** (`quotations_primary_uq`, Approved/Sent/Won) and `0..N` **Realised Quotations** (`status = 'won'`; `quotations_won_uq` dropped in `0128`), each tagged with `realisation_kind` (`full`, `partial`, or `addendum`).
- **`synced` vs `independent` Deal Scope (`funnels.deal_scope_mode`):**
  - Default **`synced`**: Deal Scope mirrors the Primary Quotation net (excl. tax).
  - **`independent`** (*Unlock Deal Scope* / `Addendum`): Deal Scope is edited directly or appended by addenda and drives `funnels.amount`, decoupled from individual Partial/Subsidiary quotations; **Re-sync from Primary** switches back to `synced`.
- **Payment Milestones & Option A+ rules:**
  - Linking a milestone to a product is optional (decided 4 Dec 2026), and in multi-Realised / `independent` mode milestones can link to a specific Quotation (`quotation_id`). Per-product balances stay advisory; only the Funnel-total invariant is enforced (`Deal Scope = Payment Milestones = funnels.amount`). Invoiced/finance-locked milestones keep amounts and titles locked (invoice month/year & product link remain editable).
  - **Option A+ quote sync & Return to Draft:** Quote price cuts only block below the sum of invoiced/finance-locked milestones; 1 unlocked milestone auto-syncs cleanly; 2+ milestones remain untouched with a mismatch warning banner. Approved Primaries with 0 invoiced milestones allow **Return to Draft**.
  - **Below-`4a` Won & RM 0.00 FOC:** Below-`4a` Won requests defer default 100% milestone seeding until Manager approval (0 orphan milestones if rejected/cancelled). **RM 0.00 / 100%-FOC** deals advance to `4a` and close Realised with 0 payment milestones.
- **RBAC, Shared Resellers, Reseller Guardrail & Container Rollups (`0128` + `JIE-151` + `JIE-130`):** `records.view_all` is strictly read-only across owners while `Sales Admin` receives `records.manage_all`; Shared Reseller lead conversions preserve master Reseller ownership while giving Subaccount/Contact/Opportunity/Funnel to the converting rep; creating new Opportunities/Funnels directly under pure `Reseller` accounts is blocked while Funnel `End customer` stays locked to parent Opportunity and Sales Admin / Admin get an atomic **Reassign End User Account** repair flow (`JIE-151`, keeping `Bill To = Reseller` and existing quote numbers/PDFs); all 7 live workspaces & quotation PDF headers use clean full legal names (`JIE-130`); Opportunity container totals use `COALESCE(amount, estimated_amount)` excluding `lost` Funnels.
- **Grandfathering:** Existing live rows that violate the total check are left untouched until edited; **Projects / Finance / Intercompany** remain locked OFF in production.

## What production looked like (4 Dec Baseline → 8 Dec Live Audit)

*(Latest live counts observed 8 Dec 2026 on `crm-v2-db-1` (`117` applied migrations `0000`–`0116`); full breakdown of all deadlocks, pre-release cleanup lists, and `0117`–`0129` migrations is in [2026-12-08-cycle1-production-audit-and-migrations.md](2026-12-08-cycle1-production-audit-and-migrations.md).)*

| Check | Funnels | Blocks after release? | Fixed by |
|---|---:|---|---|
| Deal Scope (formerly Product List) ≠ Primary net | **524** (8 Dec; 518 on 4 Dec) | **Yes**, on any payment plan or Deal Scope save (`synced` deals) | Step 2 (rebuild) |
| Milestones with no product | 789 total (721 unlinked line items on 8 Dec) | No (optional), but linking makes the per-product guide useful | Step 2 (link) |
| Expected invoice month stored as "Mar", "Aug"… | **640** live milestones (8 Dec) | Editor shows the month blank; save fails until re-picked | Step 1 (migration `0125`) |
| Expected invoice month & year blank | 6 pending milestones (`4` Demo + `2` QM) | Save fails until set | Step 4 (owner list) |
| Primary is Draft/Rejected on an open Funnel below 4a | **25** (8 Dec; 24 on 4 Dec) | No. Migration 0118 clears the Primary and the Funnel amount | Automatic (`0118`), tell sales |
| Primary is Draft/Rejected at 4a, Won or Lost | **35** (8 Dec) | No (grandfathered) | Already on the problem list |
| Won Funnel whose Primary isn't Won | **12** with Primary not accepted (`4` draft, `8` rejected) + no-Primary Won | No | Already on the problem list |
| Pending milestones not on the Primary | **5** Funnels | Yes, for those Funnels | Step 3 |
| Pending-milestone Funnels whose sum ≠ Primary net | **10** (3 Demo + 7 QM; Bursa DQ covered by Step 3) | Yes, for those Funnels | Step 4 (owner list) |
| Legacy `invoiced` `RM 0.00` milestones (`KWAP` & `JDN`) | **2** Funnels (3 invoiced rows) | **Solved (`lockedZeroIds`)** — no longer deadlocks edits on other milestones | Fixed in app (`8 Dec`) |
| Live Opportunity on soft-deleted Account (`CCOPP-2026-0006`) + 4 other drifted Opp/Funnel pairs | **5** Opp/Funnel pairs | Solved (`currentAccountInactive` guard) — Sales Admin can Reassign safely | Fixed in app (`8 Dec`) & `JIE-151` |
| `0120` void-safety & 2 legacy pending `payment_milestone` void requests | **2** pending milestone voids | Prevented approve deadlock in `record-void.ts`; `0120` hardened for voided accounts | Fixed (`8 Dec`) + cancel pending requests |

Why 518 Deal Scopes didn't match: production's quote sync copied each line's **total including tax** (`line_total`) into `opportunity_products`. Cycle 1 copies the **net excluding tax**, split across lines in proportion (`quotationItemAllocations`), and compares against net. All 605 were app-generated, so re-syncing `synced` deals is safe.

## Steps

### Before the release window (Rehearsed & Extended Schedule)

1. **Migrations `0125`, `0128` and `0129`:**
   - `db/migrations/0125_full_month_names.sql` normalises `"Mar"` → `"March"` and skips voided milestones (read-only).
   - `db/migrations/0128_realised_quotations_and_rbac.sql` drops `quotations_won_uq`, adds `funnels.deal_scope_mode` and `quotations.realisation_kind` (backfilling existing `won` quotes as `'full'`), grants `records.manage_all` to `Sales Admin`, refreshes Opportunity container rollups (`COALESCE(amount, estimated_amount)` excluding `'lost'`), and updates `v_billing_forecast` / `v_pipeline_summary`.
   - `db/migrations/0129_fix_reseller_attribution_rbac_and_funnel_months.sql` clears billing accounts outside the Funnel's account family from milestones, Deal Scope and quotation lines, grants `records.manage_all` to system Owner and Admin, and writes Funnel invoice months in full (`0125` only did milestones). On a copy of staging (15 Dec) it changed 1 milestone, 0 Deal Scope rows, 0 quotation lines and 230 Funnel months; Owner and Admin already had the permission.

2. **One-time script `db/rebuild-products-and-link-milestones.ts`.** Built & updated for `0128`. For every live Funnel (skipping `deal_scope_mode = 'independent'`):
   - **Source quotation:** the Won quotation on a Won Funnel; otherwise the Primary. A Draft or Rejected Primary is still used, flagged `ineligible-primary`.
   - **Deal Scope:** rebuilt from the source with `syncFunnelProductsFromQuote` (net of tax, rows kept in place where the product matches).
   - **Milestone links,** in order: `single` (one product), `line` (already tied to quotation line), or `salesforce` (Salesforce milestone → Payment Forecast → Opportunity Product → quotation line). Anything else goes to `review.csv`.
   - Writes `linked.csv`, `review.csv`, `product-mismatch.csv` and `funnel-notes.csv`, plus one `audit_log` row per Funnel (`product_list.rebuilt`). Dry run by default; `--apply` commits. Safe to run twice.
   - Command: `tsx --conditions=react-server db/rebuild-products-and-link-milestones.ts --sf-dir "<Salesforce Full Data>" --out <dir> [--apply]`

3. **Re-point pending milestones to the Primary** (needs Ms Choo approval per case before cutover). *Current list: decision 1 in the status section.*
   - ~~Bursa DQ~~ **done in production 15 Dec**: 8 pending milestones (RM 157,000) on Q10614-1 (Approved), Primary is Q10286-4 (Won) — owner picks the right quotation first.
   - Kobelco, Sandisk (SICPA resolved): 1 pending milestone each with no quotation — attach to Primary (amounts addressed in step 4).
   - PDRM ASN: 9 pending milestones (RM 250,000) with no quotation, at 4a with a Sent Primary — attach after the quotation is Won.

4. **Owner list: plans that won't add up to the Primary.** *SICPA, Serba Wangi and the QM blank months were resolved by 15 Dec.* Send to Ms Choo before release so owners fix these in the app after release:
   - TM Renewal (−RM 1.6M), UMB Coaching, Zurich Training, KPKT Tableau, Serba Wangi (Primary net RM 576,399 vs plan RM 448,399), Kobelco, Sandisk, SICPA
   - The 6 milestones with no month
   - Acme, Initech, Stark: Demo Entity deals kept for demos and training (`JIE-142`)

5. **Initial Rehearsal (4 Dec 2026 baseline):** Executed on a fresh copy of production (`crm_mig`, port 5492) across migrations `0117–0126` (< 20s; dry run and apply identical):

   | Result | Count |
   |---|---:|
   | Deal Scope ≠ Primary net (`synced`) | **0** (was 518) |
   | Abbreviated months left | **0** |
   | Quotations still "accepted" | **0** |
   | Milestones linked to a product | **711 of 788** (329 single, 31 line, 351 Salesforce) |
   | Review: invoiced, deal has no quotation or no lines | 61 (old Won deals; nothing to save) |
   | Review: needs a product picked by hand | 16 (13 pending: Bursa DQ ×8, BIR 26 PGM, 4 demo; 3 invoiced) |
   | Deals where a product's milestones ≠ its total | 35 (5 are sen-level rounding) |

5b. **Local rehearsal on today's data (15 Dec 2026):** fresh production dump taken 13:04 MYT, restored locally, all 13 migrations `0117`–`0129` applied. Both scripts ran as dry run, `--apply`, then `--apply` again. Dry run and apply matched, and the second apply linked nothing new and set no more close dates. This doesn't replace Rehearsal #1 on staging.

   | Result | Count |
   |---|---:|
   | Verification queries | all **0** |
   | Deal Scope ≠ Primary net | **0** (504 after the migrations, before step 2) |
   | Milestones linked to a product | **723 of 792** (333 single, 39 line, 351 Salesforce) |
   | Left for review | 69 (61 invoiced with no quotation or no lines, 1 invoiced QM row, 7 Demo rows) |
   | Deals where a product's milestones ≠ its total | 32, of which 4 are Demo |
   | Close dates set / left for owners | 311 / 15 |
   | Script time | about 7 s and 2 s |

5a. **One-time script `db/cycle1-release-data-steps.ts` (`JIE-141`, `JIE-142`):** Logic in `server/services/cycle1-release-data.ts`, tests in `tests/cycle1-release-data-db.test.ts`. Dry run by default; `--apply` commits cleanly twice.
   - **`JIE-141` close dates:** Won deals with no close date get `actual_close_date = award_date` (midnight MYT); deals lacking both remain untouched as `owner fills close date`.
   - **`JIE-142` test accounts (Demo Entity only):** Soft-deletes Cyberdyne Systems & Hooli Ventures plus their contacts (Miles Dyson, Gavin Belson) after detaching Acme Corporation as standalone; aborts safely if either has live commercial records.
   - **Rehearsed 5 Dec 2026** (< 2s): 311 close dates set, 15 Won deals left for owners, Acme standalone, 2 contacts + 2 accounts removed.
   - Command: `tsx --conditions=react-server db/cycle1-release-data-steps.ts --out <dir> [--apply]`

### Decided 5 Dec & 8 Dec 2026 (Production data items & Cycle 2 split)

| Problem | Decision | Ticket |
|---|---|---|
| 311 Won deals with award date, no close date | Close date = award date in release (step 9a) | `JIE-141` |
| 15 Won deals with neither | Owners fill close date after release | `JIE-141` |
| Cyberdyne Systems & Hooli Ventures test accounts | Deleted in release (step 9a); Demo Entity + Acme stay | `JIE-142` |
| 4 fully invoiced deals off by RM 0.01–1.00 | Left as is (known issue) | `JIE-140` |
| 51 project codes shared by several deals | Fine as they are | `JIE-139` |
| 572 invoiced milestones with no invoice doc | Ignored until Finance module is turned on | `JIE-131` |
| 154 overdue milestones, 131 stale deals, 100 lapsed quotes | Owners clean up; reminder emails skip pre-cutoff items (**Cycle 2: from 11 Jan 2027**) | `JIE-133` |
| 12 milestones of RM 0.00 | **Open decision:** Ms Choo sign-off by **Thu 10 Dec** | `JIE-138` |
| 10 wrong-total deals, 5 older-quote deals, 2 missing months, 4 missing project codes | Owners fix in app post-release | `JIE-135`–`137`, `139` |

### Staging Rehearsal & Extended UAT Schedule (`staging-app.quandatics.com`)

See [crm-environments.md](crm-environments.md) for staging/production host configuration and refresh procedures.

- **S1 — Code Freeze & Ops Unblock (Tue 8 – Thu 10 Dec, `C1.1`):** Merge PR to `main`, build signed client deploy bundle; Din finishes DNS/HTTPS route (`10.1.10.26:18093`), Microsoft Entra staging redirect URL, and staging licence; Ms Choo & Zafirah confirm `JIE-138` (6 pending QM RM 0.00 rows), Step 3 cases, the 22 `QM` Reseller (`is_customer = false`) accounts with live deals (`Reseller + Client` vs post-release `Reassign End User Account`), and cancelling the 2 legacy `payment_milestone` void requests. *(Public API key check already closed 8 Dec: only 1 unused key exists in `QM`; Oct-2026 `CC`/`QAR` keys are revoked & expired.)*
- **S2 — Staging Refresh & Rehearsal #1 (Wed 16 – Thu 17 Dec, `C1.2`, `JIE-132`):** Run `refresh-from-production.sh`, deploy signed Cycle 1 bundle (`0117`–`0129`, `EMAIL_ENABLED=false`), rehearse steps 6–10 & 9a against staging with timings, pass Dev smoke tests (`C1-01`–`C1-04`, `C1-68`), and populate UAT test logins.
- **S3 — Staging UAT (Fri 18 – Wed 23 Dec, `C1.3`):** Full 72-case UAT pass (`C1-01`–`C1-72`) in [2026-12-05-cycle1-uat-test-cases.xlsx](2026-12-05-cycle1-uat-test-cases.xlsx) across **Zafirah** (`47` primary + `8` paired cases, `JIE-147`) and **Ms Choo** (`19` cases = `13` primary + `6` paired for Manager / Multi-Realised / Deal Scope / Rollup / Reassign End User Account / `JIE-131` spot-check, `JIE-148`).
- **S4 — UAT Fix Buffer, Retest & Rehearsal #2 + Go/No-Go (Thu 24 – Tue 29 Dec, `C1.4`, `JIE-126`):** Fix High/Medium UAT findings, redeploy & retest on staging; before Go/No-Go, refresh staging from fresh prod copy and run **Rehearsal #2** to generate current release counts and `JIE-131` fix lists → **Go/No-Go Sign-Off** *(if No-Go, hold cutover until **Tue 5 Jan 2027**)*.

### In the release window (Wed 30 Dec Evening + Hypercare to Fri 8 Jan)

6. **Freeze:** Ms Choo notifies team of ~30-min CRM freeze outside working hours; back up production (`~/crm-backups/crm-before-cycle1-<ts>.dump`).
7. **Deploy Cycle 1 (`JIE-150`):** Migrations `0117–0129` run automatically (keep **Projects / Finance / Intercompany** locked OFF; `EMAIL_ENABLED=false` until SMTP/Resend ready):
   - `0117` fills milestone subaccounts; `0118` clears the 24 Draft Primaries below 4a; `0120` updates account flags.
   - `0122` renames `accepted` → `won`; `0125` normalises months; `0126` permits voided milestones to lose dropped product links.
   - `0127` sets local deployment settings; `0128` drops `quotations_won_uq`, adds `funnels.deal_scope_mode` + `quotations.realisation_kind` (existing `won` → `'full'`), grants `records.manage_all` to `Sales Admin`, and refreshes rollups + billing/pipeline views.
   - `0129` repairs billing accounts outside the Funnel's account family, Owner/Admin `records.manage_all`, and Funnel invoice months.
8. **Run step 2** via SSH tunnel (dry run → verify counts against Rehearsal #2 → `--apply`).
9. **Apply approved step 3 cases.**
9a. **Run `db/cycle1-release-data-steps.ts`** (dry run → verify counts → `--apply`) and save both CSVs alongside backups.
10. **Run verification SQL queries** (all `0` below) and take post-release backup (`crm-after-cycle1-<ts>.dump`).
11. **Notice, Email Smoke & Hypercare (Thu 31 Dec – Fri 8 Jan):** Ms Choo sends rollout notice and per-owner fix lists from live `--apply` CSVs (`review.csv`, `product-mismatch.csv`, `close-dates.csv`) covering **Deal Scope** (`synced` vs `independent`), multi-**Realised Quotations** (`Full` / `Partial` / `Addendum`), Return to Draft (0-invoiced guard), manual Set as Primary, 24 cleared Draft Primaries, Option A+ / RM 0.00 FOC, step 4 owners, and `owner fills close date`. Verify email delivery on 1 internal test deal once enabled; hold hotfix-only hypercare through Thu 31 Dec ahead of **Cycle 2 on Mon 4 Jan 2027**.

## Verification queries (all should return 0)

```sql
-- Synced Deal Scope ≠ Primary net
select count(*) from funnels f join quotations q on q.id = f.primary_quotation_id
where f.deleted_at is null
  and f.deal_scope_mode = 'synced'
  and (select coalesce(sum(total_price),0) from opportunity_products op where op.funnel_id = f.id)
      <> coalesce(q.subtotal,0) - coalesce(q.discount_total,0)
  and exists (select 1 from opportunity_products op where op.funnel_id = f.id);

-- Abbreviated months
select count(*) from payment_milestones where deleted_at is null
  and expected_invoice_month in ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Oct','Nov','Dec');

-- 0129: Abbreviated months on Funnels
select count(*) from funnels where deleted_at is null
  and expected_invoice_month in ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Sept','Oct','Nov','Dec');

-- Accepted left behind after rename (should error or return 0)
select count(*) from quotations where status::text = 'accepted';

-- 0128: Unique won constraint removed
select count(*) from pg_indexes where tablename = 'quotations' and indexname = 'quotations_won_uq';

-- 0128: Live won quotations missing realisation_kind
select count(*) from quotations where deleted_at is null and status = 'won' and realisation_kind is null;

-- 0128/0129: System Owner, Admin and Sales Admin roles missing records.manage_all
select count(*) from roles r
where r.name in ('Owner', 'Admin', 'Sales Admin') and r.is_system = true
  and not exists (
    select 1 from role_permissions rp join permissions p on p.id = rp.permission_id
    where rp.role_id = r.id and p.key = 'records.manage_all'
  );

-- Won deals with an award date but no close date (step 9a)
select count(*) from funnels where deleted_at is null and status = 'won'
  and actual_close_date is null and award_date is not null;

-- Test accounts still live (step 9a)
select count(*) from accounts where deleted_at is null and name in ('Cyberdyne Systems', 'Hooli Ventures');
```

Expected non-zero (known, owner-fixed): pending milestones not on the Primary (until step 3), plans not adding up to Deal Scope / Primary (step 4), and Won deals missing both award and close dates (`15` on 4 Dec).

## Rollback

Restore `crm-before-cycle1-<ts>.dump` and redeploy v1.2.216. Changes entered after the backup are lost (hence the Step 6 freeze). Because `0128` drops `quotations_won_uq` and rewrites columns/views forward, SQL dump restore is the clean rollback path.

## Confirmed

- NTT DATA is Reseller + Client (confirmed 4 Dec 2026).

## Other release checks

- **Public API (Closed 8 Dec — Zero Risk):** Audited `api_keys` in prod: only 1 active key (`QM` `Sample`, Lai Jien Weng, unused); the Oct-2026 `CC`/`QAR` keys are already revoked & expired. Nothing external filters on `accepted`.
- **Deploy bundle:** `deploy/client/compose.yaml` and `.env.example` include updated environment config, so a new signed client deploy bundle is required (`EMAIL_ENABLED=false` until SMTP/Resend is configured).
- **Payment plan rule:** per-quotation-line hard checks are replaced by the **Deal Scope = Payment Milestones = Funnel Contract Amount** invariant with optional product links, per-row Quotation selection in multi-Realised/`independent` mode, and non-blocking Per-Product Balance guidance.

## Not in this migration

- The Cycle 2 branch has its own `0125_email_rules.sql`. Renumber it to `0130` or later when it is rebased on Cycle 1.
- Fixing the 35 deals whose product milestones don't add up, or the 16 milestones needing a manual product link (owners may refine in-app after release for guidance).
- Cycle 2 automated reminder emails & `JIE-133` pre-email cleanup cutoff (**from Mon 11 Jan 2027**).
