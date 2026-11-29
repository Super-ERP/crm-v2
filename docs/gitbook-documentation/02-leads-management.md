---
description: Capture prospects, qualify them, and convert the right leads.
icon: user-plus
---

# Leads and conversion

Testing the November 2026 local preview? Follow the updated workflow here. [Local preview guide to approvals and numbering](local-preview-approvals-and-numbering.md)

Capture prospects, qualify them, and convert the right leads.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#lead).

## On this page

* [Create a lead](#creating-a-lead)
* [Understand statuses](#lead-statuses)
* [Convert a lead](#converting-a-lead)

---

## What is a Lead?

A **Lead** represents an unverified inbound expression of interest (e.g., from a web form, event booth, partner referral, or cold outreach). It serves as a staging area to qualify prospects without cluttering your core accounts and active sales pipeline.

---

## Creating a Lead

{% stepper %}
{% step %}

#### Open Leads

Navigate to **CRM → Leads** in the left sidebar.

{% endstep %}
{% step %}

#### Start a new lead

Click **New lead** in the list toolbar.

{% endstep %}
{% step %}

#### Enter prospect details

Fill in the lead information:

* **Name** (required): The prospect’s contact name.
* **Company** (required): Select an existing account name or type a new company name.
* **Email** (required): A valid address; it becomes the contact email during conversion. Creation is blocked if another open (not Converted or Disqualified) lead uses the same email.
* **Phone** (required): A valid number for the selected country.
* **Source**: Where the lead originated. Choose from the sources configured in Settings, or type it if none are configured.
* **Status**: Review the initial status (defaults to New). Ownership is assigned to the creating member; it is not an owner selector in this form.

Add follow-up context through the lead’s activity controls after creation. The current create form does not include Estimated Value or Notes fields.

{% endstep %}
{% step %}

#### Create the lead

Click **Create lead**.

{% endstep %}
{% endstepper %}

---

## The Lead Lifecycle

```mermaid
flowchart TD
    N["New"] --> C["Contacted"]
    C --> Q["Qualified"]
    Q --> V["Converted"]
    C --> D["Disqualified"]
```

**Read the diagram:** a lead moves through outreach and qualification before conversion. A lead can also be disqualified when it is not worth pursuing. The detail page does not provide a Restore to Contacted action.

### Lead Statuses

* **`New`**: Newly received lead awaiting initial review.
* **`Contacted`**: Outreach has commenced (email sent, call made, meeting scheduled).
* **`Qualified`**: The prospect has verified need, budget, and authority.
* **`Disqualified`**: The prospect is not a fit for your services.

### Handling Disqualification
When marking a lead as **Disqualified**:

{% stepper %}
{% step %}

#### Enter a disqualification reason

Use **Disqualify** and type a non-empty **Reason**, such as “No budget for this year.” The current dialog uses a text input, not a structured reason dropdown.

{% endstep %}
{% step %}

#### Record context

Confirm the disqualification. The typed reason is saved with the lead and recorded in its activity history.

{% endstep %}
{% step %}

#### Understand the available follow-up actions

The lead detail page locks status controls for Disqualified and Converted records. There is no dedicated disqualification restore action. To resume follow-up, a user who can edit the lead chooses **Edit** from the Leads list row menu and changes **Status**. Record removal uses a reviewed **Void** request and preserves the prior status; it has no self-service Undo. It does not restore a Disqualified lead to Contacted.

**Converted** is set only by the approved conversion workflow. The edit/status actions cannot be used to bypass conversion approval, and Converted leads cannot be edited.

{% endstep %}
{% endstepper %}

---

## Converting a lead

Qualify the lead before converting as a team practice. Conversion is available for active, non-Converted leads and does not enforce Qualified status. Disqualified leads cannot be converted. When ready for a commercial proposal, convert it from the **Convert lead** page. The lead needs a valid email; the new contact requires one. If it is missing, the page asks for it and offers **Save email**.

```mermaid
flowchart TD
    L["Qualified lead"] --> R["Review conversion details"]
    R --> P["Independent Sales Admin review"]
    P --> A["Link or create an account"]
    A --> C["Create the linked contact"]
    C --> O["Create an opportunity and funnel deal"]
    O --> D["Lead is marked Converted"]
```

**Result:** the converted lead links to the customer records and sales pursuit. Review account matching before submitting. A new account uses the workspace default currency. The same lead cannot be converted twice.



### Approval before conversion

The conversion form saves a request with the selected account and conversion details. No linked records are created while it is pending, and the lead remains unconverted. It then goes through two reviews, shown as a progress tracker on the Lead and in Approvals: **Submitted → Sales Admin confirms account → Sales Manager approves → Lead converted**. Both reviewers work in **Sales → Approvals → Needs my review**, filtered to **Lead conversions**. The requester can track or cancel it in **My requests** or on the Lead. Rejection at either step requires a reason and leaves the lead available for correction and resubmission.

All conversions require independent Sales Admin review, including requests submitted by administrators. For a new Account, Sales Admin enters the SSM registration number, Account Code, type, phone and billing address, and the CRM checks for existing SSM numbers, codes and similar company names. The requester's reporting Sales Manager then gives final approval, which creates the records. If the requester approves conversions and has no manager above them, Sales Admin's confirmation completes the conversion. Nobody can review their own request, and the Sales Admin must be someone other than the requester's Sales Manager.

Each review rechecks saved details, record access and current lead data. If the Lead's name, email, phone, mobile, company, country or owner changes after submission, the reviewer sees a notice and should reject so you can resubmit. Status changes, activity and documents do not affect the request. Duplicate pending requests and duplicate conversions are prevented. Submission is refused if you have no reporting Sales Manager who can approve conversions, or if no Sales Admin other than you and that manager is in the review pool. The requester must remain active with **Convert leads** and access to the lead and selected account. Sales Admin needs **Review lead conversion accounts**, **Assign and edit account codes (Sales Admin)**, an active membership and access to the lead and selected account. The Sales Manager needs **Give final sales manager approval for lead conversions** and must be the requester's first eligible reporting manager. A failed conversion rolls back both linked records and the approval decision, leaving the request pending.

### Step-by-step conversion

{% stepper %}
{% step %}

#### Open the lead

Open the Lead detail page.

{% endstep %}
{% step %}

#### Start conversion

Choose **Convert** in the Lead's **Workflow actions** card.

{% endstep %}
{% step %}

#### Review the linked records

You will be redirected to the full-page **Convert lead** form:

* **Account** (required):
  * **Existing account**: If an account name exactly matches the lead's company, it is preselected. You can pick another account. An existing account must already have an SSM registration number, an Account Code and an owner.
  * **New account**: Otherwise **New account — [Company]** is preselected. You do not enter account details. Sales Admin enters the type, SSM registration number, Account Code, phone and billing address during review.
* **Supporting documents**: Attach the SSM certificate, PO or a photo. On devices with a camera, **Take photo** is also available. Reviewers can open these files.
* **Contact**: You do not fill this in. Final approval creates a primary Contact under the Account from the lead's name, email and phone.
* **Opportunity & Funnel**:
  * **Project Nature** (required): Select a configured nature.
  * **Expected close date**: Optional.
  * **Opportunity name** (required): Defaults to `[Company] opportunity`.
  * **Funnel name** (required): Follows the Opportunity name until you change it.
  * The first Funnel is placed in the default sales funnel at stage **`0e` (Identified)**.

{% endstep %}
{% step %}

#### Convert the lead

Choose **Review conversion**, check the summary, then **Submit conversion**. The request goes to Sales Admin, then your Sales Manager. Follow it on the Lead or in **My requests**.

{% endstep %}
{% endstepper %}

{% hint style="warning" %}
**Review before converting.** Final approval creates linked records and marks the lead Converted. You cannot convert the same lead again. While a request is pending, **Convert** and **Disqualify** are hidden.
{% endhint %}

## Continue

* [Accounts & contacts](03-accounts-and-contacts.md)
* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)

For record corrections, select **Void** and track the request in Approvals. Converted leads require their active resulting records to be resolved first. See [Void records](07-void-records.md).

### Testing the conversion review flow

As the salesperson, open an unconverted owned Lead and choose **Convert**. Select Project Nature and an existing Account or New account. Opportunity/Funnel names must be present. Required fields use a red asterisk. Choose **Review conversion → Submit conversion**.

As Sales Admin (not the requester), open **Approvals → Needs my review**, select the request and choose **Confirm account**. For a new Account, enter the SSM number, a unique Account Code and Country, and check the duplicate results. Then, as the requester's Sales Manager, open the same request and choose **Approve conversion**. Return to the Lead to verify the created Account, Contact, Opportunity and Funnel links. The requester cannot approve their own request. A rejected request requires a reason; records are created only after approval.

Conversion addresses use the same shared fields as Accounts: searchable A–Z Country and State/Province dropdowns, plus custom City/Town text. Street and Postcode remain text.
