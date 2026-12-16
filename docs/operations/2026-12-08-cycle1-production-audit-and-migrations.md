# Cycle 1 Production Data Audit, Deadlocks & Complete Migration Inventory

**Audited Read-Only:** 8 Dec 2026 against live production PostgreSQL (`crm-v2-db-1`, PostgreSQL `17.10`, database `crm`, `117` applied migrations `0000`–`0116`, last timestamp `1795046403000`).
**Target Branch:** `feat/cycle1-platform-admin` (schema migrations `0117`–`0128`, total `129` migration journal entries `0000`–`0128`).
**Zero production writes were executed during this audit.**

> **Updated 15 Dec 2026:** migration `0129` was added (below), so the release is `0117`–`0129` (130 journal entries). The counts here are from 8 Dec. For what is still open now, see the status section of the [migration plan](2026-12-04-cycle1-data-migration-plan.md).

See also: [2026-12-04-cycle1-data-migration-plan.md](2026-12-04-cycle1-data-migration-plan.md) and [crm-environments.md](crm-environments.md).

---

## 1. Live Production Baseline Snapshot (8 Dec 2026)

| Metric | Live Prod Count | Notes |
|---|---:|---|
| Organizations (Entities) | **8** | 7 live entities (`QM`, `QA`, `QAW`, `DT`, `QAR`, `CC`, `QOT` — clean legal names live via `JIE-130`) + `Demo Entity` (`DEMO`) |
| Live Accounts | **390** | `387` active end-user / reseller (`1` missing owner: `QM` `TEST`, 0 deals; `2` legacy `account_type = 'prospect'`; `46` with `account_type = 'reseller'` & `is_customer = false`) |
| Live Opportunities | **717** | Includes **1** live Opportunity whose Account is soft-deleted (`CCOPP-2026-0006` in `CC`) |
| Live Won / Open Funnels | **366** Won / **184** Open | Remaining live funnels are `lost` / `on_hold` |
| Live Non-Void Quotations | **1,060** | **972** have `bill_to_account_id IS NULL` (inherit Funnel `account_id`); `0` invalid `bill_to_account_id` FKs |
| Live Payment Milestones | **789** | **572** `invoiced`; **721** missing `quotation_line_item_id`; **640** use abbreviated month names (`Jan`–`Dec`) |
| Deal Scope ≠ Primary Net | **524** | Legacy quote sync stored tax-inclusive `line_total` instead of net excl. tax |
| Deployment Control State | `rev 167` | `seat_limit = 16`, `module_ids = {advancedRoles, documentation}`, `schemaVersion = 3`, `serviceEnabled = true` (`Projects`, `SalesOrders`, `Finance` OFF) |
| Active API Keys | **3** non-revoked | Only **1** non-expired key (`QM` `Sample` `qdk_jBsP0DNp`, Lai Jien Weng, **never used**); 2 `CC`/`QAR` Oct-2026 keys already revoked & expired; 2 `DEMO` keys expired Oct 2026 |
| Pending `record_void_requests` | **4** | `QAR` funnel double entry (`1`), `CC` opp (`1`), `QM` & `DEMO` `payment_milestone` void requests (`2` legacy) |

---

## 2. Complete Cycle 1 Migration Inventory (`0117`–`0129` & Scripts)

Production is currently at `0116_sales_admin_view_milestones_products`. Deploying Cycle 1 runs **13 automatic SQL migrations (`0117`–`0129`)** via the migrator, followed by **2 idempotent one-time CLI scripts** and post-release verification queries.

### Part A — Automatic Drizzle PostgreSQL Migrations (`0117`–`0129`)

| # | Migration File | Ticket / Scope | Schema, Data & Permission Changes | 8 Dec Live Prod Impact & Safety Notes |
|---|---|---|---|---|
| **0117** | `0117_subaccounts_and_attribution.sql` | `JIE-23` / `JIE-27` | Adds `accounts_tenant_parent_idx`; tightens `quotations_tenant_bill_to_account_fk`; adds `account_id` + FKs + `guard_inactive_record_parent` triggers on `quotation_line_items`, `opportunity_products`, `payment_milestones` (+ `opportunity_product_id`); backfills `payment_milestones.account_id` from `COALESCE(q.bill_to_account_id, f.account_id)` / `projects.account_id` skipping approved voided milestones. | Verified safe: `0` bad `bill_to_account_id` FKs; `0` milestones targeting soft-deleted/voided accounts. |
| **0118** | `0118_funnel_products_and_primary_rules.sql` | `JIE-24` / `JIE-25` | Adds `quotation_id`, `quotation_line_item_id`, `project_nature_code` + indexes + `guard_inactive_record_parent('quotations','quotation_id')` on `opportunity_products`; clears `<4a` open Funnels whose `primary_quotation_id` is Draft/Rejected **and** has `0` active milestones (void-safe). | **25 Funnels** cleared automatically (`DEMO`: 1, `QA`: 9, `QAR`: 1, `QM`: 14). `4a`/Won/Lost & deals with milestones grandfathered. |
| **0119** | `0119_notifications_and_email_outbox.sql` | `JIE-20` / `JIE-33` | Creates RLS-enforced `notifications` and `email_outbox` tables, adds `approver_member_id` to `funnel_creation_requests`, and indexes `funnel_stage_history.notified_manager_id`. | Additive only; clean on prod (`EMAIL_ENABLED=false` until SMTP/Resend configured). |
| **0120** | `0120_account_reseller_customer_status.sql` | `JIE-116` | Drops `NOT NULL` on `accounts.is_customer`; converts legacy `account_type = 'prospect'` → `('client', false)`; sets `is_customer = NULL` on `account_type = 'reseller' AND is_customer = false`; adds validated check `account_type = 'reseller' OR is_customer IS NOT NULL`. **Hardened 8 Dec** with `NOT EXISTS (...approved account void)` on both `UPDATE`s to prevent `guard_voided_record_write('account')` crashes. | Updates **2** legacy `prospect` accounts & **46** pure `reseller` accounts (`is_customer` -> `NULL`); **0** non-reseller NULLs; **0** void crashes. |
| **0121** | `0121_quotation_manage_any.sql` | `JIE-114` | Upserts permission `quotation.manage_any`; grants to system `Owner`, `Admin`, and grants `quotation.manage_any/create/update/send/accept` to system `Sales Admin`. | Grants Zafirah / Choo Ley Ya (`Sales Admin`) free quotation edit & bypass approval per JIE-114. |
| **0122** | `0122_quotation_won.sql` | `JIE-113` | Renames enum `quotation_status` `'accepted'` → `'won'`, index `quotations_accepted_uq` → `quotations_won_uq`, enum `stage_change_source` `'quote_accept'` → `'quote_won'`; rewrites non-intercompany `saved_views` JSON; retires `quotation.record_acceptance`. | **0** saved views currently match `'accepted'`. Irreversible without restore (use SQL dump rollback if reverting). |
| **0123** | `0123_stage_request_won.sql` | `JIE-113` | Adds `won_quotation_id` + `won_payload` JSONB + partial index to `stage_approval_requests` for below-`4a` Won approval workflows (deferred milestone seeding on approval). | Additive only. |
| **0124** | `0124_sales_admin_won_undo.sql` | `JIE-113` | Ensures `quotation.accept` and `quotation.acceptance_undo` exist and grants `quotation.acceptance_undo` to system `Sales Admin`. | Enables Sales Admin Undo Won (`R16`). |
| **0125** | `0125_full_month_names.sql` | `JIE-22` / Data | Normalises abbreviated `expected_invoice_month` (`Jan`..`Dec` → `January`..`December`) on `payment_milestones` skipping approved voided milestones (`guard_voided_record_write` safe). | Normalises **640** live rows (`0` unrecognised month strings left). |
| **0126** | `0126_voided_product_link_release.sql` | Data Safety | Updates `guard_voided_record_write()` trigger function so cascading `ON DELETE SET NULL` on `payment_milestones.opportunity_product_id` succeeds on voided milestones while all other writes stay blocked. | Prevents Step 2 (`rebuild-products-and-link-milestones.ts`) from crashing on any voided milestone whose Deal Scope row is rebuilt. |
| **0127** | `0127_local_deployment_settings.sql` | Platform Admin | Creates local RLS-enforced `deployment_settings`, migrates `deployment_control_state` (`service_mode`, `seat_limit`, filtered `module_ids`), installs `SECURITY DEFINER` seat/settings functions, and drops legacy control-plane tables/triggers/functions. | Migrates prod `rev 167` (`seat_limit = 16`, `{advancedRoles, documentation}`, `'active'`), keeping Projects/SalesOrders/Finance OFF. |
| **0128** | `0128_realised_quotations_and_rbac.sql` | `JIE-146` / `0128` | Drops `quotations_won_uq`; adds `funnels.deal_scope_mode` (`synced`\|`independent`); adds `quotations.realisation_kind` (`full`\|`partial`\|`addendum`) & backfills `won` → `'full'` (void-safe); grants `records.manage_all` to system `Sales Admin`; recomputes `opportunities` container rollups (`COALESCE(amount, estimated_amount)` excluding `'lost'`); updates `v_billing_forecast` & `v_pipeline_summary`. | Unblocks Multi-Realised quotes + `independent` Deal Scope + Sales Admin cross-owner management (`records.view_all` stays read-only). |
| **0129** | `0129_fix_reseller_attribution_rbac_and_funnel_months.sql` | Data repair | Resets `account_id` on milestones, Deal Scope rows and quotation lines when it points outside the Funnel's account family; grants `records.manage_all` to system `Owner` / `Admin`; writes `funnels.expected_invoice_month` in full. Skips voided records. | On a copy of staging, 15 Dec: 1 milestone, 0 Deal Scope rows, 0 quotation lines, 230 Funnel months. |

### Part B — One-Time Release Data Scripts & Manual Cutover Sequence

Run in this exact order during **Rehearsal #1 (`C1.2`)**, **Rehearsal #2 (`C1.4`)**, and **Prod Go-Live (`C1.5`)**:

1. **Automatic upgrade (`0117`–`0129`)** via Cycle 1 deployment (`deploy.sh` / migrator, `EMAIL_ENABLED=false`, Projects/Finance/Intercompany OFF).
2. **`db/rebuild-products-and-link-milestones.ts`** *(dry run → verify → `--apply`)*:
   - Rebuilds `synced` Funnel **Deal Scope** (`opportunity_products`) from source quotation net excl. tax (resolving **524** mismatches) and links existing milestones via `single` → `line` → `salesforce` tiers (`review.csv`, `linked.csv`, `product-mismatch.csv`, `funnel-notes.csv`, audit `product_list.rebuilt`).
3. **Step 3 Pending-Milestone Re-pointing** *(Ms Choo sign-off required by Thu 10 Dec)*:
   - Attach **5** Funnels' pending milestones to their Primary Quotation (`2026 BURSA DQ`, `2026 PDRM ASN`, `2026 KOBELCO`, `2026 SANDISK`, `26 SICPA`).
4. **`db/cycle1-release-data-steps.ts`** (`JIE-141`, `JIE-142`; *dry run → verify → `--apply`*):
   - **`JIE-141`:** Sets `actual_close_date = award_date` and `closed_at` (midnight `Asia/Kuala_Lumpur`) on **311** Won Funnels lacking close date; reports **15** lacking both award & close date (`owner fills close date`).
   - **`JIE-142`:** Detaches `Acme Corporation` (`dc89eecf-c5ac-537a-af48-4ebdf84a7874`, 3 Funnels) from `Cyberdyne Systems` (`Demo Entity` only) and soft-deletes `Cyberdyne Systems` + `Hooli Ventures` + their 2 contacts after verifying `0` live deals/docs/leads depend on them.
5. **Verification SQL Queries** (`2026-12-04-cycle1-data-migration-plan.md`) — all must return `0`.
6. **Manual Ops / Pre-Release Cleanup Items** listed in Section 3B below.

---

## 3. Production Edge Cases & Deadlocks Audit (Categorised)

### A. Critical Code & Migration Deadlocks — Fixed Before Release (`8 Dec 2026`)

| # | Deadlock / Crash Found in Prod | Exact Live Records Affected | Why It Would Fail Without Fix | Resolution Implemented |
|---|---|---|---|---|
| **D1** | **Invoiced `RM 0.00` milestones deadlock payment plan saves** | `QM` **`2025 & 2026 KWAP - TALEND RENEWAL`** (`Q10184-1`: 2 × RM `0.00` rows, 1 `invoiced` on `QMI-25285` + 1 `pending_invoicing`) & **`2024 JDN RENEWAL - DRSA TU AND TRAINING`** (`Q24-0115-1`: 2 × `invoiced` RM `0.00` rows on `QMI-24232`) | Cycle 1 forbids `amount <= 0` in `validateBillingSchedule` AND forbids deleting/editing `invoiced` rows. Any attempt to edit or fix pending milestones on KWAP was rejected with *"Every billing row needs a positive amount"*, while deleting the `invoiced` RM `0.00` row threw *"Locked milestones with finance history cannot be deleted"*! | `validateBillingSchedule` (`lib/billing-schedule.ts`), `saveFunnelBillingSchedule` (`server/services/billing-schedule.ts`), `QuotationBillingSchedule`, & `MilestoneRowEditor` now allow `amount === 0` **only** for DB-verified `lockedZeroIds`, keeping all new/unlocked rows strictly `> 0`. Covered by unit + KWAP DB regression test. |
| **D2** | **Live Opportunity on soft-deleted Account breaks Reassign** | `CC` **`CCOPP-2026-0006`** (Opp -> deleted `NTT DATA MALAYSIA SDN BHD`, `deleted_at = 2026-09-29`; Funnel -> active `TT DOTCOM SDN BHD`; draft `Q10002-1` with `bill_to_account_id = NULL`) | `lifecycle_parent_bill_to_account_id` trigger rejects setting `quotations.bill_to_account_id` to a soft-deleted account, and Opportunity/Funnel owners couldn't move `CCOPP-2026-0006` onto `TT DOTCOM` if `preserveBillTo` defaulted on or attempted backfill. | `getOpportunityReassignImpact` / `reassignOpportunityAccount` & `ReassignOpportunityAccountDialog` now detect `currentAccountInactive`, reject backfilling `bill_to_account_id` to an archived/deleted account, and allow clean reassignment onto `TT DOTCOM`. Covered by `CCOPP` DB regression test. |
| **D3** | **Legacy pending `payment_milestone` void requests** | **2 pending requests** in `record_void_requests`: `QM` `ad394c62` (`2026 HRDC DW - TALEND RENEWAL` `QMI-25305` RM `392,000.21` invoiced) & `DEMO` `061fa9ad` (`Acme Data Platform` RM `0.00` pending) | Cycle 1 (`JIE-115`) outlawed standalone milestone voiding. Leaving these pending risks an Admin hitting an unclear internal error if trying to approve them instead of rejecting/cancelling. | `decideRecordVoid` (`server/services/record-void.ts`) now explicitly rejects approving `payment_milestone` void requests (`"Payment milestones can no longer be voided on their own. Reject or cancel this legacy request instead."`) while allowing Reject/Cancel. Ops should cancel these 2 before UAT/release. |
| **D4** | **`0120` account update missing void-safety guard** | Future hazard if any Reseller (`is_customer=false`) or Prospect account is voided before cutover (`0` currently) | `accounts` carries `BEFORE UPDATE` trigger `guard_voided_record_write('account')`. An unguarded `UPDATE accounts` in `0120` would throw `'Voided records are read-only'` and abort migration mid-run if any account was voided beforehand. | Hardened both `UPDATE accounts` statements in `db/migrations/0120_account_reseller_customer_status.sql` with `NOT EXISTS (...approved record_void_requests)`. |

### B. Pre-Release Business & Ops Decisions (Action Needed Before / At Cutover)

1. **Pure Reseller Accounts (`is_customer = false`) Holding Live Opportunities (`QM`: 22 Accounts / 54 Opps + `DEMO`: 1 Account / 1 Opp)**
   - Once `0120` + `JIE-151` ship, these 22 `QM` accounts become **pure Resellers** (`is_customer = NULL`): new standalone Funnels directly under them are blocked, while existing Opportunities stay readable/editable unless reassigned (`JIE-151`). Many look like direct End Users or Training/Sister buyers (e.g., `PSMB`, `PSDC`, `QUANDATICS ACADEMY`, `QUANDATICS OMNITECH`) vs partner Resellers (`STATWORKS`, `POS DIGICERT`, `IGS PROTECH`, `CYBER VILLAGE`, `SARAWAK INFORMATION SYSTEMS`, `E- CONTENT`, `EDARAN IT`, `MULTIMAX`, `SZAR`, `ABYRES`, `AMALAN FOKUS`, `10 CREATIVE`, `ASWANT`, `CROSSROAD`).
   - **Action (Zafirah / Ms Choo by Thu 10 Dec):**
     - Tick **Client** (`Reseller + Client`) on any of the 22 that actually buy in their own right (note: `QM` **`NTT DATA MALAYSIA SDN BHD`** already has `is_customer = true`).
     - Use **`Reassign End User Account`** (`JIE-151`) post-release for deals meant to sit under an End User. *(Note: `QM` deals that already have a `project_code` assigned require an Admin with `project_code.rename` permission to acknowledge during reassignment; `linked_contracts` also block reassignment until resolved — 7 Won Reseller opps in `QM` have a linked contract row.)*
2. **5 Drifted Opportunity ↔ Funnel Pairs (`opportunities.account_id <> funnels.account_id`, all `project_code = NULL`)**
   - `QMOPP-2027-0378` (`CROSSROAD SOLUTIONS SDN BHD` → Funnel on `SURUHANJAYA PERKHIDMATAN AWAM`, open, 1 quote)
   - `QMOPP-2027-0377` (`ASWANT SOLUTION SDN BHD` → Funnel on `SURUHANJAYA PERKHIDMATAN AWAM`, open, 1 quote)
   - `QMOPP-2027-0374` (`10 CREATIVE SOLUTIONS SDN BHD` → Funnel on `SURUHANJAYA PERKHIDMATAN AWAM`, open, 1 quote)
   - `QMOPP-2027-0364` (`MESINIAGA BERHAD` → Funnel on `PEMBANGUNAN SUMBER MANUSIA BERHAD`, open, 1 quote)
   - `CCOPP-2026-0006` (deleted `NTT DATA MALAYSIA SDN BHD` → Funnel on `TT DOTCOM SDN BHD`, won, draft `Q10002-1`)
   - **Action:** Reassign all 5 using **Reassign End User Account** (`JIE-151`) after release (none have a Project Code or Contract blocking them), syncing `opportunities.account_id` cleanly with the Funnel!
3. **4 Pending `record_void_requests` in Prod (`C4`)**
   - Cancel the 2 obsolete `payment_milestone` void requests (`QM` `ad394c62` HRDC DW `QMI-25305` — also in `JIE-140` off by RM 0.21; `DEMO` `061fa9ad` Acme).
   - Resolve the 2 normal pending void requests (`QAR` funnel `891f02cf` `"double entry"`, `CC` opp `104ac997`) or clear post-cutover.
4. **Step 3 — 5 Funnels Whose Pending Milestones Aren't Linked to the Primary Quote (`C6`)**
   - `2026 BURSA DQ CONSULTATION - PS` (`Q10614-1` approved vs Primary `Q10286-4` won, `8` ms / RM `157,000`), `2026 PDRM ASN` (`4a`, Primary `Q10272-1` sent, `9` ms / RM `250,000`), `2026 KOBELCO TRAINING` (`1` ms / RM `16,000`), `2026 SANDISK DI RENEWAL - TALEND` (`1` ms / RM `139,647.10`), `26 SICPA BIR - Tableau` (`1` ms / RM `11,113.20`).
   - **Action:** Ms Choo approves re-pointing per case before cutover.
5. **`JIE-138` — 12 RM `0.00` Milestones Across 8 Funnels (`C2`)**
   - `3` invoiced QM rows (`2024 JDN RENEWAL` ×2, `2025 KWAP` ×1) stay read-only & **no longer deadlock** (Fixed in **D1**).
   - `6` pending QM rows (`2026 KWAP AMS`, `2026 ABM PTVA EKYC` ×2, `2026 MCMC_IAAS & PAAS` ×2, `2026 PDRM ASN`) + `3` DEMO rows (`Acme`, `Initech`, `Stark`).
   - **Action:** Ms Choo confirms Keep vs Remove for the `6` pending QM rows by **Thu 10 Dec**.
6. **3 Open `4a` Deals with `0` Payment Milestones (`E3`) & 1 Ownerless Account (`QM` `TEST`)**
   - `QM` **`2026 QSS TRAINING - TEAM BUILDING`** (`Q10215-1` sent, RM `2,600`), `QM` **`2026 QM TRAINING - TEAM BUILDING`** (`Q10213-1` sent, RM `4,680`), and `DEMO` **`Globex Platform Expansion`** (`Q-SMP-0007` expired).
   - Under `JIE-113` Option A, these cannot be marked Won without ≥1 payment milestone (unless RM `0.00` FOC). Normal behaviour — owners add milestones before marking Won.
   - `QM` `TEST` account (`89ef60a9-7d88-5fa9-8eb1-4a7bfe3f1a53`, `client`, created Apr 2026, `0` deals): assign an owner if kept, or archive/delete.
7. **Confirmed Zero-Risk Checks (No Action Needed)**
   - **Public API Keys:** Only 1 non-expired key (`QM` `Sample`, Lai Jien Weng, unused); both Oct-2026 `CC`/`QAR` keys are revoked & expired. Zero risk from `accepted` → `won`.
   - **Reporting Hierarchy & RBAC:** All `6` active `Senior Rep`s (`QM`: Lee Jing Heng, Shelly Lee, YT Low → William Chong; `QA`: Lee Jing Heng, Shelly Lee, YT Low → Choo Ley Ya) and `2` `DEMO` Reps (→ Morgan Manager) have **active managers with `stage.advance.approve`**. Only `DEMO` `Vic Viewer` has `view_all` without `manage_all`, intentionally read-only under `0128`.
   - **Reference Integrity:** `0` funnels/quotations with unconfigured `project_natures`, `0` currency mismatches between Funnel and Quotes, `0` voided/deleted `Primary` quotations, `0` Funnels on deleted accounts (`CCOPP` container is the only deleted-account link), `0` bad `bill_to_account_id` FKs.

### C. Grandfathered / Known Non-Blocking Owner Cleanup Post-Release

- **4 Fully-Invoiced Funnels (`JIE-140`, `invoiced > Primary net`, 0 pending):** `2022 AFBB TALEND - INSTALLATION` (`Q10176-1` draft RM `0` vs RM `929,984.16` invoiced), `2026 HRDC DW - TALEND RENEWAL` (+RM `0.21` — also pending milestone void req `ad394c62`), `2025 RHB TRAINING` (+RM `0.02`), `2026 DAGANGNET RENEWAL` (+RM `0.01`). Left untouched (`audit` + known issue); cannot cut Primary below invoiced total without `finance.reverse`.
- **10 Pending-Milestone Mismatch Funnels (`JIE-135`):** 3 DEMO (`Acme`, `Initech`, `Stark`) + 7 QM (`Kobelco`, `Sandisk`, `UMB Coaching`, `Zurich Training`, `SICPA`, `Serba Wangi`, `KPKT Tableau`) — owner fix post-release (or Step 4 notice).
- **6 Blank Month/Year Milestones (`JIE-137`):** 4 DEMO + 2 QM (`BIR 26 PGM - TABLEAU`, `BIR 262 EPSON- TABLEAU`).
- **12 Won Funnels with Non-Accepted Primary (`C8`):** 2 `CC` draft (`TT DOTCOM SDN BHD opportunity`, `TT DOTCOM Talend - Y2`), 2 `QM` draft (`2022 AFBB TALEND`, `CX FA2 Add Page`), 8 `QM` rejected (`2024 RHB TRAINING` ×8). Grandfathered.
- **2 Open `4a` Funnels with Accepted Primary (`C6`):** `DEMO` `Acme Data Platform` (`Q10005-1`) & `QM` **`2026 PXBESB SUBSIDIARY SET UP`** (`Q10235-1`, RM `20,938.50`, `JIE-139`).
- **35 Grandfathered Draft/Rejected Primaries** (`4a`, Won, Lost); **15 Won Deals Lacking Award & Close Date** (`JIE-141`); **6 Won Deals Missing Project Code** (`JIE-139`); **51 Shared Project Codes**; **423 Lapsed Open Quotes** (`valid_until < CURRENT_DATE`, requires Sales Admin override or Revision per `JIE-114`); **154 Overdue Pending Milestones** (`JIE-133`, email reminders deferred to Cycle 2 on 4 Jan 2027).
