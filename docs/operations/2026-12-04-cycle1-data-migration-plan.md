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
   - Acme, Initech, Stark: test data, decided under JIE-126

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

### Staging rehearsal on a copy of production (before the release window)

Decided 5 Dec 2026: rehearse the full release on a staging server whose database is a fresh copy of production. This overrides the "synthetic data only" rule in `permanent-staging-rollout.md` for this rehearsal, so staging must be treated with the same care as production.

Needs from Din (company IT), requested 5 Dec 2026, wanted by Wed 9 Dec:
- an internal staging hostname (e.g. `crm-staging.quandatics.com`) with DNS and an HTTPS route on the company gateway to the staging app on Internal-Ops-DB (proposed loopback port 18093), reachable only from the office network or VPN;
- the staging URL added as a sign-in redirect URL on the Microsoft sign-in app registration (or a separate staging app registration).

Setup (on Internal-Ops-DB, project `crm-review-staging`, database container already running):
- S1. Separate auth secret, database credentials and deployment enrollment from production. `APP_URL` and `BETTER_AUTH_URL` = the staging URL.
- S2. Email off: `EMAIL_ENABLED=false`, no SMTP or Resend credentials. No offsite backup target. Staging must never message customers or staff.
- S3. Deploy v1.2.216 (what production runs), restore a fresh production dump into the staging database, then delete all login sessions in it.
- S4. Rehearse the release exactly as below: steps 6–10 against staging, with timings. Compare counts with the 4 Dec rehearsal.
- S5. Click-through on staging with Ms Choo: payment plan, Won flow, Return to Draft, Product List, a few JIE-131 deals.
- S6. Repeat S3–S4 on Sat 12 Dec with a new dump so the release-day counts are current. Refresh the JIE-131 lists from that run.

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
10. Run the verification queries. Back up again (`crm-after-cycle1-<ts>.dump`).
11. Ms Choo sends the team notice and the owner lists. Generate the lists from the real `--apply` output of step 8 (`review.csv`, `product-mismatch.csv`), not from a rehearsal: one list per salesperson of their deals that still need fixing. The notice covers:
    - "Return to Draft" on Closed Won deals;
    - "Set as Primary" is now manual;
    - Product List;
    - the 24 Funnels whose Primary was cleared;
    - the owner list from step 4.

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
```

Expected non-zero (known, owner-fixed): pending milestones not on the Primary (until step 3), and plans not adding up to the Primary (step 4).

## Rollback

Restore `crm-before-cycle1-<ts>.dump` and redeploy v1.2.216. Anything entered after that backup is lost, which is why step 6 freezes the CRM first. The re-sync only rewrites Product List rows, which production v1.2.216 regenerates from the quotation on its next save anyway.

## Confirmed

- NTT DATA is Reseller + Client (confirmed 4 Dec 2026).

## Other release checks

- **Public API:** quotation status changes from `accepted` to `won`. One API key is active (last used 6 Oct 2026). Confirm with its owner that nothing filters on `accepted`.
- **Deploy bundle:** `deploy/client/compose.yaml` and `.env.example` gain the email settings, so a new signed client bundle is needed. Email stays off (`EMAIL_ENABLED=false`) until SMTP or Resend is configured.
- **Payment plan rule:** production's per-quotation-line check is replaced by the Funnel-total rule, with an optional product link and a per-product guide that does not block. Existing quotation-line links stay.

## Not in this migration

- Fixing the 35 deals whose product milestones don't add up, and the 16 milestones that need a product picked by hand. Owners do this in the app after release; their plans can't be saved until they do.
