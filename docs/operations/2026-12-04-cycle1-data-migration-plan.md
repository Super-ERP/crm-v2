# Cycle 1 data migration plan: production v1.2.216 to the Funnel-total setup

Date: 4 Dec 2026. Release window: 13–16 Dec 2026.
Production audited read-only on 4 Dec 2026 (after the acceptance backfill and milestone clean-ups done the same day).

## The setup Cycle 1 enforces

```
Funnel Product List total  =  Primary quotation net (excl. tax)  =  sum of payment milestones
```

- Only Approved, Sent or Won quotations can be Primary.
- Milestones carry the Primary quotation's ID and move with it when the Primary changes.
- Linking a milestone to a product is optional (decided 4 Dec 2026). A product can be split across several milestones. The payment plan shows a per-product balance as a guide only; it never blocks a save, 4a or Won. Only the Funnel-total rule is enforced. Invoiced milestones can still have their product picked; everything else on them stays locked.
- A newly Won deal gets one milestone for the whole deal. If the deal has exactly one product, that milestone is linked to it.
- The checks run when someone saves the Product List, saves a payment plan, switches Primary or marks a quotation Won. Existing rows that break them are not touched until someone edits them, and then the save is blocked.

## What production looks like today

| Check | Funnels | Blocks after release? | Fixed by |
|---|---:|---|---|
| Product List total ≠ Primary net | **518** of 605 | **Yes**, on any payment plan or Product List save | Step 2 (rebuild) |
| Milestones with no product | 788 (all) | No (the link is optional), but linking makes the per-product guide useful | Step 2 (link) |
| Expected invoice month stored as "Mar", "Aug"… | ~840 milestones | Editor shows the month blank; save fails until re-picked | Step 1 (migration) |
| Expected invoice month blank | 6 pending milestones | Save fails until set | Step 4 (owner list) |
| Primary is Draft/Rejected on an open Funnel below 4a | 24 | No. Migration 0118 clears the Primary and the Funnel amount | Automatic (0118), tell sales |
| Primary is Draft/Rejected at 4a, Won or Lost | 34 | No (grandfathered) | Already on the problem list |
| Won Funnel whose Primary isn't Won | 37 | No | Already on the problem list |
| Pending milestones not on the Primary | 5 Funnels | Yes, for those Funnels | Step 3 |
| Pending-milestone Funnels whose sum ≠ Primary net | 11 (3 are test data) | Yes, for those Funnels | Step 4 (owner list) |
| Won Funnels with milestones but no Primary | 23 (54 milestones, all invoiced) | No | Nothing to do |

Why 518 Product Lists don't match: production's quote sync copied each line's **total including tax** (`line_total`) into the Product List. Every one of the 605 lists equals its quotation's total including tax. Cycle 1 copies the **net excluding tax**, split across lines in proportion (`quotationItemAllocations`), and compares against the net. All 605 were made by the app, none by hand, so re-syncing them from the Primary is safe.

## Steps

### Before the release window

1. **Migration 0125: normalise month names.** Built (`db/migrations/0125_full_month_names.sql`). It rewrites "Mar" → "March" and so on, and skips voided milestones, which are read-only. Check that reports and exports that read the month accept the full name.

2. **One-time script `db/rebuild-products-and-link-milestones.ts`.** Built. For every live Funnel:
   - **Source quotation:** the Won quotation on a Won Funnel; otherwise the Primary. A Draft or Rejected Primary is still used, flagged `ineligible-primary`.
   - **Product List:** rebuilt from the source with `syncFunnelProductsFromQuote` (net of tax, rows kept in place where the product matches).
   - **Milestone links,** in order:
     - `single`: the deal has one product;
     - `line`: the milestone is already tied to that quotation line;
     - `salesforce`: Salesforce milestone → Payment Forecast → Opportunity Product → that quotation's line.
   - Anything else goes to `review.csv`.
   - Writes `linked.csv`, `review.csv`, `product-mismatch.csv` and `funnel-notes.csv`, plus one `audit_log` row per Funnel (`product_list.rebuilt`).
   - Dry run by default; `--apply` commits. Safe to run twice.
   - Command: `tsx --conditions=react-server db/rebuild-products-and-link-milestones.ts --sf-dir "<Salesforce Full Data>" --out <dir> [--apply]`

3. **Re-point pending milestones to the Primary** (needs your approval per case):
   - Bursa DQ: 8 pending milestones (RM 157,000) are on Q10614-1 (Approved), but the Primary is Q10286-4 (Won). Already on the replan list. The owner picks the right quotation first.
   - SICPA, Kobelco, Sandisk: 1 pending milestone each with no quotation. Attach to the Primary, but their amounts don't match the Primary (step 4).
   - PDRM ASN: 9 pending milestones (RM 250,000) with no quotation, at 4a with a Sent Primary. Attach after the quotation is Won.

4. **Owner list: plans that won't add up to the Primary.** Send to Ms Choo before release. Each owner fixes these in the app after release:
   - TM Renewal: −RM 1.6M
   - UMB Coaching, Zurich Training, KPKT Tableau, Serba Wangi (Primary net RM 576,399 vs plan RM 448,399), Kobelco, Sandisk, SICPA
   - The 6 milestones with no month
   - Acme, Initech, Stark: Demo Entity deals, kept for demos and training (decided 5 Dec 2026, JIE-142)

5. **Rehearsal: done 4 Dec 2026** on a fresh copy of production (`crm_mig`, port 5492). Restore, migrate 0117–0126, dry run, apply: under 20 seconds in total. The dry run and the apply gave identical counts.

   | Result | Count |
   |---|---:|
   | Product List ≠ Primary net | **0** (was 518) |
   | Abbreviated months left | **0** |
   | Quotations still "accepted" | **0** |
   | Milestones linked to a product | **711 of 788** (329 single, 31 line, 351 Salesforce) |
   | Review: invoiced, deal has no quotation or no lines | 61 (old Won deals; nothing to save) |
   | Review: needs a product picked by hand | 16 (13 pending: Bursa DQ ×8, BIR 26 PGM, 4 demo; 3 invoiced) |
   | Deals where a product's milestones ≠ its total | 35 (5 are sen-level rounding) |

   Saving the payment plan unchanged works for ESMBHD and for AKPK AMS (linked via Salesforce). It's blocked, for reasons already on the owner list, for:
   - BIR 26 PGM: a milestone with no month;
   - Bursa DQ: its milestones point to Q10614-1, not the Primary.

   Reports: `/tmp/claude-1000/p1/rebuild-final/`.

5a. **One-time script `db/cycle1-release-data-steps.ts`.** Built 5 Dec 2026 for the decisions of that day. Logic in `server/services/cycle1-release-data.ts`, tests in `tests/cycle1-release-data-db.test.ts`.
   - **JIE-141, close dates:** every live Won deal with no close date gets close date = award date. The close timestamp is set to midnight Kuala Lumpur time on that date, as if the deal had been won in the CRM that day. Won deals with no award date are not touched and are listed as `owner fills close date`.
   - **JIE-142, test accounts (Demo Entity only):** Cyberdyne Systems and Hooli Ventures are removed (soft delete). Before that, any account under them becomes standalone (Acme Corporation, which holds the demo deals, was under Cyberdyne), and their contacts (Miles Dyson, Gavin Belson) are removed. The script stops without changing anything if either account has deals, quotations, milestones or other live records.
   - Writes `close-dates.csv` and `test-accounts.csv`, plus an `audit_log` row per change (`funnel.close_date_backfilled`, `account.parent_removed`, `person.test_data_removed`, `account.test_data_removed`).
   - Dry run by default; `--apply` commits. Safe to run twice: the second run finds nothing to change and reports the accounts as `not found`.
   - Command: `tsx --conditions=react-server db/cycle1-release-data-steps.ts --out <dir> [--apply]`
   - **Rehearsed 5 Dec 2026** on a copy of `crm_mig`: 311 close dates set, 15 Won deals left for their owners, Acme made standalone, 2 contacts and 2 accounts removed. Under 2 seconds. A second run changed nothing. Reports: `/tmp/claude-1000/p1/release-steps/`.

### Decided 5 Dec 2026 (data problems on the production copy, one Linear ticket each)

| Problem | Decision | Ticket |
|---|---|---|
| 311 Won deals with no close date but an award date | Close date = award date, in the release (step 9a) | JIE-141 |
| 15 Won deals with neither | Owners fill the close date (in the step 11 owner lists) | JIE-141 |
| Test accounts Cyberdyne Systems and Hooli Ventures | Removed in the release (step 9a); Demo Entity and its demo deals stay | JIE-142 |
| 4 fully invoiced deals off by RM 0.01–1.00 | Left as is (known issue) | JIE-140 |
| 51 project codes shared by several deals | Fine as they are | JIE-139 |
| 572 invoiced milestones with no invoice document, old finance records | Ignored until the finance module is turned on | JIE-131 |
| 154 overdue milestones, 131 open deals past close date, 100 expired quotations | Owners clean up; the Cycle 2 emails skip items older than a cut-off date | JIE-133 |
| 12 milestones of RM 0.00 | **Not decided:** Ms Choo first | JIE-138 |
| 10 wrong-total deals, 5 deals on an older quotation, 2 missing months, 4 Won deals with no project code | Owners fix in the app | JIE-135, 136, 137, 139 |

### Staging rehearsal on a copy of production (before the release window)

Decided 5 Dec 2026: rehearse the full release on a staging server whose database is a fresh copy of production. This overrides the "synthetic data only" rule in `permanent-staging-rollout.md` for this rehearsal, so staging must be treated with the same care as production.

Hostname: **`staging-app.quandatics.com`** (decided 7 Dec 2026).

Runs as Docker Compose on Internal-Ops-DB, like production, not PM2: the rehearsal must use the exact images production runs, and the migrator only ships as an image.

Needs from Din (company IT), wanted by Wed 9 Dec:
- DNS for `staging-app.quandatics.com` and an HTTPS route to **`http://10.1.10.26:18093`** (the staging gateway; production's is `:8081`). The `*.quandatics.com` certificate covers the name. Office network or VPN only: staging holds a copy of production data.
- Redirect URL `https://staging-app.quandatics.com/api/auth/oauth2/callback/microsoft-entra-id` added to the Microsoft app registration production uses (decided 7 Dec: staging reuses production's registration).

Setup (folder `~/crm-staging-app`, Compose project `crm-staging-app`, script `~/crm-staging-app/provision.sh`):
- S1. Done 7 Dec 2026. Own database, volumes, auth secret, database passwords and agent secret, generated on the server. `APP_URL` and `BETTER_AUTH_URL` = `https://staging-app.quandatics.com`. Database port `127.0.0.1:15440`. **Still needed:** a staging deployment in the control plane (Quandatics client, environment Staging) and its install token; until then the app refuses to start (no deployment ID).
- S2. Done. Production's release has no email settings and staging gets none; no GitHub issues token; the backup service is not started. Staging can't message customers or staff.
- S3. Done 7 Dec 2026 with v1.2.216 images (same digests as production) and a production dump from 04:59 UTC (12 MB, 8 entities, 813 funnels). Login sessions deleted; production's licence record removed so staging's own applies. Uploaded files were not copied, so attachments open as missing on staging.
- S4. Rehearse the release exactly as below: steps 6–10 against staging, with timings. Compare counts with the 4 Dec rehearsal.
- S5. Click-through on staging with Ms Choo: payment plan, Won flow, Return to Draft, Product List, a few JIE-131 deals.
- S6. Repeat S3–S4 on Sat 12 Dec with a new dump (drop the `crm-staging-app_pgdata` volume, rerun the dump/restore part of `provision.sh`) so the release-day counts are current. Refresh the JIE-131 lists from that run.

Staff accounts are copied with the data, so staff can sign in to staging with their normal credentials. Only share the URL with the people testing.

### In the release window (13–16 Dec)

6. Freeze: Ms Choo tells the team the CRM is unavailable for about 30 minutes (agreed time, outside working hours). Then back up production (`~/crm-backups/crm-before-cycle1-<ts>.dump`).
7. Deploy Cycle 1. Migrations 0117–0126 run automatically:
   - 0117 fills milestone subaccounts.
   - 0118 clears the 24 Draft Primaries below 4a.
   - 0120 updates account flags.
   - 0122 renames Accepted to Won.
   - 0125 normalises the months.
   - 0126 lets a voided milestone lose its product link when a quotation revision drops that product.
8. Run step 2 as a dry run from this machine through an SSH tunnel (as the acceptance backfill was), compare its counts with the rehearsal, then run it with `--apply`.
9. Apply the approved step 3 cases.
9a. Run `db/cycle1-release-data-steps.ts` (step 5a) as a dry run, compare its counts with the staging run, then run it with `--apply`. Keep its two CSVs with the backups.
10. Run the verification queries. Back up again (`crm-after-cycle1-<ts>.dump`).
11. Ms Choo sends the team notice and the owner lists. Generate the lists from the real `--apply` output of step 8 (`review.csv`, `product-mismatch.csv`), not from a rehearsal: one list per salesperson of their deals that still need fixing. The notice covers:
    - "Return to Draft" on Closed Won deals;
    - "Set as Primary" is now manual;
    - Product List;
    - the 24 Funnels whose Primary was cleared;
    - the owner list from step 4;
    - the Won deals with no close date (`close-dates.csv` rows marked `owner fills close date`).

## Verification queries (all should return 0)

```sql
-- Product List ≠ Primary net
select count(*) from funnels f join quotations q on q.id = f.primary_quotation_id
where f.deleted_at is null
  and (select coalesce(sum(total_price),0) from opportunity_products op where op.funnel_id = f.id)
      <> coalesce(q.subtotal,0) - coalesce(q.discount_total,0)
  and exists (select 1 from opportunity_products op where op.funnel_id = f.id);

-- Abbreviated months
select count(*) from payment_milestones where deleted_at is null
  and expected_invoice_month in ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Oct','Nov','Dec');

-- Accepted left behind after the rename (should error or return 0)
select count(*) from quotations where status::text = 'accepted';

-- Won deals with an award date but no close date (step 9a)
select count(*) from funnels where deleted_at is null and status = 'won'
  and actual_close_date is null and award_date is not null;

-- Test accounts still live (step 9a)
select count(*) from accounts where deleted_at is null and name in ('Cyberdyne Systems', 'Hooli Ventures');
```

Expected non-zero (known, owner-fixed): pending milestones not on the Primary (until step 3), plans not adding up to the Primary (step 4), and Won deals with no award date and no close date (15 on 4 Dec).

## Rollback

Restore `crm-before-cycle1-<ts>.dump` and redeploy v1.2.216. Anything entered after that backup is lost, which is why step 6 freezes the CRM first. The re-sync only rewrites Product List rows, which production v1.2.216 regenerates from the quotation on its next save anyway.

## Confirmed

- NTT DATA is Reseller + Client (confirmed 4 Dec 2026).

## Other release checks

- **Public API:** quotation status changes from `accepted` to `won`. One API key is active (last used 6 Oct 2026). Confirm with its owner that nothing filters on `accepted`.
- **Deploy bundle:** `deploy/client/compose.yaml` and `.env.example` gain the email settings, so a new signed client bundle is needed. Email stays off (`EMAIL_ENABLED=false`) until SMTP or Resend is configured.
- **Payment plan rule:** production's per-quotation-line check is replaced by the Funnel-total rule, with an optional product link and a per-product guide that does not block. Existing quotation-line links stay.

## Not in this migration

- Fixing the 35 deals whose product milestones don't add up, and the 16 milestones that need a product picked by hand. Owners can do this in the app after release if they want the per-product guide to balance; since the product link became optional (4 Dec), it doesn't block a save.
- The cut-off for old items in the Cycle 2 emails (JIE-133). That ships with Cycle 2.
