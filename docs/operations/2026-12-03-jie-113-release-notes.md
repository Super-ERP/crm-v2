# JIE-113 Mark as Won: release notes and rollout

Date: 3 Dec 2026. Spec: `docs/superpowers/specs/2026-12-03-quotation-won-flow-design.md`.

## What changes

- Quotation status **Accepted** is renamed **Won** (database enum value, filters, saved views, reports, badge, documentation).
- One **Mark as Won** action replaces **Accept** and **Record customer acceptance**. It records the Proof of Purchase and moves the Funnel to Closed Won in the same transaction. Blockers, warnings and info appear in the dialog before submit.
- Below 4a, a Won request goes to the manager. The quotation shows "Won — waiting for approval" and is locked. Approval applies both changes together.
- **Undo Won** (Sales Admin, Admin; reason required; migration `0124_sales_admin_won_undo` grants `quotation.acceptance_undo` to system Sales Admin roles) restores the quotation's previous status and reopens the Funnel at 4a if this Won closed it. Blocked while a Project is linked or a milestone is invoiced.
- Choosing Closed Won on a Funnel whose Primary quotation is not Won opens Mark as Won.
- Sales Admin can Mark as Won on an open Funnel and close it: `quotation.manage_any` stands in for `stage.advance` on the Mark as Won path only (ordinary stage moves are unchanged).
- Mark as Won creates a single 100% Planned milestone when the Funnel has none. The Won backfill and a Funnel that is already Closed Won get none.
- Permission `quotation.record_acceptance` is removed. Labels: `quotation.accept` is "Mark quotations as Won", `quotation.acceptance_undo` is "Undo Won on a quotation" (keys unchanged).
- Settings "Acceptance backfill" is now "Won backfill" (Mark old Closed Won Funnels as Won). Same feature and permission.
- **API change (`/api/v1`):** quotation `status` value `accepted` becomes `won`. Integrations that filter on or read `accepted` must be updated.

## Deploy

Run the release outside office hours. The old web container keeps serving briefly while the migrator renames the `accepted` status to `won` (0122), and any quotation action it handles in that window can fail.

## Won request rejected or cancelled

When a Won request is rejected or cancelled, the quotation status and the Funnel stage do not change. These stay:

- a Primary switch made at request time (Sales Admin can switch Primary back);
- a seeded 100% Planned milestone (Sales Admin can delete the Planned row);
- any Project Nature or Project Code entered in the dialog.

## Production data to finish after release

The controller ran this read-only on 3 Dec 2026 (23 accepted quotations in total, 2 on Funnels not yet Closed Won):

```sql
select q.quote_number, f.name, s.name stage, to_char(q.accepted_at at time zone 'Asia/Kuala_Lumpur','YYYY-MM-DD') accepted_on from quotations q join funnels f on f.id=q.funnel_id join pipeline_stages s on s.id=f.current_stage_id where q.status='accepted' and q.deleted_at is null and s.kind<>'WON';
```

```
 quote_number |            funnel             |    stage    | accepted_on
--------------+-------------------------------+-------------+-------------
 Q10005-1     | Acme Data Platform            | 4a — Commit | 2026-11-18
 Q10235-1     | 2026 PXBESB SUBSIDIARY SET UP | 4a — Commit | 2026-11-25
(2 rows)

 accepted_total
----------------
             23
(1 row)
```

The migration is not moving these Funnels. After the release the status is `won`, so re-run the query with `q.status='won'`. **Sales Admin** (the default Sales Admin role can now do this; no stage permission is needed): open each quotation and use **Mark as Won**. The quotation is already Won after the rename, so the action only closes the Funnel (Closed Won); the stored accepted date is kept. If the Funnel has no payment milestones, a single 100% Planned milestone is created. Check "Acme Data Platform": it may be test data; confirm before closing it.

The 344 legacy Closed Won Funnels without a quotation are untouched.

## Team notice (text)

> Mark as Won is live. On a Sent quotation, choose **Mark as Won**, upload the Proof of Purchase (PO / LOA) and the Funnel moves to Closed Won in one step. Accept and Record customer acceptance are gone, and "Accepted" is now "Won". If the Funnel is below 4a, your manager is asked to approve and the quotation stays locked until they decide. A variation order or extra PO needs a new Funnel with the same Opportunity and Project Code. Sales Admin can Undo Won with a reason.
