---
description: Qualify a customer need and keep each sales pursuit at the right stage.
icon: filter
---

# Opportunities and sales funnel

Testing the November 2026 local preview? Follow the updated workflow here. [Local preview guide to approvals and numbering](local-preview-approvals-and-numbering.md)

Qualify a customer need and keep each sales pursuit at the right stage.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#opportunity).

## On this page

* [Record PPVVC](#the-ppvvc-qualification-framework)
* [Fields and gates by stage](#fields-and-gates-by-stage)
* [Park or reopen with KIV](#kiv-keep-in-view)
* [Understand stages](#funnel-stages-and-lifecycle)
* [Change a stage](#stage-advancement-and-rollback-rules)
* [Find Contract information](#contract-information)
* [Find Project codes](#project-codes-across-sales-records)

---

## Filter funnels by expected close year

On **Funnel**, use **Expected close year** to select one or more calendar years. The same filter applies to both **Board** and **List** views, including stage counts and amount totals. It combines with Account, Opportunity, Account owner, Stage, Status and search filters.

Year options come from Expected Close Dates on the records you can access. Selecting 2026 includes dates from 1 January through 31 December 2026. Funnels with no Expected Close Date are excluded while a year is selected; clear the filter to include them again. This filter uses **Expected Close Date**, rather than project year or creation date.

In List view, you can also click the **Expected close date** header, choose a year condition, enter a year and apply it. Column-header filters support nested AND/OR groups and are saved with Views.

The redundant Funnel selector has been removed from the Funnel page. Use search to find a specific funnel by its name. Funnel search matches only the funnel name; account names, opportunity names, owners and other columns are not searched. Relation filter search inputs narrow their own available options.

## The Opportunity Model

In Q-App, sales pursuits are managed through a structured two-tier structure:

* **Opportunity Container**: The top-level commercial record holding overall customer relationship context, PPVVC qualification, and target budget.
* **Funnel Deal**: The active sales pursuit tracking the exact deal stage, line items, quotations, and closing timeline.

### Opportunity Codes
Every Opportunity is assigned a system-generated, immutable identifier:
`ORGCODEOPP-YYYY-NNNN`
*(Example: `QDTOPP-2026-0015`)*

This code remains constant throughout the deal lifecycle and links the related quotations and commercial records together.

---

## The PPVVC Qualification Framework

To ensure consistent sales rigor, every Opportunity includes a dedicated **PPVVC** qualification panel:

| Pillar | Focus | What to Document |
| :--- | :--- | :--- |
| **Power Sponsor** | Authority & Budget | Who is the economic buyer with signature authority? Is this person actively supporting your proposal? |
| **Pain** | Business Problem | What specific business problem, bottleneck, or financial loss is the customer experiencing? |
| **Vision** | Agreed Solution | What solution design or strategic capability has been agreed upon with the customer? |
| **Value** | Quantifiable ROI | What is the measurable financial return, cost savings, or operational efficiency for the client? |
| **Control** | Process Governance | What influence do you have over their RFP timeline, decision criteria, and procurement approval milestones? |

{% hint style="info" %}
PPVVC is shared opportunity context. A completion badge is not proof that every stage requirement is satisfied: Power Sponsor contact and budget are separate saved fields, and operational fields belong to the funnel.
{% endhint %}

---

## Create a new Funnel

Choose **New Funnel** on the Funnel page, or **New funnel** on an Account or Opportunity, fill in the form and choose **Submit Funnel**. A new Funnel always starts at the first open stage, **0e**.

* **Sales with a reporting manager:** the Funnel is not created yet. It appears as a **New Funnel** request in your manager's **Approvals → Needs my review**, and you can follow it in **My requests**. The manager approves it or rejects it with a reason. You can **Cancel request** while it is pending.
* **Managers with Approve stage advances and no manager above them:** the Funnel is created immediately.

A Funnel created through Lead conversion does not need this separate request; the conversion approval covers it.

## Funnel Stages and Lifecycle

Deals progress through standard stages:

```mermaid
flowchart TD
    S0["0e: Identified"] --> S1["1d: Qualified"]
    S1 --> S2["2c: Proposal"]
    S2 --> S3["3b: Negotiation"]
    S3 --> S4["4a: Commit"]
    S4 --> CW["Closed Won (Terminal)"]
    O["Any open stage"] --> CL["Closed Lost (Terminal)"]
    O --> K["KIV: Parked"]
    K -. "Reopen: manager approval" .-> O
```

**Read the diagram:** the arrows show a typical progression. Available targets and required fields are shown in the stage-change dialog; the workflow does not require every deal to move one stage at a time.

Sales-stage badges show **0e, 1d, 2c, 3b, 4a**, or **Won/Lost/KIV**. Hover for the full stage name and probability.

### Stage Definitions

* **`0e` Identified**: Initial scoping after lead conversion or new pursuit creation.
* **`1d` Qualified**: Active stakeholder discussions and requirement gathering.
* **`2c` Proposal**: Technical and commercial feasibility assessment; drafting architecture.
* **`3b` Negotiation**: Formal proposal and quotation submitted to the client.
* **`4a` Commit**: The pursuit is near commitment. Confirm the customer decision and quotation details before recording the outcome.
* **Closed Won** *(Terminal)*:
   * Contract executed and deal won.
   * **Payment milestones**: Closing Won does not create a schedule or change milestone status. Explicit setup requires a Won quotation and an eligible stage. **Mark as Won** on the quotation moves the Funnel here; choosing Closed Won on a Funnel whose Primary quotation is not Won opens Mark as Won.
   * Locks the stage from further changes.
* **Closed Lost** *(Terminal)*:
   * Prospect decided against the purchase or chose a competitor.
   * Requires written **Lost reason (close remarks)**. Complete any other fields requested by your organization.

## Fields and gates by stage

**Fill the fields while working in the stage shown below.** In the current detail-page workflow, moving forward checks all stages earlier than the target, including the stage you are leaving. For example, entering **1d** checks **0e**; entering **2c** checks **0e + 1d**. Skipping directly from 0e to 4a checks 0e, 1d, 2c, and 3b. The target stage's own fields are collected while you work there and checked on the next forward move.

The table shows the standard database-seeded configuration. Administrators can change it; the saved configuration and stage-change dialog are authoritative for your organization.

| Working stage | Qualification to fill | Other saved fields | When the standard fields block a forward move |
| --- | --- | --- | --- |
| **0e — Identified** | **Vision**: agreed direction or desired outcome. | Opportunity **Estimated Close Date**. | Before entering 1d or a later open stage. |
| **1d — Qualified** | **Pain (Objective)**: customer problem and impact. | Opportunity **Estimated Budget** greater than zero, and **Estimated Close Date**. | Before entering 2c or a later open stage. |
| **2c — Proposal** | **Value**: measurable benefit and assumptions. | Funnel **Procurement Process Stage**. | Before entering 3b or a later open stage. |
| **3b — Negotiation** | **Power Sponsor Contact** selected from the account's contacts, and **Power Sponsor Budget Limit** greater than zero. | Funnel **Procurement Process Stage** and both **Expected Invoice Month/Year**. | Before entering 4a. These operational requirements also carry forward to Won. |
| **4a — Commit** | Review all qualification notes, including Control. | Funnel **Negotiation Done?** checked, **Negotiation Date**, **Project / License Year**, and both **Expected Invoice Month/Year**. | Before entering Closed Won. |
| **Closed Won** | The standard Won shortcut omits Vision, Pain, Value, and Power Sponsor preset gates. It still requires **Opportunity Owner Contact**. | Record **Award Date**, **Purchase Order Number**, and **Contract** as outcome information. Earlier-stage operational requirements still apply. | Won is terminal. The current workflow does not enforce the Won stage's own fields before entry; do not treat them as guaranteed by stage approval. |
| **Closed Lost** | No standard PPVVC gate. | Written **Lost reason (close remarks)**. | Reason is required before closing; earlier open-stage field gates are skipped. |
| **KIV — Keep In View** | Preserve the qualification gathered so far. | Written **KIV reason (close remarks)**. | Reason is required before parking; earlier open-stage field gates are skipped. |

**Won outcome fields:** Award Date, Purchase Order Number and Contract are configured on Won itself in the standard seed. Because forward validation checks only earlier stages and Won is terminal, those Won fields are not required to enter Won. A manager's stage approval therefore does not confirm that these fields have been filled. Record and review them separately.

**Control** describes your understanding of the buying process. It has no required stage in the standard seeded configuration. Your administrator can add it as a required field. A quotation, primary contact, funnel estimate, and other preset or custom fields can also be required by a customized configuration; a quotation is not a universal standard gate.

**Where to fill the fields:** use the opportunity's qualification/analysis fields for PPVVC, sponsor contact/budget, Opportunity Owner Contact, estimated budget, and estimated close date. Use the funnel detail's stage field sections for procurement, negotiation, invoice month/year, and outcome information. Opportunity **Estimated Close Date** and funnel **Expected close date** are different fields; filling one does not necessarily satisfy a requirement for the other. **Opportunity Owner Contact** is a customer stakeholder, not your internal salesperson or the Owner role.

{% hint style="warning" %}
**Current differences between workflows:** the Kanban board skips the Vision, Pain, Value, and Power Sponsor preset checks. It still checks other required fields and approval permissions, and like the Won shortcut it always requires **Opportunity Owner Contact**. A queued approval rechecks current saved information and does not preserve that board shortcut, so a board request can later be closed as obsolete for missing qualification. An eligible direct Board move can succeed with that shortcut, while the same move submitted for approval can later fail revalidation. Use the detail-page workflow and complete saved fields for a consistent review.
{% endhint %}

### Change a stage with the detail-page workflow

{% stepper %}
{% step %}

#### Choose the target

Open the funnel's stage-change dialog and select the actual target. Read the checklist for the stages before that target.

{% endstep %}
{% step %}

#### Save the required information

Complete and save the listed opportunity and funnel fields. Budget gates require a positive amount; a required checkbox must be checked. Refresh the saved record if the checklist disagrees with an inline completion badge.

{% endstep %}
{% step %}

#### Submit or move directly

You need **Advance stages** permission and access to the record. Approval depends on the direction of the move and the **4a (Commit)** boundary:

| Move | Approval |
|---|---|
| Forward between open stages below 4a (for example 0e → 2c) | None. The stage changes immediately and your reporting manager sees it under **Approvals → Recent Funnel stage changes**. |
| From below 4a into 4a, past 4a, or to Won | Reporting-manager approval. Select or generate the Project Code and complete the billing schedule first. |
| From 4a to Won | None, once the closing fields are complete. |
| Back to an earlier open stage, including reopening KIV | Reporting-manager approval. |
| To Lost or KIV | None. A written reason is required. |

A member with **Approve stage advances**, an active reporting profile and no superior moves directly where approval would otherwise apply. Superadmins also move directly. Managers with a superior still request approval. Direct movement does not waive field gates. The per-stage **Requires approval to enter** setting has been removed from **Settings → Taxonomy → Funnel Stages**; this rule is fixed and cannot be changed per stage.

{% endstep %}
{% step %}

#### Verify the outcome

A pending request leaves the current stage unchanged. Check **Sales → Approvals → My requests** and verify the resulting funnel stage after the reviewer decides. Approval rechecks saved fields and the original transition; changed data can make the request obsolete.

{% endstep %}
{% endstepper %}

## KIV — Keep In View

Use KIV for an open pursuit that needs later follow-up. Choose KIV and enter a meaningful reason; the move does not need approval. KIV records an **on-hold** outcome, not a lost or won deal. Plan the follow-up with your team; parking does not guarantee an automatic reminder.

Reopening KIV to an open stage skips forward field gates and needs reporting-manager approval. A user with **Advance stages**, **Approve stage advances** and no reporting manager above them can reopen directly. Managers with a superior submit an approval request.

{% hint style="warning" %}
A queued KIV-to-open approval now applies the reopen when the original transition remains current. If the funnel changes while approval is pending, the request can become obsolete. Direct moves cancel older pending requests so they do not remain actionable.
{% endhint %}

---

## Stage Advancement and Rollback Rules

* **Advancing Forward**: Advancing to a higher stage checks the saved fields configured on earlier stages. Entering or passing 4a from an earlier stage, or jumping to Won, needs reporting-manager approval.
* **Rolling Backward**: Moving to an earlier open stage, including reopening a KIV deal, skips forward-entry gates and needs reporting-manager approval. The Funnel stays at its current stage until the manager decides.
* **Terminal Stages**: Once an opportunity is marked **Closed Won** or **Closed Lost**, it cannot be moved to any other stage.

---

## Contract information

Open a Funnel and select **Closed Won** on its stage path to inspect that stage's configured fields. In the standard configuration, **Contract** is a free-text outcome field beside Award Date and Purchase Order Number. It is a note/reference, not a separate contract document or approval. Stage field visibility follows the organization's configured requirements. Viewing a stage on the path does not move the Funnel to that stage.

There is currently no central Contract directory or visible multi-year Contract tab in this rollout. Use the Funnel's **Documents** tab for supporting files where your permissions allow. The Contract field does not create a delivery Project or allocate a project code.

## Project codes across sales records

**Project Codes** is a core CRM page in the **Sales** navigation. It works even when the optional **Projects** module is disabled. Search the directory by all or part of a code, or use global search and choose a result in **Project Codes**. The directory uses the same search, sorting, column controls and 25/50/100-row page sizes as other CRM lists. The Funnel page's search continues to match funnel names only.

Click a code in the directory, a Funnel, Opportunity, Quotation, Account or Contact to open its central page. The page groups accessible funnels using that exact code and labels **Primary**, **Cross-deal** and **CRM** relationships separately. It also links to accessible Opportunities, Quotations, end-user and bill-to Accounts, and explicitly linked Contacts. Delivery Projects appear when the Projects module is enabled and you can view them. The central page uses the same highlights, Related quick links and tabbed tables as Opportunity details. Funnel rows include their stage, estimated amount, expected close date, account, Opportunity and owner where accessible; quotation tables show status and amount. Funnel results are paginated; related-record lists use the full accessible code relationship, independently of the current funnel page.

### Visible as soon as assigned

Assigned codes are visible immediately for accessible open or Closed Won Funnels, including before 4a. Closed Lost, KIV and void records do not contribute active codes. A code shared with another active Funnel remains available through that Funnel.

Moving a Funnel back to an earlier open stage keeps its assigned code visible. This does not generate a code automatically; code assignment is still required before advancing to 4a or Won. Viewing a code never grants access to another user's records: sales representatives see their own records, and managers see their permitted team scope.

Salesforce `Opportunity.Project_Code__c` maps to the funnel's **Project code**; `Project_Code_For_Cross_Deal__c` is preserved separately in storage. Sales lists and related tabs show one main **Project code**, with a clickable **Cross-deal reference** beneath it only when it differs. The separate reference column is hidden by default, remains available under Columns, and retains its filters and saved layout choices. Historical text and punctuation are preserved. The generated Opportunity **CRM project code** remains a separate internal identifier, assigned through the explicit new/existing code choice before entry to 4A or Won, without creating a delivery Project. It is not shown as an additional code in the normal Funnel or Account/Contact display; the Funnel board, table, CSV export and detail page use it as the main code when an original code is absent and the parent Opportunity is accessible. Project-code filtering and sorting on the Funnel list use that same displayed value. Multiple distinct child-funnel codes are not collapsed into one parent code.

When Projects is enabled, creating or relinking a delivery Project to a funnel requires the source funnel to be at 4A or Won. A coded source reuses its code. An accessible existing delivery Project with that code and account is reused; conflicting links are rejected. If an eligible uncoded funnel creates a delivery Project, its chosen code is saved back to the funnel. Enabling Projects alone does not create any Project records.

## Continue

* [Quotations & revisions](05-quotations-and-revisions.md)
* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)


## Void a funnel or Opportunity

Open the record's **More record actions** menu and choose **Void…**. Funnels can be requested at any stage, including Closed Won; a duplicate replacement record is no longer required. Enter a reason after reviewing the impact, then submit. Nothing is changed at submission.

Track the request in **Approvals → My requests**. A reviewer with **Review record void requests (Manager / Sales Admin)** and current access to the record reviews it under **Needs my review** (filter **Record voids**). The standard Manager and Sales Admin roles hold this permission. Nobody may decide their own request. A rejection requires a reason. The request, reviewer, decision and captured impact stay in history.

Resolve downstream records first. A funnel with live quotations, projects, milestones, contracts, contract years, costs or intercompany relationships cannot be voided yet. An Opportunity with live funnels is also blocked. Each downstream record has its own reviewed Void request; an upstream approval does not silently cancel delivery or financial records. **Refresh impact** before approving after dependencies change.

On approval, the funnel is archived, pending stage approvals are cancelled and its parent Opportunity totals are recalculated. Original stage, Won/Lost history, codes and amounts remain stored. This is a correction, not a move to Closed Lost or a financial refund. See [Void records and linked-record rules](07-void-records.md) for the complete module policy.

Earlier duplicate-specific requests remain under **Earlier funnel voids** with their original retained-funnel rules. New requests use the universal flow.

## Reading deal values and related records

The Funnel board and list show **Deal value (excl. tax)**. A manual estimate takes precedence; otherwise the stored quoted value is used. Each row identifies **Estimated**, its source quotation, or **Stored deal value** for older records without a primary quotation. Stage totals cover all matching deals and remain separated by currency. The parent Opportunity **Child estimate total** sums manual child estimates by currency across all non-deleted stages; it is not invoiced or received money. Missing budgets/estimates display **Not set**, while explicit zero remains zero.

**End customer**, **Parent Opportunity**, **Account owner**, **Opportunity owner** and **Salesperson / Funnel owner** describe different relationships. Accessible related names open their records; unavailable destinations keep readable labels. Creating a quotation or Project from an Account requires an explicit Funnel selection. Contact related panels explain whether the person is the primary contact. Record tabs can be shared/bookmarked; unavailable tabs fall back to a valid panel.

Forecast own rows use the manual estimate multiplied by stage probability; inbound partner rows use their allocated deal basis. **Our weighted share** is a commercial allocation, not cash received or an accounting revenue-recognition event.


### Commit setup and shared project codes

Before moving to **4a** (or skipping forward into Won), choose **Generate new project code** or **Select existing project code**. **Select existing** lists only codes already used by Funnels under the same Account, and record access still applies. Multiple Funnels of that Account can share a code. Use the pencil beside Project code on the Funnel to switch to another code under the same Account or, for Sales Admin, Owner and Admin, to type a code on the **Enter code** tab at any stage. Typed codes are saved in upper case and must not already exist. This changes that Funnel’s link, not sibling Funnels or historical document identifiers.

Project Nature must be configured and Account Code assigned. Every payment schedule row needs an expected invoice month and year. Prepare the plan on the primary quotation’s **Payment milestones** tab or in the stage dialog. The server rechecks these requirements during approval; dragging cards cannot bypass them. Funnel **Payment Milestones** also shows prepared schedules before 4a. Quoted amounts explicitly exclude tax.


### Sharing or amending a Project Code

Open a Funnel and choose the pencil (**Edit project code**) beside Project code. In **Select existing**, search for a Project Code; select the same code on another Funnel to group them. Choose **Generate new** (or **Enter code**, where permitted) to change this Funnel's assignment, then **Save project code**.

**Rename shared Project Code** is a separate action on the Project Code detail and within the Funnel code editor. Only Admin/Owner and Superadmin may rename a shared Project Code. Sales Admin may enter a Funnel's code (**Enter Funnel Project Codes manually (Sales Admin)**) but cannot rename shared codes; sales roles can do neither. Shared rename also requires opportunity-update and manage-all-records permissions, previews the affected Funnels and parent Opportunities, and renames their active references together. It cannot merge into another existing code. Existing documents retain their recorded identifiers. Primary assignment and historical parent/cross-deal references remain distinct relationships.

The Opportunity summary shows every distinct accessible child Funnel Project Code as a clickable link. Multiple Funnels sharing one code show that code once.
