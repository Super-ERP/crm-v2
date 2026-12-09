---
description: Prepare an offer, get approval, and manage customer changes.
icon: file-lines
---

# Quotations and revisions

Testing the November 2026 local preview? Follow the updated workflow here. [Local preview guide to approvals and numbering](local-preview-approvals-and-numbering.md)

Prepare an offer, get approval, and manage customer changes.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#quotation).

## On this page

* [Create a quote](#creating-a-quotation)
* [Check approval status](#the-quotation-lifecycle)
* [Actions by status](#actions-by-status)
* [Create a revision](#managing-revisions)
* [Print a PDF](#exporting-client-pdfs)

---

## What is a Quotation?

A **Quotation** is the formal commercial and legal proposal presented to the customer. It contains itemized pricing, tax breakdowns, delivery schedules, and payment terms.

---

## Creating a Quotation

{% stepper %}
{% step %}

#### Start a quotation

Open the target deal in **Sales → Funnel** and click **New quotation** (or navigate to **Sales → Quotations** and click **New quotation**).

{% endstep %}
{% step %}

#### Check linked records

Choose the Funnel when starting from the Quotations list. Its customer records are linked, and its currency supplies the default. Review the supported quotation currency before pricing.

{% endstep %}
{% endstepper %}

### Bill To when quoting through a reseller

Keep the Opportunity and Funnel under the **end user**. In the quotation, select the company that receives and pays the quotation in **Bill To**, then choose an **Attention** contact from either that company or the funnel customer. Each contact shows their company name. For example, Bill To can be PSMB while Attention is the Dell customer contact; the PDF shows PSMB’s billing details and the selected Dell contact.

For example, when Uniti sells to MCMC, keep the Funnel under **MCMC**, select **Uniti Office** as Bill To, and select Uniti's contact. Quandatics bills Uniti; Uniti bills MCMC. Different quotations in the same Funnel may be addressed to different resellers, so you do not need a separate Funnel for every reseller quote.

The Bill To picker includes accounts you can access and shared reseller accounts in your current entity. Selecting a reseller does not transfer the Funnel or expose another salesperson's deals. For a direct sale, keep **End-user account (same as funnel)**.

Saving a new quotation or its Draft captures the billing company, address, phone and selected contact. Issued quotations use that saved snapshot in the PDF. To correct an issued quotation, follow the available return-to-Draft or revision workflow. Duplicating or revising a quotation copies its billing snapshot into the new Draft for review.

For five resellers pursuing the same end-user deal, keep one Funnel and prepare a quotation for each reseller. Select Bill To first; changing it clears the old Attention choice and loads contacts from the new Bill To company and the funnel customer. Shared reseller access is limited to the current entity.

**Address check:** there is no separate quotation-address field. Correct the selected Bill To account address before saving the Draft, then check Preview. A blank address is not automatically filled from another company or from the end user. Issued quotations retain their billing snapshot; use the appropriate Draft or revision workflow for corrections.

### Check defaults before sending

Review payment terms, delivery notes, the recipient contact, currency, and tax before submitting the quote. Defaults help you prepare a draft; do not assume that every default becomes immutable at creation.

{% hint style="info" %}
**Sending freezes the tax snapshot.** Draft labels can use the selected tax setting. When the quotation is sent, the applicable rate is captured so the sent quote no longer tracks later tax-setting changes.
{% endhint %}

---

## Adding Line Items and Product Pricing

{% stepper %}
{% step %}

#### Add a line item

In the **Quote Line Items** section, click **Add line**.

{% endstep %}
{% step %}

#### Choose a catalog product

**Select from Product Catalog**:

* Choose a product by name. Selection fills its description, standard unit price and unit of measure. Review price and currency; selection does not apply an exchange rate.

{% endstep %}
{% step %}

#### Add custom items if needed

**Custom Line Items**:

* You can manually type custom service descriptions, deliverable milestones, or bespoke project scopes.

{% endstep %}
{% step %}

#### Review pricing

**Configure Pricing**:

* **Quantity**: Number of units/days/hours.
* **Unit Price**: Base price per unit in the quotation currency.
* **Discount**: Optional amount in quotation currency. A header discount is also available.
* **Tax Rate**: Applies tenant tax setting (e.g., 0% Exempt, 6%, 8% SST).

{% endstep %}
{% step %}

#### Check the totals

The system computes subtotal, total discount, tax amount, and final total in real time.

{% endstep %}
{% endstepper %}

---

## Document Templates

The preview resolves the template from account and organization configuration, with a default fallback. Built-in layouts include Default, QAR, CC, Quandatics Malaysia and Quandatics Academy. The quotation editor has no per-quote Standard/Academy selector. Ask your administrator to review the configured template if branding is wrong.

---

## The Quotation Lifecycle

```mermaid
flowchart TD
    D["Draft"] --> P["Pending approval"]
    D -->|"Eligible top manager approves directly"| A["Approved"]
    P -->|"Eligible reviewer approves"| A
    P -->|"Reject with reason or Recall"| D
    A -->|"Return to Draft"| D
    A -->|"Send"| S["Sent"]
    S -->|"Mark as Won"| C["Won"]
    S --> R["Rejected by customer"]
```

**Revision is a separate record:** an eligible historical quotation creates a new Draft copy. The original Sent or Won quote does not change back to Draft when you revise it.

### `Draft`
The sales rep selects **Edit** in the left quotation header to change Draft line items, notes and pricing. **Save changes** validates and saves the full form; **Cancel** restores its saved values. Workflow actions are unavailable while that draft is being edited.

### `Pending Approval`
A draft must be approved before it can be sent:

* Click **Submit for approval**, or **Approve quotation** when you have quotation-approval permission and no reporting manager above you. Direct approval moves Draft to Approved without a pending request.
* The quote is locked against further edits and reviewed on the quotation by the first active eligible manager in the submitter’s reporting line (the funnel owner is the fallback for legacy requests without submission audit data) with **Approve quotations** permission. Only that eligible manager may approve or reject it. The same quotation requests also appear in **Sales → Approvals**, alongside funnel-stage requests.
* To make changes before approval, use **Recall to Draft** with **Edit quotations** permission and access to the record. Recall clears the approval assignment and metadata, keeps the same quotation number, and allows editing and resubmitting. If approval has already completed, use **Return to Draft** instead.
* If the account owner changes while approval is pending, the quotation returns to Draft with an explanation. The new owner must resubmit it.

### `Approved`
The eligible reporting manager approves the queued quotation, or an eligible top manager approves their Draft directly. A member with send permission can then record sending it. To change an Approved quotation, use **Return to Draft**, then edit and resubmit. Approval is required again. Sending records the action; it does not send an email notification.

### `Sent`
Once delivered to the customer via email or formal meeting, use **Send** to record sending.

### `Won` or `Rejected`

* **Won**: The customer bought. Use **Mark as Won** on the quotation (see below). It records the Proof of Purchase and moves the Funnel to Closed Won in the same step.
* **Rejected**: The customer rejected the proposal.

### Mark as Won

**Mark as Won** replaces the former Accept and Record customer acceptance actions. Open the Sent quotation and choose **Mark as Won**. The dialog shows everything that would stop or surprise you before you press the button.

* **Date accepted** defaults to today. It cannot be in the future or before the quotation date.
* **Proof of Purchase (PO / LOA)** is required for salespeople. Sales Admin and Admin can tick "No Proof of Purchase available" and must then give a reason, which is kept in the audit log.
* **Project Nature** and **Project Code** appear in the dialog only when the Funnel is missing them. Generate or select the code there.
* **Blockers** disable the button and show the fix: a quotation past Valid until (salespeople create a revision or ask Sales Admin; Sales Admin and Admin see a warning and the lapse is audited), another quotation already Won on the Funnel (a variation order or extra PO needs a new Funnel with the same Opportunity and Project Code), a payment schedule that does not match this quotation's total (use **Adjust milestones**), or a Closed Won requirement you cannot fix inline such as the Account Code (use **Open Funnel**).
* **Info** lines tell you what happens automatically: milestones are re-linked to this quotation, a single 100% milestone is created if none exists, and a pending stage request on the Funnel is replaced.
* **Below 4a** the move skips 4a, so your manager must approve. Submitting sends a **Won request**. The quotation shows **Won — waiting for approval** and cannot be edited. When the manager approves, the quotation becomes Won and the Funnel Closed Won together. If the request is rejected or cancelled, the quotation status and Funnel stage do not change, but a Primary switch, a seeded 100% Planned milestone and any Project Nature or Code you entered stay; Sales Admin can switch Primary back or delete the Planned row.
* Choosing **Closed Won** on a Funnel whose Primary quotation is not Won opens Mark as Won for that quotation. A Funnel with no quotations moves to Closed Won as before.
* **Already Won, Funnel still open** (for example a Won quotation from before Mark as Won): **Mark as Won** on that quotation only closes the Funnel. The Won date and proof on record are kept and no new proof is asked for; the usual Closed Won checks still apply.
* **No milestones yet:** Mark as Won creates a single 100% Planned milestone for the month accepted. A Funnel that is already Closed Won, or a backfill, gets none.

**Undo Won** (Sales Admin and Admin, reason required) returns the quotation to its previous status and, if this Won closed the Funnel, reopens the Funnel at 4a. It is blocked while a Project is linked (archive or unlink it first) or a milestone is invoiced.

---

## Actions by status

In this guide, **live quotation** means a quotation that has not been deleted; it does not mean Sent or Won. An **eligible top manager** means an active member with the matching approval permission and no reporting manager above them, rather than a particular job title.

Each action also requires record access and its permission. **Edit quotations** allows editing Drafts, submitting them, recalling Pending Approval quotations, and returning Approved quotations to Draft. **Create quotations** allows duplicating live quotations and creating eligible revisions. **Approve quotations** is limited to the current eligible reviewer. **Send quotations** and **Mark quotations as Won** are separate permissions.

| Current status | Available lifecycle actions | Editing and revision |
| --- | --- | --- |
| Draft | Submit for approval, or direct approval by an eligible top manager. | Edit this record; no revision action. |
| Pending Approval | Eligible reviewer approves or rejects with a reason; an authorized editor can Recall to Draft. | Read-only until recalled or rejected to Draft. Edit and resubmit with the same number. No revision action for a live record. |
| Approved | Send, or Return to Draft. | Read-only until returned to Draft. Returning clears approval; resubmit after editing. No revision action for a live record. |
| Sent | Mark as Won, or record customer rejection. | Read-only; create a separate Draft revision with Create quotations permission. |
| Won or customer Rejected | No further lifecycle decision on this record; Sales Admin and Admin can Undo Won. | Read-only; an eligible revision starts a separate Draft. |
| Expired or Void | Expired records can request Void; already voided records are read-only. | Eligible historical states for a separate Draft revision. |

**Send checks:** the funnel must still be open and the quotation must not be past **Valid until**. If an Approved quotation has lapsed, return it to Draft, update its validity, and obtain approval again. **Send** records sending; deliver the document to the customer through your usual channel.

**Won checks:** a Sent quotation on an open (or already Closed Won) Funnel can be marked Won within its validity date; Sales Admin and Admin can also mark Draft, Approved and Expired quotations (backfill) and go past the validity date or skip the file with a reason. Only one live quotation per Funnel can be Won. Creating a revision of a Won quote does not replace it; to change a Won quotation, Sales Admin or Admin uses **Undo Won**, or a reviewed Void request after linked projects and milestones are resolved. A Won quotation cannot be returned directly to Draft. Do not treat a prepared revision as Won.

**Other actions:** **Set primary** is shown for any non-deleted, non-primary quotation with Edit quotations permission, including Draft, Pending Approval and Approved. Selecting it does not approve, send or change the quotation status. Existing rejected/expired/void value-exclusion rules still apply. It selects the quotation used for linked funnel values; it does not approve it. Removal now uses a reviewed **Void** request, including for Won quotations after dependencies are resolved. Void is separate from customer rejection and approval rejection.

**PDF checks:** Preview and exporting do not approve or send the quotation. Sending captures the tax rate and recomputes stored totals using the current tax configuration. The Send action reads the current tax rate and tax-inclusive setting, recalculates header and line totals, and stores that snapshot. It does not compare the recalculated figures with the approved figures or request fresh approval if they differ. For example, if the configured tax rate changes between approval and sending, the Sent quotation can have different tax and total amounts. Review the final PDF's tax and totals before sharing.

See [Documents, actions, and approval](https://jienweng.gitbook.io/q-app/reference/documents-and-actions) for version-specific examples.

## Duplicate a quotation

Use **Duplicate quotation** on a live quotation with **Create quotations** permission and access to the record. Duplication is available in any live status, including Draft and Pending Approval.

* Choose the **same funnel** or **another accessible funnel in the same entity and currency**, then review Bill To and Attention before creating.
* It starts as a new, non-primary Draft with a fresh number prefix (for example, a copy of Q-0123-R2 becomes Q-0124). The source keeps its content, status, and history.
* Pricing, line items, notes, delivery and payment terms are copied. Approval, sending and Won (Proof of Purchase) metadata are cleared.
* The quotation date resets to today and **Valid until** is cleared. Review dates, contacts, pricing and tax before submitting the copy for its own approval.
* Duplication creates an independent quotation; **Create revision** additionally links the new Draft to its source as a revision.
* Deleted quotations cannot be duplicated. Eligible deleted non-Draft history can still be used to create a revision.

### Copying between entities

Cross-entity quotation import is not currently available. **Duplicate quotation** can target another accessible Funnel in the same entity and currency, but cannot copy a QM quotation into QA. Create a separate quotation in the destination entity.

## Void quotations and preserve numbering

**Issued quotation numbers are never reused after Void, even for a Draft.** Approved Void archives the quotation while retaining its original number and audit history. It does not reset a counter, renumber remaining quotations, or fill gaps.

Quotation numbers use the format `Q-0123`: a tenant-wide running number, padded to four digits by default. When the **Attention** contact belongs to a company other than the Funnel's account (for example, a reseller), that company's Account Code is appended, as in `Q-0123-ACME`; assign an Account Code to that company before creating the quotation. Revisions keep the prefix and add `-R1`, `-R2` and so on.

Each **New quotation** and each **Duplicate quotation** claims a new prefix, so one Funnel can contain several independent series. **Create revision** stays in the source series and uses the highest version in that series plus one, including voided or deleted versions.

| Situation | Result |
| --- | --- |
| Create a revision of `Q-0123`. | The revision is `Q-0123-R1`; the next revision is `Q-0123-R2`. |
| Void `Q-0123-R1`, then revise the series again. | The next revision is `Q-0123-R2`; `Q-0123-R1` stays reserved. |
| Void every quotation in a funnel, then create a New quotation. | It takes the next tenant-wide number, for example `Q-0124`; voided numbers are not recycled. |
| Recall Pending Approval or return Approved to Draft. | The same record keeps its existing number and version; editing and resubmitting do not allocate another number. |
| Duplicate a quotation. | The new Draft takes a new prefix in the selected funnel; the source keeps its number. |

Existing quotation series created in the earlier format keep that format when revised.

Skipping numbers avoids ambiguity when an earlier PDF was emailed, downloaded, referenced in an approval, or retained by a customer. A visible gap is preferable to two different documents bearing the same reference.

Void requests require Edit quotations and current record access. A reviewer with **Review record void requests (Manager / Sales Admin)** must approve, and linked projects/milestones must be resolved first. This includes Won quotations. Voiding a primary quotation selects another eligible live quotation or clears the primary reference and updates the linked funnel value. Use Recall or Return to Draft when the intention is to edit an existing quotation rather than archive it.

## Managing Revisions

Customers often request scope adjustments or discount updates after a quote is sent.

**To create a revision:**

{% stepper %}
{% step %}

#### Open the source quotation

Open the existing sent or won quotation.

{% endstep %}
{% step %}

#### Create a revision

Use the revision action available on the quotation. Sent, Won, Rejected, Expired, and Void quotations are eligible historical states.

{% endstep %}
{% step %}

#### Review the new draft

The system executes the following:

* **Preserves Source**: The source quotation keeps its status and history; its content remains read-only.
* **Creates Revision**: A new linked draft copy is created. Use its displayed quotation number when referring to the revision.
* The new revision has no approver, approval date, sending date, or Won record. It starts non-primary. Review copied items, terms, dates, and tax before submitting it through its own approval flow.

{% endstep %}
{% endstepper %}

---

{% hint style="warning" %}
**Approved or pending quote?** An approved quote can be returned to Draft, edited, and submitted for approval again. A pending quote can be recalled to Draft, edited, and resubmitted. The revision action is not available on live Pending Approval or Approved quotes.
{% endhint %}

## Exporting Client PDFs

Open **Preview** on the quotation:

* Review the resolved template, billing recipient, items, totals and terms. Layout content varies by template.
* Use **Download PDF** to generate and save the PDF. Generation errors appear beside the controls.
* **Print** opens the browser print dialog; choose **Save as PDF** if needed. Inspect the saved file before sharing.

## Project-code context

When the linked funnel is at Commit (4A) or Closed Won, quotation lists and details show its clickable **Project code**, plus a **Cross-deal reference** only when the Salesforce reference differs. This information is available without the Projects module. Duplicating a quotation within the same funnel keeps that relationship; it does not allocate a different project identity. The code fields are CRM context, not a change to the quotation's running number or PDF template.

If Projects is enabled, the linked delivery project can be found through its explicit quotation/funnel relationship or matching funnel code, subject to matching account and project-view access. Creating a project reuses the existing funnel code; it does not silently replace it with a newly generated number.

### Open a project code

Active project codes are clickable: open one to see its connected sales records. Assigned codes appear for accessible open or Closed Won Funnels, including before 4a. The **Sales → Project Codes** directory and the **Project Codes** group in global search are available without the Projects module. See [Project codes across sales records](04-opportunities-and-funnel.md#project-codes-across-sales-records).

## Continue

* [Payment milestones](06-payment-milestones.md)
* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)

### Reseller quotation revisions

Revisions keep the original Bill To and valid Attention contact. Duplicates review these against the selected destination before copying. If Bill To is not explicitly selected, the Funnel account is the recipient; a reseller’s default end user does not override it. Attention must belong to either the selected Bill To account or the destination funnel customer.

If an old quotation’s Attention contact was removed or belongs to neither permitted account, revision or duplication still creates an editable draft. Its selected Bill To and Funnel are retained; the incompatible contact and contact snapshot are cleared and a message requests reselection. The original quotation is unchanged. A valid reseller Bill To and its contact are preserved.

### Quotation date

Draft quotations have an editable **Quotation date** beside **Valid until**. Select an earlier or later calendar date when needed for procurement. Save the draft to persist it; QM and QA previews and PDFs use this date. New quotations default to today. Older records without a saved quotation date display their creation date. Sent and approved quotations retain the existing editing restrictions; create a revision when needed. Revisions retain the source date; independent duplicates default to today.

## Reviewed Void

Use **Void** to request correction of any live quotation, including Won. The preview identifies linked projects/milestones that must be resolved first. A reviewer with **Review record void requests (Manager / Sales Admin)** reviews it in **Approvals → Needs my review** (filter **Record voids**). Approved voids preserve the quotation number, amounts, lines and attachments, remove it from active value, and reassign the funnel’s primary quote and derived products when needed. There is no direct Delete bypass or self-service Undo. See [Void records](07-void-records.md).

## Amounts and primary-quotation help

Quotation totals distinguish subtotal, header discount, net excluding tax, tax and final total. QAR/CC documents expose the header discount so their arithmetic reconciles. Fallback line totals are labelled **Line total incl. tax** and include allocated header discount.

The **?** help control sits inside the **Set primary** outline, with its own focus/click target. Opening help does not set the quotation primary. Setting primary updates quoted net value; it does not replace a manual estimate or approve/send the quotation. Own-entity forecast remains estimate-based.
