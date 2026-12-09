# CRM Business Rules Alignment: Quotation Acceptance, Funnel Stages & Payment Milestones

- **Date:** 2026-12-01 (Signed off 2026-12-02)
- **Status:** Signed Off — Tracked in Linear (`JIE-112`–`JIE-116`)
- **Audience:** Sales, Sales Admin, Finance, Management

---

## 1. Introduction

Recent day-to-day usage of the CRM has highlighted several friction points between how **Sales pipeline progress (`4a` / `Closed Won`)**, **Quotation workflow (`Draft → Approved → Sent → Accepted`)**, and **Payment Milestones / Invoicing** interact. When a customer awards a deal or sends a Purchase Order (PO), the sequence of actions required across the Funnel and the Quotation does not match real-world sales operations cleanly, causing legitimate deals to get blocked mid-process.

Specifically, the CRM currently allows a Funnel to be marked **`Closed Won`** before any quotation on it is marked **`Accepted`**, yet downstream **Payment Milestones and invoicing strictly require an Accepted quotation**. Combined with rigid locks on `Closed Won` deals, hard blocks on quotations past their `Valid Until` date, and duplicate entry of Award Date and PO details across both Funnel and Quotation screens, team members can easily end up with a Won deal that cannot be invoiced or updated.

As an immediate short-term relief while we finalize these rules, we are preparing a quick patch to allow lapsed quotations to still be sent/accepted and to unlock quotations on `Closed Won` Funnels so stuck deals can be cleared. Before locking down permanent business rules and automation in the next release, we want **Sales, Sales Admin, Finance, and Management** to review and sign off on the 7 decisions below so the CRM matches how the team actually wants to work.

---

## 2. How the System Works Today (30-Second Overview)

```mermaid
flowchart LR
    opp["Opportunity (Container)"] --> funnel["Funnel (1 Deal / Award)"]
    funnel --> quotes["Quotations (Max 1 Primary & Max 1 Accepted)"]
    quotes --> milestones["Payment Milestones (Billing Schedule)"]
    milestones --> finance["Invoicing & Finance"]
```

Before reviewing the decisions, keep these **3 core rules** of the current system in mind:

1. **Quotation acceptance is scoped per Funnel** — not per Opportunity or Account. If one Opportunity has multiple Funnels, each Funnel tracks its own quotations and acceptance independently.
2. **Strictly one Accepted quotation per Funnel is allowed today.** Accepting a quotation automatically sets it as that Funnel's Primary quotation (driving the Funnel amount and product summary). Switching to a different quotation later requires an Owner/Admin to click **Undo acceptance** first, which is blocked once any milestone on that quotation has been invoiced.
3. **A Funnel can reach `4a` and `Closed Won` with NO Accepted quotation** (even with a `Draft`, `Pending Approval`, `Approved`, or `Sent` primary quotation), **but Payment Milestones cannot be created directly or marked Invoiced without an Accepted quotation.**

---

## 3. Decisions Needed from Stakeholders

### Decision 1 — How should `Closed Won` and `Quotation Accepted` relate?

- **Context / Pain Point:** Today, marking a Funnel as `Closed Won` and marking its quotation as `Accepted` are completely separate actions. This creates "Closed Won with no accepted quotation" deals that later stall at invoicing, and forces teams to enter the same event twice — entering `Award Date`, `Purchase Order Number`, and `Contract` on the Funnel, and then entering `Accepted Date`, `PO Note`, and `PO PDF` again when recording acceptance on the Quotation.
- **Current Behavior:** A Funnel can move to `Closed Won` with any non-rejected/non-expired/non-void primary quotation (including `Draft` or `Approved`). `Quotation Accepted` is recorded separately on the Quotation page.
- **Options:**
  - **Option A (Recommended for clean workflow & zero double-entry) — Unify the moment of winning:**
    - Moving a Funnel to `Closed Won` includes selecting and accepting the winning quotation (together with Award Date, PO Number, and PO PDF attachment) in **one single step**.
    - *Pros:* Eliminates duplicate data entry; guarantees every `Closed Won` Funnel has an `Accepted` quotation ready for invoicing and projects.
    - *Cons:* Requires the final quotation to be ready at the moment Sales marks the deal `Closed Won`.
  - **Option B (Recommended if Sales closes Won before paperwork is finalized) — Keep Sales stage and Quotation acceptance separate, with clear visibility:**
    - Treat Funnel stage (`4a` / `Closed Won`) strictly as Sales pipeline status, and Quotation acceptance as the commercial/billing trigger. Allow Sales/Admin to continue revising, sending, and accepting quotations even after a Funnel is `Closed Won` (until invoicing/financial commitment starts), and display a clear warning banner on `Closed Won` Funnels that do not yet have an accepted quotation.
    - *Pros:* Sales can forecast and close Won immediately when verbally awarded without getting stuck waiting for back-office paperwork cleanup.
    - *Cons:* Still permits a temporary gap between `Closed Won` and `Accepted`; teams must remember to complete quotation acceptance before Finance can invoice.
  - **Option C — Strict two-step prerequisite:**
    - Block moving a Funnel to `Closed Won` unless a quotation on that Funnel is already `Accepted`.
    - *Pros:* Simple, strict enforcement with no invalid states.
    - *Cons:* Still involves two separate steps (accept quotation first, then advance Funnel) unless PO details are consolidated.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

### Decision 2 — When should quotations lock against edits or returning to draft?

- **Context / Pain Point:** Locking quotations as soon as a Funnel becomes `Closed Won` blocks legitimate admin cleanup (for example, fixing dates, line descriptions, or tax details, or accepting an approved quote after the deal was marked Won) even when nothing has been billed yet.
- **Current Behavior:** Historically, `Closed Won` blocked sending and returning quotations to Draft. Our immediate interim patch removes that `Closed Won` lock while awaiting this permanent rule.
- **Options:**
  - **Option A (Recommended) — Lock by financial commitment, not by Funnel stage:**
    - Allow quotation revisions, sending, returning to Draft, and updating until real **financial commitment** begins (once any Payment Milestone on the quotation is `Invoiced`, a Sales Order is submitted/linked, or a finance document is issued).
    - *Pros:* Protects accounting integrity where money/invoices exist while removing unnecessary friction before billing begins.
    - *Cons:* Means a `Closed Won` quotation remains editable (via Return to Draft + re-approval, or revision) until Finance/Admin initiates billing.
  - **Option B — Lock immediately at `Closed Won`:**
    - Freeze all quotation status changes the moment the Funnel hits `Closed Won`; any subsequent correction requires reopening the Funnel or requesting an Admin override.
    - *Pros:* Strict commercial freeze once Sales marks a deal Won.
    - *Cons:* Causes operational bottlenecks when POs arrive late or minor quotation details need correction before first billing.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

### Decision 3 — Quotations past their `Valid Until` date (lapsed quotes)

- **Context / Pain Point:** In B2B and enterprise deals, customer POs frequently arrive after a quotation's `Valid Until` date has passed — and historical data backfill almost always involves past dates. Hard-blocking lapsed quotations forces users to either fake validity dates or void and recreate previously approved quotations.
- **Current Behavior:** Under the immediate interim patch, past `Valid Until` dates no longer hard-block sending or accepting quotations; `Record acceptance` also allows lapsed dates with a mandatory explanation note.
- **Options:**
  - **Option A (Recommended) — Allow with clear warning and audit record:**
    - Allow sending and accepting quotations past their `Valid Until` date, display a clear visual notice (*"Validity date has passed"*), and record the lapsed status in the audit log (and acceptance note where applicable).
    - *Pros:* Reflects real-world enterprise procurement cycles without unnecessary rework or fake dates.
    - *Cons:* Does not enforce pricing/validity expiration automatically unless reviewed by a manager/approver.
  - **Option B — Role-based exception:**
    - Block regular Sales users from accepting/sending lapsed quotations, while allowing Managers or Sales Admin to proceed with a mandatory justification note.
    - *Pros:* Keeps validity discipline for frontline reps while giving Admin/Managers an escape hatch for genuine late POs.
    - *Cons:* Adds a handoff step to Manager/Admin whenever a customer signs after the validity date.
  - **Option C — Hard block:**
    - Strictly forbid sending or accepting any quotation past its `Valid Until` date; users must create a new revision with a fresh date and go through approval again.
    - *Pros:* Strictest price/validity governance.
    - *Cons:* High friction for late POs and historical entries.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

### Decision 4 — Should `Primary` quotation stay locked to the `Accepted` quotation?

- **Context / Pain Point:** Right now, switching which quotation is `Primary` has no status guard. Any user who can update quotations can switch `Primary` **away from an already Accepted (even Invoiced) quotation** onto a `Draft`, `Rejected`, `Expired`, or `Void` quotation. When that happens, the Funnel's reported deal value and products update to the new Primary quote, while Payment Milestones and invoices still belong to the `Accepted` quote — causing Funnel reports and Finance billing to disagree.
- **Current Behavior:** `Primary` can be switched freely at any time regardless of quotation status or acceptance.
- **Options:**
  - **Option A (Recommended) — Lock `Primary` to the `Accepted` quotation (and exclude dead quotes):**
    - Once a Funnel has an `Accepted` quotation, `Primary` cannot be switched to another quotation unless an authorized Owner/Admin runs **Undo acceptance** first (only allowed before invoicing). Additionally, `Rejected`, `Expired`, and `Void` quotations can never be selected as `Primary`.
    - *Pros:* Guarantees Funnel revenue reports, product summaries, and Finance invoicing always point to the exact same winning quotation.
    - *Cons:* Changing which quote represents a deal after acceptance requires an explicit **Undo acceptance** step (before invoicing).
  - **Option B — Keep `Primary` freely switchable:**
    - Allow users to point `Primary` to any quotation on the Funnel even if another quotation is `Accepted`.
    - *Pros:* None for accounting accuracy; only preserves legacy flexibility.
    - *Cons:* Creates silent mismatches between reported Funnel value and invoiced amounts.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

### Decision 5 — Consistency between `Accept` and `Record acceptance` (and approval bypass)

- **Context / Pain Point:** Today there are two different ways to mark a quotation `Accepted`, and they obey different business rules:
  1. Standard **`Accept`** (on a `Sent` quotation) currently does **not** check if the Funnel is `Closed Lost` or `On Hold`, and does **not** automatically move uninvoiced payment milestones onto the newly accepted quotation.
  2. **`Record acceptance`** (available to Owner / Admin / Sales Admin) blocks `Closed Lost`/`On Hold` and relinks eligible milestones, **but** it allows jumping directly from `Draft` straight to `Accepted` — bypassing internal quotation approval and bypassing the step that freezes tax rates/totals.
- **Current Behavior:** Two inconsistent acceptance paths with different Funnel-status checks, milestone relinking, and approval/tax-snapshot rules.
- **Options:**
  - **Option A (Recommended) — Unify all guardrails, and decide explicitly on Admin Draft bypass:**
    - Make both `Accept` and `Record acceptance` share the same core rules: always block `Closed Lost` and `On Hold` Funnels, always freeze tax rate & totals on acceptance, and always handle milestone relinking consistently. Decide whether `Record acceptance` should still allow Admin/Sales Admin to accept a `Draft` quote (for urgent/historical backfill) or require at least `Approved` status.
    - *Pros:* Predictable behavior regardless of which button is clicked; prevents tax/total drift and stranded milestones.
    - *Cons:* If Draft bypass is kept for Admin, management must trust Admin discretion with the mandatory note/attachment trail.
  - **Option B — No approval bypass on either path:**
    - Unify all guardrails **and** require every quotation (including `Record acceptance`) to go through internal approval first (must be `Approved` or `Sent` before acceptance).
    - *Pros:* Enforces internal commercial sign-off on 100% of accepted deals.
    - *Cons:* Slows down backfilling older deals where customer POs already exist on paper.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________` *(Please also note whether Admin `Record acceptance` may accept a `Draft` quote or must require `Approved`/`Sent`.)*
> - **Notes:** `___________________________________________________________________`

---

### Decision 6 — When should the 100% Payment Milestone / Billing Schedule be required?

- **Context / Pain Point:** Advancing a Funnel to stage **`4a`** (before the customer has formally accepted a quotation) currently requires a 100%-allocated billing schedule tied to the primary quotation's individual line items. If the customer negotiates changes and a revised quotation (v2) is created and accepted, the pre-built schedule often cannot auto-transfer cleanly when line items or amounts change, forcing Sales/Admin to re-plan milestones manually. Furthermore, pre-acceptance draft schedules already show up alongside confirmed schedules in the Payment Milestones module.
- **Current Behavior:** Entering `4a` requires a full 100% line-item-allocated billing schedule on the primary quotation (even if still `Draft`), and revision changes often require manual re-planning.
- **Options:**
  - **Option A (Recommended) — Keep `4a` planning, separate Forecast vs. Confirmed views, and improve revision carryover:**
    - Keep the `4a` billing schedule for revenue forecasting, clearly separate *"Forecast / Planned (Pre-Acceptance)"* schedules from *"Confirmed / Ready to Invoice"* milestones in the Payment Milestones module, and improve automatic schedule carryover when a revised quotation is accepted.
    - *Pros:* Finance keeps monthly cash-flow visibility from `4a` onward without cluttering actionable invoicing queues or losing work on small revisions.
    - *Cons:* Minor UX/carryover work needed to make quote revisions smoother.
  - **Option B — Move the 100% line-item billing schedule gate to `Closed Won` / `Quotation Accepted`:**
    - At `4a`, require only a high-level Expected Invoice Month/Year forecast on the Funnel; require the detailed 100% line-item Payment Milestone schedule only once the deal is `Closed Won` or a quotation is `Accepted`.
    - *Pros:* Zero wasted milestone setup before customer commitment; no draft-quote schedules polluting Payment Milestones.
    - *Cons:* Finance loses multi-instalment forecast detail while deals sit in `4a`.
  - **Option C — Keep current `4a` hard gate as-is:**
    - No change; accept that quote revisions after `4a` require manual billing-schedule re-planning.
    - *Pros:* No implementation effort.
    - *Cons:* Continued manual rework whenever quotes change between `4a` and PO.

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

### Decision 7 — Post-win changes: Variation Orders (VOs), Add-ons, and Split POs

- **Context / Pain Point:** Enforcing **1 Accepted quotation per Funnel** gives clean 1-to-1 tracking between a Funnel, its winning quotation, its billing schedule, and its revenue. However, once a Funnel has started invoicing, the existing accepted quotation cannot be undone or replaced — and right now the CRM gives users no clear workflow or guidance when a customer issues a Variation Order (VO), an add-on scope, or a second PO on the same project.
- **Current Behavior:** Strictly 1 Accepted quotation per Funnel, blocked from undo once invoiced, with no dedicated VO/add-on prompt or shortcut.
- **Options:**
  - **Option A (Recommended) — Keep 1 Accepted quotation = 1 Funnel, and formalize a "Variation Order / Add-on Funnel" workflow:**
    - Keep the rule that **1 Funnel = 1 awarded contract/PO (= 1 Accepted quotation)**. When additional scope or a follow-on PO comes in for the same deal/project, create a **new Funnel under the same Opportunity** (and allow selecting the existing **Project Code** when it belongs to the same delivery project), supported by clear UI guidance and an *"Add VO / Add-on Funnel"* shortcut.
    - *Pros:* Clean audit trail per PO/award; preserves locked historical invoices cleanly; naturally supports separate stages, dates, and margins for each VO.
    - *Cons:* Team members need to follow the convention of opening a child Funnel per VO/PO instead of attaching multiple accepted quotes to one Funnel.
  - **Option B — Allow multiple Accepted quotations on a single Funnel:**
    - Redesign Funnels so one Funnel can accumulate multiple Accepted quotations over time.
    - *Pros:* Everything sits on one Funnel record.
    - *Cons:* Significant complexity across Funnel total calculation, Project linking, billing schedules, and reporting (`Closed Won` dates/amounts become ambiguous).

> **Stakeholder Decision**
> - **Chosen Option:** `_______________`
> - **Notes:** `___________________________________________________________________`

---

## 4. Quick Decision Summary & Sign-Off Table

| # | Topic | Agreed Decision (2026-12-02) | Linear Issue |
| :-: | :--- | :--- | :--- |
| **1** | `Closed Won` vs `Quotation Accepted` | **Option A** — Rename `Accepted` → `Won` (`Draft → Pending Approval → Approved → Sent → Won`). Marking `Won` triggers Proof of Purchase upload → Funnel `Closed Won` → SO request. | [JIE-113](https://linear.app/jienweng/issue/JIE-113/quotation-won-flow-proof-of-purchase-funnel-closed-won-so-request) |
| **2** | Quotation edit / Draft lock rule | `Sent` quotations locked from editing for Sales; **Sales Admin & Admin can freely edit**; **Sales Admin** needs no quotation approval. | [JIE-114](https://linear.app/jienweng/issue/JIE-114/quotation-role-rules-sales-adminadmin-free-edit-and-no-approval-role) |
| **3** | Lapsed (`Valid Until` past) quotations | **Role-based** — **Option A** (allow with warning) for Sales Admin & Admin; **Option B** (block) for Salespersons. | [JIE-114](https://linear.app/jienweng/issue/JIE-114/quotation-role-rules-sales-adminadmin-free-edit-and-no-approval-role) |
| **4** | Locking `Primary` to `Accepted` / `Won` | **Option B** — Keep `Primary` switchable. | [JIE-113](https://linear.app/jienweng/issue/JIE-113/quotation-won-flow-proof-of-purchase-funnel-closed-won-so-request) |
| **5** | Admin `Record acceptance` / `Won` on Draft | **Option A** — Sales Admin skips the internal approval process. | [JIE-114](https://linear.app/jienweng/issue/JIE-114/quotation-role-rules-sales-adminadmin-free-edit-and-no-approval-role) |
| **6** | Timing of 100% Billing Schedule | **Option A** — Keep at Stage `4a`, separate **Planned** vs **Ready to Invoice** milestones. | [JIE-115](https://linear.app/jienweng/issue/JIE-115/payment-milestones-separate-planned-vs-ready-to-invoice-4a-and-disable) |
| **7** | Variation Orders / Add-on POs | **Option A** — Keep 1 Won Quote = 1 Funnel; VO / extra PO opens a new Funnel under the same Opportunity (reusing Project Code). | [JIE-113](https://linear.app/jienweng/issue/JIE-113/quotation-won-flow-proof-of-purchase-funnel-closed-won-so-request) |
| **8** | Account types (additional) | Account can be **Reseller + Client** or **Reseller + Prospect**; **Client** and **Prospect** cannot exist simultaneously. | [JIE-116](https://linear.app/jienweng/issue/JIE-116/accounts-allow-reseller-client-or-reseller-prospect-client-and) |
| **9** | Payment Milestone voiding (additional) | **Disable voiding** on Payment Milestones. | [JIE-115](https://linear.app/jienweng/issue/JIE-115/payment-milestones-separate-planned-vs-ready-to-invoice-4a-and-disable) |
| **10** | Quote Line Items reordering | Add reorder controls (drag / up-down) on Quote Line Items. | [JIE-112](https://linear.app/jienweng/issue/JIE-112/allow-reordering-quote-line-items-in-quotation-forms) |
