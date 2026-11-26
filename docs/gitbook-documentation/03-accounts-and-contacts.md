---
description: Maintain the companies and people involved in your deals.
icon: address-book
---

# Accounts and contacts

Maintain the companies and people involved in your deals.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#account).

## On this page

* [Create an account](#creating-an-account)
* [Create a contact](#creating-a-contact)

---

## Accounts

An **Account** represents an enterprise customer, client, partner, or reseller. It serves as the parent container for all commercial interactions, including contacts, active opportunities, and quotations.

### Creating an Account
Accounts are usually created automatically during **Lead Conversion**, but can also be created manually:

{% stepper %}
{% step %}

#### Open Accounts

Navigate to **CRM → Accounts** in the sidebar.

{% endstep %}
{% step %}

#### Start a new account

Click **New account**.

{% endstep %}
{% step %}

#### Enter company details

Fill in the organization details:

* **Name** (required): Official registered company name. An account with the same name blocks creation.
* **Account code** (required): Manual identifier, unique within the organization: 2–6 letters or digits (e.g., `ACME01`). Only members with **Assign and edit account codes (Sales Admin)** can assign or change it; by default these are Owner, Admin and Sales Admin. Without it you cannot create an account manually. Sales users request new accounts through Lead conversion review.
* **Company registration number**: The SSM number. An account with the same number blocks creation.
* **Type**: Select **Client (end user)** or **Reseller (channel)**. A reseller can also have a **Default end user (optional)**.
* **Parent account** and **Industry**: Optional.
* **Currency** (required): Select one of the currencies configured for your workspace.
* **Office phone & Website**: Primary office contact channels.
* **Billing address**: Address lines, Country (required), State/Province, City/Town and Postcode.

You become the account owner. Change the owner later from the account detail page.

{% endstep %}
{% step %}

#### Save the account

Click **Create account**.

{% endstep %}
{% endstepper %}

{% hint style="warning" %}
**Currency Configuration**: Every Account must have an assigned ISO currency. This supplies a default for related sales records. Review the currency on each Funnel and quotation: quotations can use another supported currency, and selecting Bill To does not convert prices.
{% endhint %}

### The Account Overview
Opening any Account presents a comprehensive 360-degree customer view:

* **Related-record counts**: Contacts, Opportunities, Funnels, Quotations and Child accounts; Projects appears when enabled.
* **Contacts**: All stakeholders associated with this organization.
* **Opportunities & Funnels**: Historical and currently active sales pursuits.
* **Quotations**: All generated commercial proposals and revision histories.
* **Activity Stream**: An audit log showing recent updates, stage advances, and notes.

### Edit account details

Account details open in **view mode**: values are read-only, and linked records open their corresponding pages.

Account details appear once, in the left-hand card. Click **Edit** in the header of that card to enable pencil controls in the existing field positions. The right side contains related records, activity and documents; there is no duplicate Details tab. Click a field to change it. **Type** lets you switch between **Client** and **Reseller**; switching to Client clears the optional default end-user link. Owner, parent, currency, contact details and billing address remain editable. Code is editable only with **Assign and edit account codes (Sales Admin)**. The layout stays the same; there is no replacement edit form.

Changes remain in one local draft until **Save changes**. **Cancel** discards the draft. Validation failures keep edit mode and the draft available for correction. Leaving with unsaved changes prompts before discarding; saving disables the controls. Changing the owner transfers related contacts and sales records under the existing ownership rules. The Accounts list’s **Edit** action opens this same mode; the record header offers **More (⋯) → Void**, without repeated Void buttons on list rows. Creating an account still uses the creation dialog.

Editing requires account-update permission plus ownership or authorized management access. Shared reseller visibility alone does not allow editing. System and historical values remain read-only.

### Shared resellers and billing relationships

Users with **Create contacts** permission can add contacts to a reseller account in the same entity without changing its owner. The new contact inherits the account owner and creation is audited. Editing remains ownership-restricted; removal now uses the reviewed Void workflow with record access rechecked. Only the account owner or an authorized manager/administrator can set a primary contact. Ordinary client accounts still require ownership or authorized management access.

Reseller accounts and their contacts are shared within the entity so account managers can select them when preparing quotations. Viewing a reseller does not grant permission to change its account data or view other salespeople's Funnels, Opportunities, Projects or Quotations.

A reseller can serve several end users, and an end user can receive quotations through several resellers. Select the actual **Bill To** account on each quotation. The account's **Default end user (optional)** field is a legacy convenience; it does not restrict the quotation's billing relationships. You can create a reseller without filling this field.

Keep the Funnel under the end user and retain the responsible salesperson's ownership. See [quotation billing](05-quotations-and-revisions.md#bill-to-when-quoting-through-a-reseller).

### Billing addresses and quotation snapshots

Maintain the billing address on the account that will receive the quotation. For a reseller sale, this is the **Bill To reseller**, even though the Funnel stays under the end user. A blank address does not require a new Funnel or account-owner transfer. There is no separate quotation-address input.

Saving a new quotation or an editable Draft captures the selected billing account and contact. Updating the account alone does not rewrite an issued quotation. For a Draft, save it again and check Preview; for Pending Approval or Approved, use Recall to Draft or Return to Draft where permitted, then save and obtain approval again. For a Sent quotation, use an eligible revision. Always inspect the PDF before sharing.

Some imported accounts have blank addresses. A blank CRM field does not prove the old Salesforce record had no address: available exports may hold billing text in Contract or account-history records. Support can review those sources and report conflicts. Keep manually corrected addresses; do not overwrite them with an unverified historical address. See [Missing account or quotation address](help-center/troubleshooting.md#an-account-or-quotation-address-is-missing).

### Changing the account owner

Edit **Account owner** on the account detail page to transfer responsibility. Active contacts, Opportunities, Funnels, Projects and Contracts under the account receive the new owner in the same transaction. Quotations and payment milestones inherit access through their Funnel.

Pending stage requests are cancelled, and pending quotations return to Draft with a resubmission explanation. The new account owner can submit them again so approval reaches their eligible reporting manager. Completed approval decisions remain historical records.

---

## Contacts

A **Contact** represents an individual stakeholder employed by an Account (e.g., procurement officer, project manager, technical lead, or executive sponsor).

### Creating a Contact

{% stepper %}
{% step %}

#### Open Contacts

Navigate to **CRM → Contacts** and click **New contact** (or click **Add contact** on an Account's **Contacts** tab).

{% endstep %}
{% step %}

#### Enter stakeholder details

Enter the stakeholder's information:

* **Account** (required): The parent company this contact belongs to.
* **First name** (required) and **Last name** (optional)
* **Title**: (e.g., *Head of IT, Procurement Director, CFO*)
* **Department**: Optional.
* **Email**: Optional on the manual contact form; required for lead conversion.
* **Phone**: Direct office or mobile line.
* **Primary contact for this account**: Toggle on if this individual is the primary point of contact for proposals and invoice attention. Turning it on clears the previous primary contact.

{% endstep %}
{% step %}

#### Save the contact

Click **Create contact**.

{% endstep %}
{% endstepper %}

### Using Contacts in Sales Workflows
When generating quotations or advancing sales stages:

* The quotation's **Attention** choices belong to its selected **Bill To** company. An available primary contact may supply the default; check it before saving. Changing Bill To clears the old selection and loads that company's contacts.
* Contacts can be assigned as the **Power Sponsor** during opportunity qualification.

## Project codes

Account and Contact details include a **Project codes** panel, independently of the optional Projects module. An account or contact can relate to several sales pursuits, so there is no single project-code field that overwrites those relationships.

Accounts show codes from their end-user funnels and, when you can view quotations, funnels whose quotations bill that account. Contacts show explicit funnel/opportunity contact relationships and, when quotation viewing is permitted, quotation attention-contact links. Merely sharing a company does not assign all its project codes to a contact.

The **Project codes** tab in the existing related-record block shows one main clickable Project code per funnel, with a quieter **Cross-deal reference** only when the Salesforce reference differs. The internal CRM code is used as the main code only when no original Project code exists. Funnel and Opportunity links remain available. Accessible open and Closed Won Funnels contribute assigned codes immediately. It is paginated and respects sales-record ownership/team scope, including on shared reseller accounts. Seeing a reseller account does not reveal other salespeople's project-code relationships.

### Open a project code

Active project codes are clickable: open one to see its connected sales records. Assigned codes appear for accessible open or Closed Won Funnels, including before 4a. The **Sales → Project Codes** directory and the **Project Codes** group in global search are available without the Projects module. See [Project codes across sales records](04-opportunities-and-funnel.md#project-codes-across-sales-records).

## Continue

* [Opportunities & sales funnel](04-opportunities-and-funnel.md)
* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)

## Reviewed archive / Void

Use **Void** for a reviewed archive of an account or contact. Active child accounts, contacts, deals, projects, contracts and Bill To references must be resolved before an account can be archived. Contacts referenced by live quotations or opportunity/funnel contacts must be reassigned or resolved first. Primary-contact designation must be removed or reassigned first. Shared reseller history is never cascaded away automatically. See [Void records](07-void-records.md).

### Address locations

Country and State/Province use searchable A–Z location selections. Select Country first; changing it clears State and City. City/Town accepts custom text (up to 120 characters). Street and Postcode also remain text fields.

Existing imported addresses remain readable. Changing Country or State requires a valid catalogue entry; City text can be updated independently. Country/State data uses GeoNames (CC BY 4.0).
