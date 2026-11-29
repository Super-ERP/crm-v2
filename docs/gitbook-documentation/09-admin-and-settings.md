---
description: Manage team access, custom roles, and organization defaults.
icon: gear
---

# Administration and settings

Manage team access, custom roles, and organization defaults.

**New to these terms?** Read the [terminology reference](https://jienweng.gitbook.io/q-app/reference/terminology#role-permission-and-enabled-module).

## On this page

* [Invite team members](#inviting-team-members)
* [Manage custom roles](#advanced-roles-and-permissions)
* [Configure settings](#tenant-settings)

---

## Team and roles

User administration requires **Manage users**, granted to Owner and Admin by default. Configure each salesperson’s reporting manager here for approval routing. Default System roles are fixed templates. Create custom roles to change the permission mix. See [Roles and RBAC](roles-and-rbac.md) for all eight defaults, including **Sales Admin**, and setup instructions. Lead conversion also needs at least one active Sales Admin (a member with **Review lead conversion accounts** and **Assign and edit account codes (Sales Admin)**) who is not the requester or the requester's Sales Manager.

### Inviting Team Members

{% stepper %}
{% step %}

#### Open Team and roles

Navigate to **Admin → Team & roles** in the sidebar.

{% endstep %}
{% step %}

#### Add a member

Click **Add member**.

{% endstep %}
{% step %}

#### Choose the initial role

Enter the member's email address and choose their initial role. Compare the available defaults in [Roles and RBAC](roles-and-rbac.md) before assigning access.

{% endstep %}
{% step %}

#### Review roles and reporting details

Click **Add member**. Once membership is available, use **Edit member** to review Roles and set Manager, then save. Multiple roles add permissions together.

{% endstep %}
{% endstepper %}

---

## Advanced Roles and permissions

Advanced Roles is enabled for this rollout. **Manage users** permits access to team and role pages; **Manage roles** is required to create custom roles and save their permissions. Owner and Admin have both by default. System roles cannot be renamed, deleted, or have their permission set changed.

Follow [Roles and RBAC](roles-and-rbac.md#set-up-rbac) to create a custom role, choose permissions, assign it to a member, configure their Manager, and verify access. This is the place to use a different permission mix instead of editing a default template.

---

## Tenant settings

Users with **Manage settings** permission (Owner and Admin by default) configure organization defaults under **Admin → Settings**:

### General Settings (`/settings/general`)

* **Entity name**: Official legal entity name.
* **Entity code**: Short code used in sales-order and project numbers.
* **Default currency**: Default financial currency for the tenant.
* **Fiscal year start month**: The organization’s fiscal-year calendar.
* **Default Country**: The organization’s default country.

### Taxonomy Settings (`/settings/taxonomy`)

* **Industries**: Maintain account industry choices.
* **Project Natures**: Maintain project-nature codes and names.
* **Product Categories**: Maintain categories and dependent subcategories.
* **Funnel Stages**: Configure stage code, kind, name, probability, sort order, forecast inclusion and **Required before entering this stage** fields. There is no per-stage approval setting; stage approval follows the fixed 4a rule in the Funnel guide.

The current Settings navigation has no Lead Sources or Lost Reasons editor.

### Document Settings (`/settings/documents`)

* **Delivery**: Default delivery text copied into new quotations. Existing quotations retain their snapshots.
* **Payment Term**: e.g., *"30 days from invoice date"*.
* Tax-inclusive pricing is configured in General; tax rates are maintained under **Settings → Billing → Tax**, with separate tax permissions. **Billing → Numbering** contains document-number configuration: the next quotation number and pad width (new quotations take numbers such as `Q-0123`; revisions add `-R1`), sales-order numbering, and the pad width for project codes in the format `{YY}-{Entity}-{Account}-{Nature}-{NNN}`.

### Funnel stages and custom fields

With **Manage settings**, open **Settings → Taxonomy → Funnel Stages**. Review each stage's required fields. Custom funnel fields can use text, number, date, checkbox, or dropdown inputs; configure their definitions before selecting them as stage requirements.

A required checkbox must be checked; budget presets require positive amounts. Required fields are evaluated on forward moves against stages earlier than the target. See [Fields and gates by stage](04-opportunities-and-funnel.md#fields-and-gates-by-stage) before changing the configuration.

**New-organization check:** the organization-creation path seeds stage names but currently leaves required-field lists empty. The standard database seed adds field lists separately. Do not assume a newly created organization has the matrix's gates enabled; inspect and save the intended requirements here. Won's own field list is currently not enforced on entry. Reopening from KIV counts as moving back, so it always needs manager approval unless the member is a top manager.

## Continue

* [Troubleshooting](help-center/troubleshooting.md)
* [Back to start](https://jienweng.gitbook.io/q-app)
