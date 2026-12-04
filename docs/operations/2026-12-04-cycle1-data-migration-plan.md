# Cycle 1 data migration plan: production v1.2.216 to the Funnel-total setup

Date: 4 Dec 2026. Release window: 13–16 Dec 2026.
Production audited read-only on 4 Dec 2026 (after the acceptance backfill and milestone clean-ups done the same day).

## The setup Cycle 1 enforces

```
Funnel Product List total  =  Primary quotation net (excl. tax)  =  sum of payment milestones
```

- Only Approved, Sent or Won quotations can be Primary.
- Milestones carry the Primary quotation's ID and move with it when the Primary changes.
- A milestone may pick a Product List item and a subaccount (optional). Per-product totals are not checked.
- The checks run when someone saves the Product List, saves a payment plan, switches Primary or marks a quotation Won. Existing rows that break them are not touched until someone edits them, and then the save is blocked.

## What production looks like today

| Check | Funnels | Blocks after release? | Fixed by |
|---|---:|---|---|
| Product List total ≠ Primary net | **518** of 605 | **Yes**, on any payment plan or Product List save | Step 2 (re-sync) |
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

1. **Migration 0125: normalise month names.** Add to `feat/p1-cycle1`:
   ```sql
   UPDATE payment_milestones SET expected_invoice_month = CASE expected_invoice_month
     WHEN 'Jan' THEN 'January' WHEN 'Feb' THEN 'February' WHEN 'Mar' THEN 'March'
     WHEN 'Apr' THEN 'April' WHEN 'May' THEN 'May' WHEN 'Jun' THEN 'June'
     WHEN 'Jul' THEN 'July' WHEN 'Aug' THEN 'August' WHEN 'Sep' THEN 'September'
     WHEN 'Oct' THEN 'October' WHEN 'Nov' THEN 'November' WHEN 'Dec' THEN 'December'
     ELSE expected_invoice_month END
   WHERE expected_invoice_month IN ('Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec');
   ```
   Check that reports and exports that read the month accept the full name. The extract script and any `to_date(... 'Mon')` parsing need checking.

2. **One-time script `db/resync-funnel-products.ts`.** For every live Funnel with a Primary quotation, run Cycle 1's `syncFunnelProductsFromQuote` inside `withBusinessMutation(() => runInTenant(...))`. Include closed Funnels, because the payment plan check also runs on Won Funnels.
   - Dry-run mode prints, per Funnel, the old and new totals and row counts, then rolls back.
   - Done when every Funnel with a Primary has Product List total = Primary net.
   - It also fills the new `quotation_id` / `quotation_line_item_id` links on the Product List (added by 0118), and the 8 Funnels whose Product List is empty.

3. **Re-point pending milestones to the Primary** (needs your approval per case):
   - Bursa DQ: 8 pending milestones (RM 157,000) are on Q10614-1 (Approved), but the Primary is Q10286-4 (Won). Already on the replan list. The owner picks the right quotation first.
   - SICPA, Kobelco, Sandisk: 1 pending milestone each with no quotation. Attach to the Primary, but their amounts don't match the Primary (step 4).
   - PDRM ASN: 9 pending milestones (RM 250,000) with no quotation, at 4a with a Sent Primary. Attach after the quotation is Won.

4. **Owner list: plans that won't add up to the Primary.** Send to Ms Choo before release. Each owner fixes these in the app after release:
   - TM Renewal: −RM 1.6M
   - UMB Coaching, Zurich Training, KPKT Tableau, Serba Wangi (Primary net RM 576,399 vs plan RM 448,399), Kobelco, Sandisk, SICPA
   - The 6 milestones with no month
   - Acme, Initech, Stark: test data, decided under JIE-126

5. **Rehearse on a restore of the latest production backup** (`crm_rehearsal`, port 5492): migrate to 0125, run the step 2 dry run and then apply, run the verification queries below. Then open ESMBHD, TM Renewal and a re-synced Funnel's Edit payment plan in the app and save without changes.

### In the release window (13–16 Dec)

6. Back up production (`~/crm-backups/crm-before-cycle1-<ts>.dump`).
7. Deploy Cycle 1. Migrations 0117–0125 run automatically:
   - 0117 fills milestone subaccounts.
   - 0118 clears the 24 Draft Primaries below 4a.
   - 0120 updates account flags.
   - 0122 renames Accepted to Won.
   - 0125 normalises the months.
8. Run step 2 as a dry run, compare it with the rehearsal, then apply it.
9. Apply the approved step 3 cases.
10. Run the verification queries. Back up again (`crm-after-cycle1-<ts>.dump`).
11. Ms Choo sends the team notice. It covers:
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

Restore `crm-before-cycle1-<ts>.dump` and redeploy v1.2.216. The re-sync only rewrites Product List rows, which production v1.2.216 regenerates from the quotation on its next save anyway.

## Other release checks

- **Public API:** quotation status changes from `accepted` to `won`. One API key is active (last used 6 Oct 2026). Confirm with its owner that nothing filters on `accepted`.
- **Deploy bundle:** `deploy/client/compose.yaml` and `.env.example` gain the email settings, so a new signed client bundle is needed. Email stays off (`EMAIL_ENABLED=false`) until SMTP or Resend is configured.
- **Payment plan rule:** production's per-quotation-line check is replaced by the Funnel-total rule. The 65 existing line links stay.

## Not in this migration

- Requiring each milestone to pick a product, or checking per-product totals.
- Linking the 714 milestones imported from Salesforce to products or quotation lines.

Both are follow-up work after release, if the business wants per-product tracking.
