---
description: Review quotation, funnel-stage, New Funnel and lead-conversion requests routed to you and track your submissions.
icon: stamp
---

# Approvals inbox

Testing the November 2026 local preview? Follow the updated workflow here. [Local preview guide to approvals and numbering](local-preview-approvals-and-numbering.md)

Use **Sales → Approvals** to review quotation, funnel-stage, New Funnel, lead-conversion and void requests. **Needs my review** contains pending requests routed to you; **My requests** tracks your submissions. Both use one queue with a selected-request review panel. On **Needs my review**, members with **Approve stage advances** also see **Recent Funnel stage changes** below the queue. It lists moves by their team in the last 30 days that did not need approval. No decision is needed.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#stage-gate).

## On this page

* [What appears in each tab](#what-appears-in-each-tab)
* [Find your requests](#find-your-requests)
* [Review and decide](#review-and-decide)
* [Follow up after a decision](#follow-up-after-a-decision)

{% hint style="info" %}
**Who can use this page?** You need at least one of these permissions: **Edit pipelines**, **Advance stages**, **Approve stage advances**, **Edit quotations**, **Approve quotations**, **Convert leads**, **Review lead conversion accounts**, **Give final sales manager approval for lead conversions**, **Review record void requests (Manager / Sales Admin)**, **Approve funnel void requests (Sales Admin)**, or a permission that lets you request a record void. Quotation and lead-conversion requests also require their record-view permissions and ownership/team access. Lead conversions go first to the independent **Sales Admin review pool** (**Review lead conversion accounts** and **Assign and edit account codes (Sales Admin)**) and then to the requester's reporting Sales Manager (**Give final sales manager approval for lead conversions**). Quotation requests route to the first active reporting manager with **Approve quotations**. Stage and New Funnel requests route to the first active reporting manager with **Approve stage advances**. Quotation and lead-conversion reviewers must remain eligible and have record access. Stage requests are listed by stored approver assignment; decisions require that assignment and current manager eligibility to match. Requesters cannot approve or reject their own queued request; they can cancel or recall it where authorized. Permissions from all assigned roles count. Platform superadmins retain an operational override.
{% endhint %}

## What appears in each tab

| Request type | Needs my review | My requests |
| --- | --- | --- |
| **Lead conversion approvals** | Pending conversions at your step. The progress tracker shows Submitted → Sales Admin confirms account → Sales Manager approves → Lead converted. Sales Admin chooses **Confirm account**; the Sales Manager chooses **Approve conversion**. Either can **Reject** with a reason. | Your submitted requests and their status. Use **Cancel request** while pending. |
| **Quotation approvals** | Pending quotations routed to you. Use **View quotation**, then **Approve quotation** or **Reject**. | Your latest submission per quotation and its current status. Use **Recall to Draft** while pending when authorized. |
| **New Funnel requests** | New standalone Funnels routed to you as the requester's reporting manager. Review the submitted details, then **Approve Funnel** or **Reject** with a reason. | Your submitted Funnels and their status. Use **Cancel request** while pending. |
| **Funnel-stage approvals** | Pending stage changes assigned to you. Review the stage change, reason and attachments, then **Approve stage change** or **Reject**. | Your stage requests and their status. Use **Cancel request** while pending. |

Quotation and lead-conversion requests are shown within ownership/team access. Funnel-stage requests include pending requests assigned to the manager. These are not organization-wide queues for ordinary managers. Void requests are described in [Record voids](#record-voids). The queue has one pagination control across all request types. Approved, rejected and cancelled requests leave **Needs my review**; follow your submissions in **My requests**. A rejected quotation returns to **Draft**, so its review panel shows the current quotation status and rejection reason.

A member with the matching approval permission and no reporting manager can proceed directly. **Direct actions do not create a pending request in Needs my review.** Managers with a superior must request approval. See [Managers' own actions](#managers-own-actions).

## Find your requests

{% stepper %}
{% step %}

#### Open Approvals

Open **Sales → Approvals**.

{% endstep %}
{% step %}

#### Review Needs my review

Choose **Needs my review** for pending requests routed to you.

{% endstep %}
{% step %}

#### Track My requests

Choose **My requests** to track requests you submitted.

{% endstep %}
{% step %}

#### Navigate requests

Use **Previous** and **Next** to navigate one queue of 25 requests per page. Requests default to **Oldest first**, across all request types. Search request information, customers or requester names. Filter by type: **All types**, **Quotations**, **New Funnels**, **Funnel stages**, **Earlier funnel voids**, **Record voids** or **Lead conversions**. Choose **Newest first** to reverse the order. Counts reflect accessible requests matching those filters.

{% endstep %}
{% endstepper %}

An empty Needs my review tab means no pending requests are currently routed to you; it does not show every request in the organization.

### Review layout and consistent controls

On desktop, select a queue row to open its review panel beside the list. On smaller screens, the request opens in a full-width panel with **Back to requests**. The review explains **What approval does**, shows submitted business context, and keeps decision controls outside the scrolling details area. Record navigation appears on the left of the action bar and decisions on the right, wrapping when necessary on narrow screens.

Pending requests use the same warning colour. Quotation, stage and void requests show **Awaiting approval**. New Funnel requests show **Awaiting manager**. Lead conversions show **Awaiting Sales Admin** or **Awaiting Sales Manager**. Approved and rejected states use the shared CRM status colours. Quotations continue to show their current document status; rejection or recall returns them to Draft. Confirmation dialogs retain each workflow's rules: quotation, lead-conversion and new Funnel rejection reasons are required, while a stage decision note remains optional. **Back** closes a decision dialog without changing anything. In a cancel dialog, **Keep request** leaves the request pending. Use **How approvals work** for reporting-line guidance.

Search applies to the request's available business information and requester. The queue's submission order preserves timestamp precision across types. Legacy pending quotations without submission audit data use their last update time for ordering only; their submission date remains unavailable rather than guessed. After a decision, the current filtered queue refreshes and the next available request is selected. If a queue read fails, retry before making a decision.


## Review and decide

{% stepper %}
{% step %}

#### Check the request type and identity

Select the request and check its type, requester and linked record. For a quotation, check its number, Funnel, customer, Bill To and total; use **View quotation** for line items and terms. For a lead conversion, check its progress tracker and review the account, contact, Opportunity and Funnel. For a stage request, check the current and requested stages and the reason. For a New Funnel, check the account, Opportunity, amount, starting stage, Project Nature and expected close date. **What approval does** explains the effect for that request.

{% endstep %}
{% step %}

#### Review supporting context

Read the submitted context and open the linked record when needed. For stage requests, expand **Attachments** when supporting files are available. A PDF or attachment alone is not an approval decision.

{% endstep %}
{% step %}

#### Choose a decision

Choose the request-specific approve action or **Reject**. The approve action is **Approve quotation**, **Approve stage change**, **Approve Funnel**, **Confirm account** or **Approve conversion**.

{% endstep %}
{% step %}

#### Add a decision note

Quotation, lead-conversion and New Funnel rejection require a reason. Stage decision notes are optional; explain what the requester should correct when rejecting.

{% endstep %}
{% step %}

#### Confirm and read the result

Confirm the decision and read the result message.

{% endstep %}
{% endstepper %}

**Example — a stage request:**

```mermaid
flowchart TD
    R["Stage request submitted"] --> P["Pending with routed approver"]
    P --> A["Approve"]
    P --> J["Reject"]
    A --> V["Check the result and current funnel stage"]
    J --> F["Requester reviews feedback"]
```

**Read the diagram:** approval processes the requested stage change. Rejection leaves the requester to review the feedback and correct or reconsider the request. The app rechecks the current stage and required information before applying approval. If the original transition is no longer current, the request becomes obsolete and the stage does not move.

## Follow up after a decision

* **Quotation approved:** verify the quotation is Approved. Sending and customer acceptance are separate actions.
* **Lead conversion approved:** open the lead and verify its Converted status and linked records.
* **Stage request approved:** open the Funnel and verify the resulting stage. An obsolete request does not move the stage.
* **Rejected:** review the decision note, resolve the issue, and submit a new request if needed.
* **No longer needed:** requesters can cancel their pending request where the action is available.
* **Reporting manager changed:** quotation and lead-conversion review follows the current eligible manager. A stale stage request needs cancellation and resubmission because its stored reviewer assignment must also match.
* **Account owner changed:** pending stage requests are cancelled and pending quotations return to Draft. The new owner can resubmit them. This is not a general cancellation rule for every lead-conversion request.
* **No eligible manager:** ask your administrator to configure the reporting line and approval permissions. Submission does not route to an unrelated approver.

## KIV reopen requests

KIV-to-open moves use the same manager approval policy. Eligible top managers can reopen directly; other users submit a request. Approval applies the reopen only if the original transition is still current. See [KIV reopening](04-opportunities-and-funnel.md#kiv-keep-in-view).

## Quotation approvals

Every quotation requires approval before sending. **Needs my review**, filtered to **Quotations**, lists pending quotations routed to you as the currently eligible manager and within your record access. Quotation routing follows reporting-line and approval-permission changes, matching the checks performed when deciding. Review panels show quotation number, funnel, end-user customer, Bill To, total, requester and submission date. Use **View quotation** to review the full details, then choose **Approve quotation** or **Reject** here. On the quotation itself, the same decision uses **Approve** or **Reject approval**. Rejection requires a reason and returns the quotation to Draft.

The eligible approver is the first active manager in the submitter's reporting line (the funnel owner is the fallback for legacy requests without submission audit data) with **Approve quotations** permission. The existing quotation actions recheck permissions, record access, current manager eligibility and status when deciding. These actions record audit events but do not send email notifications.

**My requests**, filtered to **Quotations**, shows the latest submission for each quotation you submitted, using the actual submission audit actor rather than the account owner. Review panels show the current quotation status and rejection reason where present. Pending quotations can be **Recalled to Draft** by eligible requesters. Recalled, rejected and approved quotations leave Needs my review. This view is not a complete history of every resubmission. Legacy pending quotations without submission audit data can appear in Needs my review with an unknown requester/date; they are not attributed to a guessed requester.

See [Quotation lifecycle](05-quotations-and-revisions.md#the-quotation-lifecycle).

## Lead conversion approvals

Lead conversion has two review steps, shown in the request's progress tracker: **Sales Admin confirms account**, then **Sales Manager approves**.

* **Sales Admin** chooses **Confirm account**. For a new Account they enter the SSM number, Account Code, type, phone and billing address, and the duplicate checks must pass. The Sales Admin must be someone other than the requester and the requester's Sales Manager. This sends the request to the requester's Sales Manager; nothing is created yet. If the requester approves conversions and has no manager above them, this confirmation completes the conversion.
* **Sales Manager** chooses **Approve conversion**. This creates the Account, Contact, Opportunity and first Funnel and marks the request approved in one transaction.

Before either reviewer decides, the CRM checks the request. If something blocks it, such as a change to the Lead's name, email, phone, mobile, company, country or owner after submission, a red notice explains it, the approve button is disabled and **Reject** stays available. **Reject** requires a reason and leaves the lead unconverted. If the Lead changed after submission, cancel the request and submit again. Requesters can cancel pending requests in **My requests**, correct the lead or conversion details, and submit again. Sales submits the contact, the existing or new Account, Project Nature, Opportunity, Funnel and expected close date; Sales Admin completes new Account details during review. No account, contact, opportunity or funnel is created while the conversion request is pending.

## Managers' own actions

For quotations, stage changes and New Funnels, a member with the matching approval permission can proceed directly only when they have no reporting manager above them. Lead conversion always needs Sales Admin account confirmation; only the Sales Manager step is skipped for such members. Managers with a superior require approval. Ordinary sales users never gain direct approval merely because their manager is missing. Missing/inactive reporting profiles and an ineligible upline block the action until configured. Platform superadmins retain their operational override.

If your own request is already pending and you become eligible for direct action, cancel the New Funnel request or recall the quotation before taking its direct action. A direct stage move automatically cancels older pending stage requests; a separate cancellation is not required.

## When the usual reviewer is unavailable

There is no delegated or proxy-approval button. The eligible reviewer must act with their own account; sending a PDF to someone for advice does not change who can approve in the CRM. Ask an administrator to review reporting lines and permissions if a reviewer cannot act. A member who submits a quotation for a colleague becomes its submitter for routing purposes. See [Approval routing](https://jienweng.gitbook.io/q-app/reference/permissions-and-approvals#can-someone-approve-on-behalf-of-another-manager).

## Related document rules

See [Documents, actions, and approval](https://jienweng.gitbook.io/q-app/reference/documents-and-actions) for the difference between stage approval, quotation approval, customer acceptance, and supporting attachments.

## Continue

* [Opportunities & sales funnel](04-opportunities-and-funnel.md)
* [Quotations & revisions](05-quotations-and-revisions.md)
* [Troubleshooting](help-center/troubleshooting.md)

## Record voids

**Record voids** is a shared review pool rather than reporting-manager routing: any active member other than the requester who holds **Review record void requests (Manager / Sales Admin)** and has access to the record can decide. The standard Manager and Sales Admin roles hold this permission; neither holds financial reversal. Requests show their reason and captured impact. Open the current impact, resolve blockers downstream-first, then refresh it before approving. Rejection requires a note. Financial review requires the separate **Approve posted financial reversals** permission; Sales Order review also requires Sales Order approval rights. Both approve and reject enforce these permissions. **My requests** retains outcomes and notes. Earlier funnel-only requests remain supported separately.
