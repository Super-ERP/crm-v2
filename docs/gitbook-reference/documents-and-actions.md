---
description: Know what each record or document allows, who decides, and which quotation version is approved.
icon: file-check
---

# Documents, actions, and approval

This reference covers the active Base modules and Advanced Roles. Check the exact record, quotation number, version, and status before taking an action. A role title, a PDF, and a Won quotation each answer a different question from internal approval.

## Which items need approval?

| Item | What you can do with the right permissions and record access | What is approved? |
| --- | --- | --- |
| Lead | Capture, qualify, edit, and convert to linked customer and sales records. | Conversion requires Sales Admin account confirmation and then reporting Sales Manager approval before linked records are created. The manager step is skipped when the requester has final approval permission and no superior. |
| Account and contact | Maintain customer details and ownership. | Saving these records has no separate manager-approval flow. |
| Opportunity and funnel | Create a Funnel, maintain qualification, deal details, and follow-ups; request a stage change. | A new Funnel needs reporting-manager approval (**Submit Funnel**) unless you are a top manager. Moving back, entering 4a or later from below 4a, and jumping to Won from below 4a need approval of that specific transition; other forward moves below 4a apply directly and notify the manager. |
| Quotation | Prepare a Draft, submit it, record sending, record the customer decision, and create eligible revisions. | The eligible manager approves the specific quotation record before it can be sent. |
| Quotation PDF | Preview or export the quotation being viewed. | Exporting a PDF does not approve the quotation or record sending. Check the quotation's status separately. |
| Supporting attachment | Add or review supporting files where the record's interface and your permissions allow. | A file supports the record or request; uploading it does not create a separate file-approval decision. |
| Payment milestone | Configure an agreed schedule once the quotation is Won, at stage 4a or Closed Won, then record invoicing. | There is no separate milestone-approval inbox. Statuses are Pending invoicing and Invoiced; closing Won does not change them. |
| Product | Maintain catalog entries used to prepare quotation lines. | Saving a catalog entry has no separate manager-approval flow. |

A saved record is not necessarily approved. A manager's quotation approval does not approve a stage request, and an approved stage request does not approve the quotation.

## Who can decide?

| Decision | Required capability | Routing and place to act |
| --- | --- | --- |
| Confirm a lead-conversion account | **Review lead conversion accounts** and **Assign and edit account codes (Sales Admin)**, plus access to the lead and destination account | An active Sales Admin in the review pool who is neither the requester nor their Sales Manager; act in **Sales → Approvals → Needs my review**, filtered to **Lead conversions**, or on the Lead's **Workflow actions** card. Use **Confirm account** or **Reject**. |
| Approve or reject lead conversion | **Give final sales manager approval for lead conversions**, access to the lead and destination account, and current eligible-manager status | First active eligible manager in the requester's reporting line, after Sales Admin has confirmed the account; act in **Needs my review** or on the Lead's **Workflow actions** card. Use **Approve conversion** or **Reject**. |
| Approve or reject a New Funnel | **Approve stage advances** and current eligible-manager status | First active manager in the **requester's** reporting line with that permission; act in **Sales → Approvals → Needs my review**, filtered to **New Funnels**. Use **Approve Funnel** or **Reject**. |
| Approve or reject quotation approval | **Approve quotations**, access to the quotation, and current eligible-manager status | First active manager in the **submitter's** reporting line (legacy requests without submission audit data use the funnel owner) with that permission; act in **Sales → Approvals → Needs my review**, filtered to **Quotations** or on the Pending Approval quotation. |
| Approve or reject a stage request | **Approve stage advances**, assignment to that pending request, and current eligible-manager status | First active manager in the **requester's** reporting line with that permission; act in **Sales → Approvals → Needs my review**. A **Won request** (from Mark as Won below 4a) is a stage request to Closed Won: approving it makes the quotation Won and closes the Funnel together; rejecting or cancelling it changes neither. |
| Mark a quotation as Won | **Mark quotations as Won** and access to the quotation; closing the Funnel also needs **Advance stages** or, for Sales Admin, **Edit any quotation** | Use **Mark as Won** on the **Sent** quotation once the customer buys. Upload the Proof of Purchase (PO / LOA). The Funnel moves to Closed Won in the same step. Below 4a this sends a Won request to your manager instead. This is not manager approval of the quotation. |
| Undo Won | **Undo Won on a quotation** (Sales Admin, Admin and Owner) | Use **Undo Won** with a reason. The quotation returns to its previous status and the Funnel reopens at 4a if this Won closed it. Blocked while a Project is linked or a milestone is invoiced. |
| Record customer rejection | **Mark quotations as Won** and access to the quotation | Act on the **Sent** quotation after the customer declines. |
| Record sending | **Send quotations** and access to the quotation | Act on an **Approved** quotation whose funnel remains open and whose validity date has not passed. |

Permissions from assigned roles count together. The nearest manager is skipped if inactive or missing the required approval permission, and the app checks higher managers in the same reporting line. If a superior is configured but none in the reporting line qualifies, submission is blocked. A member with the matching approval permission, an active reporting profile and no superior may proceed directly. A salesperson without that approval permission cannot bypass approval merely because no manager is configured. It does not fall back to an unrelated Owner or administrator.

No requester can approve or reject their own queued lead-conversion, New Funnel, quotation or stage request, including platform superadmins. Requester cancellation/recall remains available where authorized. Eligible top managers approve their own Draft quotation, move stages or create Funnels directly instead. Lead conversion always goes to Sales Admin; for a top manager, that account confirmation completes it. Platform superadmins retain an operational override for direct actions and other users' requests; the organization's Owner role is not that override.

See [Routing examples](permissions-and-approvals.md#routing-examples) and [Quotation actions by status](https://jienweng.gitbook.io/q-app/docs/sales/05-quotations-and-revisions#actions-by-status).

## Which version is approved?

Approval belongs to the quotation record you submitted, identified by its displayed quotation number and version. It is not a blanket approval for every quotation in the same funnel.

| Situation | What happens to approval? | Your next action |
| --- | --- | --- |
| A quotation is Pending Approval | Its content is read-only while the manager reviews it. | Confirm that the manager is reviewing the intended number and version. |
| A manager rejects approval | That same quotation returns to Draft; a reason is required. | Read the reason, edit, and resubmit. |
| An Approved quotation needs editing | Returning it to Draft clears its approval. | Edit and obtain approval again before sending. |
| A Sent or Won quotation needs new terms | An eligible revision creates a separate Draft with a new number/version and no approval. | Review the copied details and validity date, then submit that revision. The original retains its status. |
| The Account owner changes during approval | Pending quotation approval is cleared and the quotation returns to Draft. | The new owner resubmits through their eligible manager. |
| A new PDF is exported | Exporting does not transfer or create approval. | Check the PDF's quotation identity against the record you intend to send. |

**Example:** version 1 is Sent. You create version 2 to change pricing. Version 2 starts as Draft even though version 1 was approved. Submit version 2, obtain its approval, and record sending version 2. Marking version 1 as Won does not make version 2 Won. If version 1 is already Won, the current workflow blocks marking version 2 as Won while version 1 remains Won; creating a revision does not resolve that restriction. A variation order or extra PO needs a new Funnel.

Quotation templates change the presentation, not the approval route. Setting a quotation as Primary is also separate from approval; a new revision starts non-primary. Check the funnel's chosen primary quotation when comparing values.

## Review the right thing

{% stepper %}
{% step %}

#### Identify the item and requested decision

Check whether you are reviewing a lead conversion, a New Funnel, a quotation, a stage request, or a customer's response. Open the relevant record rather than relying on a downloaded file alone.

{% endstep %}
{% step %}

#### Check identity and current state

For a lead conversion, check the progress tracker and verify the contact, destination account, Account Code, SSM number, billing address, opportunity, funnel and expected close date. No linked records should be created while the request is pending. For a quotation, verify its number, version, customer, currency, status, line items, tax, total, terms, recipient, and validity date. For a stage request, verify the funnel, current stage, requested target, required information, and supporting attachments.

{% endstep %}
{% step %}

#### Confirm authority and decide

Use the appropriate approval action only when you are the eligible reviewer. Quotation, New Funnel and lead-conversion rejection require a reason. Stage decision notes are optional, but explain what must change when rejecting.

{% endstep %}
{% step %}

#### Check the result

Verify the updated record status. Lead conversion and its final approval commit together. If the Lead's name, email, phone, mobile, company, country or owner changed after submission, approval is blocked; reject with a note, or the requester cancels, and the requester converts again. An obsolete stage request does not apply its old transition. Before sharing a quotation PDF, check the final exported number, version, currency, totals, and terms against the intended record.

{% endstep %}
{% endstepper %}

## Continue

* [Permissions and approval routing](permissions-and-approvals.md)
* [Quotations and revisions](https://jienweng.gitbook.io/q-app/docs/sales/05-quotations-and-revisions)
* [Approvals inbox](https://jienweng.gitbook.io/q-app/docs/sales/08-approvals-inbox)
