# CRM usability and access review · v1.2.204

**Decision:** Narrow domain auto-join roles first. Make high-impact changes and exports explain their scope before execution. Preserve everyday sales editing and existing record-level controls.

## Evidence and scope

Main task: a salesperson follows a lead through quotation and billing, while a reviewer controls exceptions and a finance user checks amounts. Reviewed the web application at the source tree shared by PR head be55ed7 and deployed main a7c1cbbb (empty tree diff). Production screenshot supplied for the funnel value. Used a local synthetic tenant for read-only route and layout checks. Restarted its stopped database for this review. No business records or production settings were edited.

58 page templates inventoried. Requested 56 routes per demo role (Admin and Sales). HTTP results below include redirects, streamed shells and permission notices. They do not establish permission to mutate. The unsampled documentation slug opens the external documentation site; the secondary quotation-preview alias re-exports the sampled preview implementation. Browser measurements cover six screens at 375 and 1440 CSS pixels. No page-level horizontal overflow in those 12 samples. The T3 browser sandbox was unavailable; used local Chrome. Four selected test suites passed, 33 tests total (record scope, project code permissions, table access and quotation approval actions). Role-specific writes, actual SSO enrolment, screen readers, production role assignments and financial postings were outside the exercised paths.

## Findings and acceptance checks

|Priority|Location and evidence|Recommended change|Verify|
|---|---|---|---|
|High · permission policy|Settings → Security → Auto-join. settings/constants.ts excludes only Owner. Admin is selectable and has wildcard permissions in lib/permissions.ts. lib/auth.ts resolves the configured role for a matching domain. This is configuration capability; production configuration was not inspected.|Use an explicit allowlist for automatic membership and grant elevated roles individually. Review existing configurations before rollout. Viewer also has workspace-wide record visibility, so choose the default by actual scope.|In an isolated tenant, confirm an ordinary role can join, the server rejects elevated defaults, and individual admin assignment still works.|
|High · access consistency|Security settings page checks TENANT_SETTINGS to show the auto-join card; updateAutoJoin checks TENANT_MANAGE_USERS to save it. A custom role can see controls it cannot save, or lack the controls needed for an authorized change.|Choose one explicit membership-policy permission and apply it to the settings reader, editor and write action.|Test settings-only, user-management-only, both and neither through UI and service.|
|Medium · sales decisions|Funnel deal value uses estimatedAmount before quoted net, even after a quotation exists. The supplied screenshot visibly cuts off the tax basis and repeats Estimated. SQL amount sorting compares nominal amounts across currencies (api-readers.ts around 954).|Offer separate Estimate and Primary quote net columns. Let sales pick a default view. Put the tax basis in the visible column heading or description. Offer currency grouping/filtering for comparisons.|Use an RM estimate, a different RM quote and a USD deal. Check list, board, sort and CSV without FX conversion.|
|Medium · record actions|Set primary writes on first click. It synchronizes the Funnel’s quoted value and product list. The success toast says it shifts forecast, whereas the button help says own forecast uses estimates. Undo appears only when a previous primary existed. See quotations/actions.ts and quotation-form.tsx onSetPrimary.|Show the old and new quote, quoted net and product impact before replacement. Correct the forecast wording. Keep drafts eligible as requested.|Try assigning the first primary, replacing an existing primary and cancelling. Compare Funnel products and quote net before and after.|
|Medium · bulk data use|The shared table exports every matching page with one click. The control reads Export; scope appears in a hover title. The demo Sales account was offered Export on contacts, quotations, billing and purchasing. Visibility alone does not prove cross-role leakage.|Use “Export matching rows” with row count and visible-column scope before large exports. Decide explicitly whether bulk export requires extra permission or logging for contact and finance lists.|Filter 35 rows to 12 across pages; compare the CSV fields and 12 permitted IDs as Rep and Admin.|
|Medium · finance terminology|Mark invoiced is a direct action in milestone row menus. Detail explains the status is planning progress and creates no billing document. The write path gates transitions and locks financial history (payment-milestones/actions.ts).|Use a consistent action label such as “Mark as invoiced in plan”. At the action, show a linked invoice if available, otherwise show that the change updates planning status only.|Exercise linked and unlinked demo milestones. Verify plan status, invoice evidence and resulting edit restrictions through both entry points.|
|Low · quotation component defaults|QuotationForm defaults its permission flags to true if a caller omits perms. The current quotation page supplies explicit capabilities and acceptQuotation checks permission, ownership, sent state, expiry and accepted siblings.|Require the permissions prop so a future detail page cannot accidentally present privileged buttons.|Type-check every caller; render read-only and sales roles and verify their visible controls.|
|Low · accessibility and navigation|The table suppresses pinned columns on mobile (data-table.tsx columnStyle). Page-level overflow checks passed, but a long row can lose its identifying column while scrolling within a wide table.|Test a sticky compact identifier or a persistent row-detail affordance on small screens.|Scroll the Bursa milestone table horizontally at 375 px and 200% zoom; identify the same row at the status column.|

**Policy choices:** confirm which roles may export customer details in bulk and which low-privilege role best fits SSO onboarding. Preserve any-stage quotation acceptance, shared project codes, and editable draft primaries. Those are explicit business requirements. The server already checks scope for quotation acceptance; the admin-only project-code tests passed. No unauthorized production action was demonstrated.

## Route inventory

Admin and Sales columns indicate the last available heading in the server-rendered response. A dash means no substantive heading was available. Selecting one sample per detail template avoids implying that every record state was tested.

|Path sampled|Admin|Sales|
|---|---|---|
|/|Dashboard|Dashboard|
|/accounts|Accounts|Accounts|
|/approvals|Approvals|Approvals|
|/audit|Audit log|Audit log|
|/billing|Billing|Billing|
|/dashboard|Dashboard|Dashboard|
|/documentation|Welcome to Q-App|Welcome to Q-App|
|/forecast|Forecast|Forecast|
|/funnel|Funnel|Funnel|
|/intercompany|Intercompany|Intercompany|
|/leads|Leads|Leads|
|/opportunities|Opportunities|Opportunities|
|/payment-milestones|Payment Milestones|Payment Milestones|
|/persons|Contacts|Contacts|
|/products|Products|Products|
|/project-codes|Project Codes|Project Codes|
|/project-codes/view|Project Codes|Project Codes|
|/projects|Projects|Projects|
|/projects/new|Projects|Projects|
|/purchasing|Purchasing|Purchasing|
|/quotations|Quotations|Quotations|
|/quotations/new|Quotations|Quotations|
|/sales-orders|Sales Orders|Sales Orders|
|/settings|—|—|
|/settings/access|Settings|—|
|/settings/billing|—|—|
|/settings/billing/invoicing|Settings|—|
|/settings/billing/numbering|Settings|—|
|/settings/billing/tax|Settings|Settings|
|/settings/documents|Settings|—|
|/settings/general|Settings|—|
|/settings/people|—|—|
|/settings/security|Settings|Settings|
|/settings/subscription|Settings|Settings|
|/settings/taxonomy|—|—|
|/settings/taxonomy/funnel-stages|Settings|—|
|/settings/taxonomy/industries|Settings|—|
|/settings/taxonomy/product-codes|Settings|—|
|/settings/taxonomy/project-natures|Settings|—|
|/sign-in|—|—|
|/tax-settings|—|—|
|/team|Team|Team|
|/team/roles|Team|Team|
|/accounts/[id]|Accounts|Accounts|
|/billing/[id]|Billing|Billing|
|/funnel/[id]|Funnel|Funnel|
|/leads/[id]|Leads|Leads|
|/leads/[id]/convert|Leads|Leads|
|/opportunities/[id]|Opportunities|Opportunities|
|/payment-milestones/[id]|Payment Milestones|Payment Milestones|
|/persons/[id]|Contacts|Contacts|
|/products/[id]|Products|Products|
|/projects/[id]|Projects|Projects|
|/quotations/[id]|Quotations|Quotations|
|/quotations/[id]/preview|Quotations|Quotations|
|/sales-orders/[id]|Sales Orders|Sales Orders|

## Design checklist ledger

Selected shared data tables (component), record detail (screen and edit flow), accessibility and spacing/grid (foundations). Scope is the shared patterns and the named samples. Dedicated journeys such as invitation, invoice posting and recovery need separate interactive reviews. Snapshot bfae71e507b1b7c03c12e0756402b60eb80f5d14. P = present for the cited sample; U = unverified; N = not applicable; F = partial. Browser evidence is local Chrome unless specified.

|Audit ID|Checklist item|Status|Location and evidence|
|---|---|---|---|
|web-app-data-table:01|Sortable columns|P|Shared table source; sortable headers expose aria-sort.|
|web-app-data-table:02|Column visibility and order|P|Shared table source; column controls and per-table saved layout.|
|web-app-data-table:03|Row selection and bulk actions|N|Bulk record changes are outside the reviewed single-record edit flows.|
|web-app-data-table:04|Row actions on hover|P|Milestone rows use a persistent overflow menu accessible without mouse hover.|
|web-app-data-table:05|Search and filter|P|Shared table search and active filter chips with labelled removal.|
|web-app-data-table:06|Pagination|P|Shared table source exposes row counts, page controls and page size.|
|web-app-data-table:07|Frozen columns|F|Desktop pinning is implemented; mobile disables it. See mobile identifier finding.|
|web-app-data-table:08|Export action|F|Export is available; all-page scope is disclosed in a title. See bulk data finding.|
|web-app-data-table:09|Empty and loading states|P|Shared table has loading and empty render branches.|
|web-app-single-item-detail:01|Clear title or identifier|P|Bursa Funnel screenshot and quotation detail show record identity.|
|web-app-single-item-detail:02|Status indicator (if applicable)|P|Funnel stage and quotation status combine labels and color.|
|web-app-single-item-detail:03|Key details section|F|Funnel details group fields but estimate precedence obscures quote context in list-to-detail journey. See sales decisions.|
|web-app-single-item-detail:04|Edit action|P|Shared record header exposes Edit, Save and Cancel according to state.|
|web-app-single-item-detail:05|Related items or activity|P|Funnel tabs and quotation links expose related records.|
|web-app-single-item-detail:06|Breadcrumb or back navigation|U|Returning to filtered list with scroll position preserved was not exercised.|
|web-app-single-item-detail:07|Destructive actions|P|Shared record header puts void in a separate menu with contextual targeting.|
|design-system-accessibility:01|Target conformance level|U|Formal product-wide conformance target not verified.|
|design-system-accessibility:02|Colour contrast standards|U|No measured theme contrast matrix.|
|design-system-accessibility:03|Focus indicator design|U|Shared button declares focus-visible styles; all controls and focus contrast unverified.|
|design-system-accessibility:04|Keyboard navigation patterns|U|Full keyboard journeys across menus, forms and sheets untested.|
|design-system-accessibility:05|ARIA pattern library|U|Sample table headers expose sort state; full widget pattern library unverified.|
|design-system-accessibility:06|Screen reader testing|U|VoiceOver and NVDA were not run.|
|design-system-accessibility:07|Accessibility annotations in design|U|Design annotation kit unavailable.|
|design-system-accessibility:08|Accessibility in contribution guidelines|U|Contribution enforcement not established by these checks.|
|design-system-spacing-and-grid:01|Spacing scale|U|Utility spacing present; full token coverage unverified.|
|design-system-spacing-and-grid:02|Semantic spacing tokens|U|Shared component classes observed; semantic token inventory unverified.|
|design-system-spacing-and-grid:03|Column grid|U|Six sampled pages fit both widths; full breakpoint grid specification unverified.|
|design-system-spacing-and-grid:04|Breakpoints|P|Forecast uses responsive grid classes; six screens sampled at two widths.|
|design-system-spacing-and-grid:05|Component vs layout spacing|U|No complete component versus layout token map.|
|design-system-spacing-and-grid:06|Density variants|U|Table density preferences not exercised.|
|design-system-spacing-and-grid:07|Baseline grid alignment|U|Baseline alignment at zoom and mixed font sizes unmeasured.|

31 selected, 31 reported. 12 P, 1 N, 3 F, 15 U. No unreported IDs. U rows above are outstanding verification. Next exercise keyboard-only funnel-to-quotation navigation, then measure contrast and test with a screen reader.
