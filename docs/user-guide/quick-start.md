---
description: A short daily checklist for sales, approvers, and administrators.
icon: bolt
---

# Quick start by role

Choose the checklist closest to your work. Role names can be customized, so use the actions available in your workspace as your guide.

## Before you start

{% stepper %}
{% step %}

#### Check your organization

Sign in and check the active organization in the sidebar.

{% endstep %}
{% step %}

#### Open the right module

Open the relevant module. If it is missing, ask your administrator to check your permissions and enabled modules.

{% endstep %}
{% step %}

#### Clear old filters

Clear old filters if you cannot find a record you expect to see.

{% endstep %}
{% endstepper %}

{% tabs %}
{% tab title="Sales" %}

### Work a prospect through to a proposal

{% stepper %}
{% step %}

#### Review leads

Open **CRM → Leads** and review your assigned prospects. Update their details after outreach.

{% endstep %}
{% step %}

#### Convert qualified prospects

For a qualified prospect, review the account, contact and sales-pursuit details, then use **Submit conversion**. Sales Admin confirms the account, then your reporting Sales Manager approves before records are created. Follow [Lead conversion](https://jienweng.gitbook.io/q-app/docs/customer-records/02-leads-management#converting-a-lead).

{% endstep %}
{% step %}

#### Record qualification

Open **Sales → Opportunities** to maintain the customer need and PPVVC qualification: Power Sponsor, Pain, Vision, Value, and Control.

{% endstep %}
{% step %}

#### Update the funnel stage

Open **Sales → Funnel** to update the deal's stage. Complete the requirements shown by the stage-change dialog. Moving back, or moving from below 4a into 4a or Won, waits for your reporting manager's approval; other forward moves below 4a apply directly. A new standalone Funnel (**Submit Funnel**) also needs manager approval. See [Stage movement](https://jienweng.gitbook.io/q-app/docs/sales/04-opportunities-and-funnel#stage-advancement-and-rollback-rules).

{% endstep %}
{% step %}

#### Prepare and approve the quote

Create a quotation, check items, currency, tax, and terms, then submit it for approval. After approval, use **Send** to record sending it. See [Quotations](https://jienweng.gitbook.io/q-app/docs/sales/05-quotations-and-revisions).

{% endstep %}
{% endstepper %}

**You are done when:** the customer records are linked correctly, the funnel stage reflects the work completed, and the quote has the appropriate status.

{% hint style="info" %}
**Customer needs a change?** A sent quote can be revised into a separate draft. An approved quote must be returned to Draft before editing and approved again before sending. An authorized editor can recall a pending quote to Draft, edit and resubmit.
{% endhint %}

{% endtab %}
{% tab title="Approvers" %}

### Review requests and pipeline progress

{% stepper %}
{% step %}

#### Open requests needing your review

Open **Sales → Approvals → Needs my review** for lead-conversion, quotation, New Funnel and funnel-stage requests routed to you. Select a quotation request to open its review panel, which includes **View quotation**, **Approve quotation** and **Reject**; rejection requires a reason. For a New Funnel, choose **Approve Funnel** or **Reject** with a reason.

{% endstep %}
{% step %}

#### Review a stage request

Check the requested stage, supporting context, and attachments. Choose **Approve stage change** or **Reject**; the decision note is optional. Stage moves that apply directly appear in **Recent Funnel stage changes** below the queue for the last 30 days and need no decision.

{% endstep %}
{% step %}

#### Review quotation approvals

In **Needs my review**, filter to **Quotations** and select a request, or open the quotation itself. Use **View quotation** to check pricing, Bill To, contact, address and terms before deciding. Filter to **Lead conversions** to review their submitted details. A Sales Admin confirms the account first with **Confirm account**; the requester's Sales Manager then gives final approval. Lead-conversion, quotation and New Funnel rejection require a reason. Requests default to oldest first across all types.

{% endstep %}
{% step %}

#### Review the pipeline

Review **Sales → Funnel** for deals that need follow-up.

{% endstep %}
{% endstepper %}

**You are done when:** requests have a clear decision and the requester knows what to change or do next.

Continue with [Approvals inbox](https://jienweng.gitbook.io/q-app/docs/sales/08-approvals-inbox) or [Quotation approvals](https://jienweng.gitbook.io/q-app/docs/sales/05-quotations-and-revisions#the-quotation-lifecycle).

{% endtab %}
{% tab title="Administrators" %}

### Keep the workspace ready for the team

{% stepper %}
{% step %}

#### Review membership and reporting lines

Open **Admin → Team & roles** to review membership, role permissions, and reporting relationships.

{% endstep %}
{% step %}

#### Check organization defaults

Open **Admin → Settings** to check organization, taxonomy, and document defaults.

{% endstep %}
{% step %}

#### Resolve access issues

Review a user's permissions and active organization when they report a missing module or record.

{% endstep %}
{% step %}

#### Review custom roles

Use **Team & roles → Roles** to check the permissions assigned to each role. Default System roles are fixed; use a custom role when a different permission mix is needed. See [Roles and RBAC](https://jienweng.gitbook.io/q-app/docs/administration/roles-and-rbac).

{% endstep %}
{% endstepper %}

**You are done when:** team members have the access they need and organization defaults match your working process.

Continue with [Administration & settings](https://jienweng.gitbook.io/q-app/docs/administration/09-admin-and-settings).

{% endtab %}
{% endtabs %}

## Stuck on an action?

Open [Troubleshooting](https://jienweng.gitbook.io/q-app/docs/help/troubleshooting). For an access issue, include the module name, the record identifier, and the error message when contacting your administrator.
