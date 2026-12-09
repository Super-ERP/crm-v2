# Quotation "Won" flow (JIE-113) — design

Date: 2026-12-03 · Status: approved by the user 3 Dec 2026 · Ticket: JIE-113 (cycle 2) · Builds on cycle 1 (JIE-114 role rules, JIE-115 milestone phases, JIE-116 account kinds)

## Why

Today a won deal takes two separate steps in two places, and Sales Admin sees two buttons that look the same:

- **Accept** (Sent only, instant, no evidence).
- **Record customer acceptance** (date + optional PO file, Draft/Approved/Sent/Expired, undoable). Used 13× on production since 25 Nov; 11 had a PO file.
- Neither moves the Funnel. Someone then moves it to Closed Won by hand, which runs its own gates (project code, Project Nature, billing schedule, manager approval below 4a). Two accepted quotations on production sit on Funnels still at 4a because that second step was missed.

Signed-off rules (Ms. Choo, 2 Dec 2026): rename Accepted → **Won**; on Won, upload **Proof of Purchase** and move the Funnel to **Closed Won** automatically; Primary stays switchable; one Won quotation per Funnel (VO / extra PO = new Funnel, same Opportunity and Project Code). Decided 3 Dec: **no Sales Order request** for now.

The goal is one fluent action that records the evidence, closes the deal, and warns the user about anything that would stop or surprise them, **before** they press the button.

## Goals

1. One **Mark as Won** action replaces Accept and Record customer acceptance.
2. Marking Won also closes the Funnel (Closed Won) in the same transaction, or clearly tells the user why it can't and what happens instead.
3. All blockers and warnings are shown inside the dialog up front, with the fix inline where possible, never as an error after submit.
4. Status **Accepted** is renamed **Won** everywhere (UI, filters, reports, API, docs).
5. Sales Admin / Admin can still backfill old deals (back-dated, any recordable status, past Valid Until, without a file if they give a reason).
6. Undo Won is possible for Sales Admin / Admin and puts both records back.

## Non-goals

- Sales Order request (deferred).
- Changing how Lost / KIV / reopen stage moves work.
- Auto-creating the Project record (Projects module; stays a manual next step, offered after Won). The Funnel's Project Code is always ensured by Mark as Won.
- Back-filling Won quotations onto the 344 legacy Closed Won Funnels that have none.

## Anti-goals (a failure even if it "works")

- A quotation can be Won while its Funnel silently stays open.
- A salesperson can win past Valid Until or without Proof of Purchase.
- The user only learns about a missing project code / billing schedule after pressing the button.
- Legacy Closed Won Funnels without quotations become impossible to edit or reopen.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Combine the two buttons now, inside the cycle 1 release | Delays the cycle 1 security/role release; the dialog is rebuilt again for the rename and Closed Won |
| **B (chosen)** | Ship cycle 1 as-is; build the full Won flow as JIE-113 in the next release | Two buttons remain a few more days; built once, trained once |
| C | Keep both buttons, only add auto Closed Won | Leaves the confusion that started this |

Chosen by the user on 3 Dec 2026 after discussion.

## The action

### Who sees "Mark as Won"

| Quotation status | Salesperson (owner/manager) | Sales Admin / Admin / Owner (`quotation.manage_any`) |
|---|---|---|
| Sent | ✓ (within Valid Until) | ✓ |
| Draft, Approved, Expired | — | ✓ (backfill) |
| Pending approval | — (dialog says "decide or recall the approval first") | same |
| Won, Rejected, Void, deleted | — | — |

Funnel must be **open** or already **Closed Won**. Lost / KIV: button hidden; the quotation page shows "Reopen the Funnel first".

### The dialog

Fields:
- **Date accepted** — defaults to today; can't be in the future or before the quotation date (existing rules).
- **Proof of Purchase (PO / LOA)** — file, up to 28 MB (existing upload limit). **Required for salespeople.** Sales Admin / Admin may tick "No Proof of Purchase available" and must then give a **reason** (stored in the audit log).
- **Note** — optional.
- **Inline Funnel fields, shown only when missing** (so the Closed Won move can run): Project Nature, Project Code (Generate new / Select existing — same control as the 4a dialog).

A **"This will:"** summary lists exactly what happens (quotation Won + Primary; Funnel → Closed Won; milestones linked; accounts become Client).

### Warnings and blockers (evaluated when the dialog opens, re-checked on submit)

| Situation | Salesperson | Sales Admin / Admin |
|---|---|---|
| Past Valid Until | **Blocked**: "Create a revision with a new Valid Until, or ask Sales Admin" + Create revision button | **Warning** (amber): "lapsed on <date>; recorded in the audit log" |
| No Proof of Purchase | Blocked (field required) | Allowed with checkbox + reason |
| Another quotation on this Funnel is already Won | **Blocked**: "QM-x is already Won for this Funnel. A VO or extra PO needs a new Funnel." + **Create Funnel for VO** button (same Opportunity, same Project Code) | same, plus "Undo Won on QM-x" link |
| Funnel already Closed Won (e.g. legacy) | Info: "Funnel is already Closed Won; only the quotation changes" | same |
| Funnel below 4a | **Warning**: "This skips 4a, so your manager must approve. The quotation becomes Won and the Funnel Closed Won together when approved." Submitting creates a **Won request** (a stage approval request to Closed Won that carries the date, file and note). The quotation shows "Won — waiting for approval" and can't be edited meanwhile. Approved → both apply in one transaction. Rejected / cancelled → nothing changes, the file stays attached as a draft PO | Moves directly if the actor holds stage-approval permission; otherwise same as salesperson |
| Closed Won entry requirements not met (the same checks as a manual move to Closed Won: Project Nature, Project Code, Account Code, the tenant's required stage fields, PPVVC) | A **checklist** in the dialog. Project Nature and Project Code are inline fields. Anything else is a blocker with an **Open Funnel** link. Missing Account Code: "Ask Sales Admin to assign the Account Code" | Same; Account Code links to the account |
| Milestones point at another quotation but the totals match | **Info**: "Payment milestones will be re-linked to this quotation" (done automatically) | same |
| Billing schedule total doesn't match this quotation after re-linking | **Blocker** with an **Adjust milestones** button that opens the Payment milestones panel and returns to the dialog. Closed Won requires a matching schedule so Finance's forecast is right; Mark as Won never bypasses it | same |
| No payment milestones at all | **Info**: "A single 100% milestone will be created; adjust it in Payment milestones" (existing default milestone) | same |
| A pending stage-approval request exists on the Funnel | Info: "the pending request to <stage> will be replaced" | same |

Hard blockers disable the button and show the fix; warnings need no extra click but stay visible.

### What happens on submit (one transaction)

1. Re-validate everything above (the dialog can be stale).
2. Quotation → `won`, `accepted_at` = date accepted, Primary set, attachment stored as the quotation's Proof of Purchase.
3. Milestones re-linked (existing `relinkMilestones`); default 100% milestone seeded if none.
4. Funnel → Closed Won via the existing stage service, using the **same entry checks as a manual move** (`requestStageAdvance` rules, not a bypass). All existing Closed Won automations run (close date, estimated amount, accounts → Client, opportunity rollup). New stage-move source value `quote_won` (enum `quote_accept` renamed). Below 4a without permission: a Won request is created instead and steps 2–4 wait for approval.
5. Audit: `quotation.won` with date, file id or no-file reason, lapsed flag + Valid Until, previous status, stage outcome (moved / approval requested / already won).
6. Success toast with next steps: **Create Project** · **View Funnel**.

### Undo Won (Sales Admin / Admin)

- Reason required.
- Quotation returns to its **previous status** (from the audit trail; Sent if unknown). It stays Primary only if that status allows Primary (Approved / Sent); otherwise Primary is cleared, as today.
- If this Won moved the Funnel to Closed Won, the Funnel goes back to **4a** (direct, no approval; the undo reason is used as the reopen reason). If the Funnel was already Closed Won before (legacy), it stays.
- Blocked if an invoiced milestone or finance document depends on it (existing guard) **or a Project is linked** (new guard: "Archive or unlink the Project first").

### Manual Closed Won from the Funnel

- Funnel **with** a primary quotation that isn't Won: choosing Closed Won on the stage path opens **Mark as Won** for that quotation (one path, same checks).
- Funnel **with no quotations** (legacy / no-quote deals): stage move works as today.
- Funnel already Closed Won: unchanged.

### Rename Accepted → Won

- DB: `ALTER TYPE quotation_status RENAME VALUE 'accepted' TO 'won'` (keeps all 22 rows; no data copy). Check the partial unique index `quotations_accepted_uq` (rename it `quotations_won_uq`), SQL that compares `status::text = 'accepted'` (e.g. migration-era functions, report views, table-controls relationship SQL), and the retired `autoWinOnQuoteAccept` setting (leave it, don't reuse it).
- Code, filters, saved views, report labels, status badge (green), milestone phase logic, table-controls catalog, `/api/v1` responses and docs.
- Saved filters that store `"accepted"` are migrated to `"won"`.
- External API: status value changes from `accepted` to `won`; note it in the changelog.

### Permissions

- Remove `quotation.record_acceptance` and the Accept-only path; Mark as Won uses `quotation.accept` + `quotation.manage_any` for the backfill/lapsed/no-file powers. Undo uses the existing undo permission (Owner / Admin / Sales Admin).
- Migration drops the old permission key from roles after granting nothing new.

## Production data on release

- 22 accepted quotations → Won (rename).
- 2 Won quotations on Funnels still at 4a: listed in the release notes for Sales Admin to finish (Mark as Won is idempotent on the quotation: re-open the dialog → it moves the Funnel). Not moved automatically.
- 344 Closed Won Funnels without a quotation: untouched.

## Decided by the builder (my calls, open to correction)

- Proof of Purchase required for salespeople; Sales Admin / Admin may skip with a reason.
- Undo Won limited to Sales Admin / Admin.
- Create Project (the Projects-module record, not the Project Code) stays manual, offered in the success toast. Approved by the user 3 Dec 2026.
- Below-4a Won: quotation Won now, Funnel via manager approval (not blocked), since the customer has already bought.
- Re-linking milestones is automatic; a schedule whose total doesn't match blocks, with an inline fix (Finance accuracy over speed).
- Below 4a: Won and Closed Won wait together for the manager's approval, so a Won quotation never sits on an open Funnel.
- Mark as Won applies every Closed Won entry rule a manual move would; it is never a back door.
- Undo Won reopens the Funnel at 4a.

## Left to the builder

- Component structure of the dialog; reuse of the existing 4a project-code control and upload component.
- Exact copy wording within the tone above.
- Test layout (unit for rules, DB tests for the transaction and rename migration).
