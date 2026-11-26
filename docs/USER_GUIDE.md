# Q-App user guide

This repository guide points to the maintained task guides. It covers the current Base modules and Advanced Roles workflow. Available modules, record access and stage requirements depend on organization configuration.

## Workspace and personal views

Check the active organization before working. Search and filter controls vary by module; Funnel search matches the funnel name. Use **Views → Save current view** to save personal filters, sorting, columns and page size. Select a saved view to set it as default, rename, duplicate or delete it.

Read [Workspace and personal views](user-guide/01-workspace-and-views.md) and [Quick start by role](user-guide/quick-start.md).

## Leads and conversion

Create a lead with its contact name, company, valid email, optional phone, source and status. The creator receives ownership. Disqualification requires a typed reason; there is no dedicated restore-to-Contacted action. Converted status is set through conversion, not ordinary editing.

Conversion links or creates an Account, creates a Contact, and the current form creates an Opportunity and its first Funnel at 0e. Sales Admin confirms the Account, then the requester's reporting Sales Manager approves; no linked records are created while pending. For a requester with final approval permission and no superior, Sales Admin's confirmation completes the conversion. Disqualified and already Converted leads cannot convert.

Read [Leads and conversion](gitbook-documentation/02-leads-management.md).

## Accounts and contacts

Accounts hold company details, billing address, currency and related records. A manually created account can generate its code when blank; for a new account in lead conversion, Sales Admin assigns a 2–6 character alphanumeric code during review. Contacts belong to accounts; manual contact creation permits an optional email, while conversion requires one.

Reseller accounts and contacts are shared master data within the entity; this does not expose other salespeople's transactions. Keep the Funnel under the end user and choose the actual quotation **Bill To** and its **Attention** contact. Review the saved billing snapshot before sending.

Read [Accounts and contacts](gitbook-documentation/03-accounts-and-contacts.md).

## Opportunities and Funnel

An Opportunity holds shared qualification and budget context; its Funnels hold individual pursuit stages and quotation links. Standard stages are 0e Identified, 1d Qualified, 2c Proposal, 3b Negotiation, 4a Commit, Closed Won, Closed Lost and KIV.

Complete PPVVC and operational fields on the appropriate record. Forward moves check configured earlier-stage fields; Won and board workflows have qualification exceptions. Open-stage rollback skips forward field gates. Won and Lost are terminal.

A new standalone Funnel (**Submit Funnel**) needs reporting-manager approval. Stage approval follows a fixed rule: moving back to an earlier stage (including reopening KIV) and moving from below 4a into 4a or later, or to Won, need manager approval. Other forward moves below 4a, and moves to Lost or KIV, apply directly; the reporting manager sees direct moves in **Recent Funnel stage changes** on the Approvals page. Moving into 4a or Won requires a Project Code and Payment Milestones. A member with **Approve stage advances** and no manager above them acts directly.

Read the [stage requirements and exceptions](gitbook-documentation/04-opportunities-and-funnel.md#fields-and-gates-by-stage) before moving a stage.

## Quotations and revisions

Draft quotations support catalog or custom lines, quantities, prices, currency-amount discounts, tax settings and terms. Review currency rather than assuming product prices are converted. Template selection comes from account/organization configuration.

Submit a Draft for approval, or approve directly when eligible under the shared manager policy. Approved quotations can be sent or returned to Draft; Pending Approval quotations can be recalled by an authorized editor. **Send** records sending and freezes the applicable tax rate; it does not email the customer. Customer acceptance is a separate action and does not close the Funnel.

Duplication creates a new non-primary Draft in the same Funnel. Eligible historical quotations can create linked Draft revisions. Each copy requires its own approval. Deletion retains issued numbering: deleted versions and running numbers are never recycled. Accepted quotations cannot be deleted.

Open **Preview → Download PDF**, or use **Print** and the browser's Save as PDF option. Check the final recipient, number, currency, tax, totals and terms before sharing.

Read [Quotations and revisions](gitbook-documentation/05-quotations-and-revisions.md).

## Payment milestones

Payment Milestones are prepared from the primary quotation when the Funnel advances into 4a or Closed Won, and must equal the quotation net amount excluding tax. New milestones start **Pending invoicing**. **Mark invoiced** requires an accepted quotation, a Funnel at 4a or Closed Won and the required permission; use it after actual billing. This cannot be reversed and does not generate an invoice or record payment.

Read [Payment milestones](gitbook-documentation/06-payment-milestones.md).

## Approvals, roles and settings

**Sales → Approvals** has Needs my review and My requests tabs for lead conversions, quotations, New Funnels, Funnel stages, record voids and earlier funnel voids. Matching approval permission and an eligible reporting relationship determine review authority. Managers with a superior still request approval; a missing manager alone does not create an exemption. Lead conversions first go to the Sales Admin review pool to confirm the Account.

Eight default roles are Owner, Admin, Sales Admin, Developer, Manager, Senior Rep, Rep and Viewer. System roles are fixed; custom roles can be configured and combined. Permissions add together. Account ownership is distinct from the Owner role.

Read [Approvals inbox](gitbook-documentation/08-approvals-inbox.md), [Roles and RBAC](gitbook-documentation/roles-and-rbac.md) and [Administration and settings](gitbook-documentation/09-admin-and-settings.md).

## Reference and help

* [Terminology](gitbook-reference/terminology.md)
* [Stages and statuses](gitbook-reference/stages-and-statuses.md)
* [Documents, actions and approval](gitbook-reference/documents-and-actions.md)
* [Permissions and approval routing](gitbook-reference/permissions-and-approvals.md)
* [Troubleshooting](gitbook-documentation/help-center/troubleshooting.md)

Projects, Sales Orders, Forecast and other optional modules depend on enabled capabilities. This Base guide does not prescribe their separate delivery, procurement or finance workflows.
