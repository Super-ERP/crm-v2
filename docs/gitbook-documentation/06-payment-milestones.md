---
description: Plan billing events and record when confirmed milestones have been invoiced.
icon: calendar
---

# Payment milestones

Plan billing events and record when confirmed milestones have been invoiced.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#payment-milestone).

## On this page

* [Set up milestones](#setting-up-milestones)
* [Understand statuses](#milestone-statuses)
* [Record billing](#managing-milestones)

---

## Purpose of Payment Milestones

**Payment Milestones** are commercial planning records that break down deal value into distinct billing events (e.g., *Deposit, Delivery, UAT Acceptance, Final Retainer*).

{% hint style="info" %}
**Planning & Operational Role**: Payment milestones in Q-App serve as commercial billing indicators and cashflow planners. They are intentionally decoupled from automated ERP invoice generation, allowing finance teams to coordinate billing according to contractual milestones.
{% endhint %}

---

## Setting Up Milestones

The Funnel's **Payment Milestones** tab is shown to users with **View payment milestones**, at any stage, so a payment plan prepared before 4a is visible there. Adding milestones directly on the Funnel, splitting and **Mark invoiced** require **Add / edit / delete payment milestones** and an eligible Funnel: its quotation is customer Accepted and its stage is 4a or Closed Won.

{% stepper %}
{% step %}

#### Open the eligible Funnel

Open **Sales → Funnel**, select the deal, then open its **Payment Milestones** tab. You need milestone-management permission to add or edit rows. When the Funnel has a primary quotation, the tab links to it and **Edit payment plan** opens the plan on that quotation's **Payment Milestones** tab; see [Billing schedules](#billing-schedules-and-invoice-forecast-periods). The direct steps below apply to a Funnel without a primary quotation.

{% endstep %}
{% step %}

#### Add a milestone

In the **Payment Milestones** tab, click **Add milestone**. A new row opens for you to fill in; nothing is saved until you choose **Save milestone**. Add one milestone at a time.

{% endstep %}
{% step %}

#### Edit the new row

Enter:

* **Milestone** title: e.g., *"1st Payment: 30% Advance Deposit upon PO"*.
* **Amount**: A positive currency amount, excluding tax. Calculate a percentage into an amount before entering it; the schedule does not offer a percentage field.
* **Expected invoice** month and year.
* **Remarks** (optional): describe the billing condition, such as Contract Execution or UAT Sign-off. This is planning text, not an automated trigger.

A new milestone is saved without a due date. After saving, use **Edit milestone** on the row (or the milestone detail page) to set the **Payment due date**.

{% endstep %}
{% step %}

#### Verify the saved schedule

Check the resulting title, amount and expected invoice period. Adding a row does not allocate the remaining deal value automatically. Review the allocated total against the accepted quotation’s net value before recording billing.

{% endstep %}
{% endstepper %}

---

## Creating a schedule and splitting

Stage changes, quotation changes, project creation and sales-order approval do not create milestones automatically. Eligible funnels without a schedule show **Payment schedule not configured**. On a Funnel without a primary quotation, use **Create payment schedule** to enter at least two titled amounts totaling the full net value of the Accepted quotation (after discounts, excluding tax), or add a single milestone directly. Set due dates after setup.

**Split payment** is available for one uninvoiced milestone matching the full current value. An individual uninvoiced row can also be split with **More actions → Split milestone**. Invoiced milestones cannot be split.

## The Milestone Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PendingInvoicing: Explicit setup after acceptance at 4a or Won
    PendingInvoicing --> Invoiced: User records billing
```

Closing the funnel Won does not change milestone status. Moving below 4a, to Lost or to On Hold hides the active schedule and blocks new invoicing. Historical invoiced milestones remain accessible from Sales → Payment Milestones under the usual ownership rules.

### Milestone Statuses

| Status | Meaning | How it is Set |
| :--- | :--- | :--- |
| **Pending invoicing** | An agreed payment milestone awaiting invoicing. | Explicit schedule creation. |
| **Invoiced** | The invoice has been issued for this phase. | An authorized user chooses **Mark invoiced**. |

Existing Planned/Won rows migrate to Pending invoicing without changing their amounts or invoice history. Ineligible legacy schedules remain stored but hidden until eligible; review the agreed amounts before invoicing.

---

## Managing milestones

{% stepper %}
{% step %}

#### Find the milestone

Open **Sales → Payment Milestones** to find the billing event and check its current status, amount, due date, and linked funnel.

{% endstep %}
{% step %}

#### Review the payment schedule

Open the linked funnel's **Payment Milestones** tab to review its payment schedule.

{% endstep %}
{% step %}

#### Edit supported planning fields

Users with milestone-management permission can edit supported planning fields. Amounts on an Invoiced milestone are locked.

{% endstep %}
{% step %}

#### Understand the billing transition

After billing, the supported manual status transition is **Pending invoicing → Invoiced**. There is no reverse transition.

{% endstep %}
{% endstepper %}

{% hint style="info" %}
**Record billing:** use **Mark invoiced** on the milestone detail page, or in the row's **More actions** menu on the Funnel's payment schedule. The action requires milestone-management permission and an eligible schedule; clicking a status badge does not change it.
{% endhint %}

**Finance SO number:** when editing a milestone on its detail page, you can record the Finance SO number (up to 100 characters). A milestone with an SO number is treated like an invoiced milestone when it is voided.

**Check the result:** confirm the status saved as Invoiced after an authorized update. Keep the invoice and billing reference in your billing system; a milestone status change does not issue an invoice or receipt.

## Continue

* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)

## Void instead of deleting history

Select **More actions → Void…** on a milestone row or in its detail header. The record and invoice snapshot are retained after approval and stop consuming active project/quotation allocation. Invoiced or legacy-invoice milestones require an authorised financial reversal reviewer, and any linked live finance documents must be resolved first. Voiding a schedule does not cancel an external invoice or refund money. Splitting a schedule preserves archived rows. See [Void records](07-void-records.md).

## Planning amounts versus finance documents

Milestone amounts use their linked quotation, Funnel or Project currency consistently in lists and details. **Mark invoiced** records planning progress only: it does not create an invoice, verify an invoice or record payment. Finance documents and receipts are managed in Billing.

Billing displays document totals in their recorded currency. Historical finance documents do not have separately recorded tax components, so they are not presented as a net completion percentage of Project value. **Received** sums issued receipts, including partial receipts, rather than the face value of invoices marked settled. The balance subtracts receipts and credit notes; a negative balance means credit. Sales Order context is labelled **Current project value (excl. tax)**, not an invented historical approved amount. New sale document party defaults use the source quotation's Bill To context; explicit entries and existing documents are preserved.


## Billing schedules and invoice forecast periods

The primary quotation has a **Payment milestones** tab, linked both ways to individual payment milestones. Each row records a planned amount excluding tax, expected invoice month and year, and an optional originating quotation product line. One product line can have several billing rows for instalments. These periods are available in table filters and CSV exports. Preparing a schedule does not issue an invoice.

An uninvoiced row can be split while preserving its total and source. Rows with invoice or financial history retain their identities, amounts and sources; only forecast month/year metadata may be corrected. Historical rows linked to an older quotation keep that source. Ordinary draft quotation saves preserve product line IDs; a product line used by the schedule must be reassigned before removal.

### Checking the payment plan

Quotation Related and the Funnel Payment Milestones tab open the linked plan, including when no rows exist yet. Each row identifies its quotation item and expected invoice month/year; expand linkage details for longer descriptions. One quotation item can be split across several milestones.

The plan total must equal the quotation net amount excluding tax, in its own currency. The balance is shown while editing, and an unallocated or excess amount prevents saving. Required row details must also be complete. Existing record permissions and stage eligibility still apply.

### Start from quotation items

Choose **Create payment plan** on the primary quotation's **Payment Milestones** tab. The draft starts with one milestone for each positive-value quotation item, using its net amount after an allocated share of any quotation-level discount. Enter an expected invoice month and year on every row.

Use a row's **Split** action to divide it into instalments linked to the same quotation item. Adjust titles, amounts and invoice periods as needed. Each item's instalments must match that item's allocated net, and the entire plan must match quotation net excluding tax. **Save payment plan** checks both. Existing invoices/finance history protect amounts and source links; permitted forecast-period corrections remain available.

From a Funnel's **Payment Milestones** tab, **Edit payment plan** opens the same workspace for financial changes. Standalone Project schedules and legacy records without quotation-item detail retain their existing workflows.
