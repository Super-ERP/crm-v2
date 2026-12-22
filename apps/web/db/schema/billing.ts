import {
  pgTable,
  pgEnum,
  uuid,
  text,
  numeric,
  date,
  integer,
  boolean,
  index,
  foreignKey,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { organization } from "./auth"
import { accounts } from "./crm"
import { funnels } from "./pipeline"
import { quotations, quotationLineItems } from "./quotations"
import { opportunityProducts } from "./deferred-objects"
import { timestamps, softDelete } from "./_helpers"

export const paymentMilestoneStatus = pgEnum("payment_milestone_status", [
  "pending_invoicing",
  "invoiced",
])

/**
 * A payment milestone on a delivery project. Milestones reconcile to the
 * PROJECT's value (see allocatedTotal in projects/actions.ts — the sum of
 * milestone amounts may never exceed it, and the value may never drop below
 * what's allocated). `quotationId` records which quotation a milestone bills
 * against for traceability, but the project value — seeded from the accepted
 * quote's net and thereafter owned by the project — is the reconciliation
 * baseline. Invoice/payment documents are independent finance records. The
 * milestone status only records Pending invoicing/Invoiced state; legacy invoice
 * columns are retained for historical reads and are never written by CRM
 * actions.
 */
export const paymentMilestones = pgTable(
  "payment_milestones",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  // Nullable: legacy column retained for lossless migration compatibility (0000–0134).
  // The retired `projects` Drizzle schema module is intentionally omitted in clean CRM;
  // the underlying FK constraint remains enforced in PostgreSQL.
  projectId: uuid("project_id"),
  /** Funnel this milestone belongs to (Salesforce Payment_Milestone.Funnels__c). */
  funnelId: uuid("funnel_id").references(() => funnels.id, { onDelete: "cascade" }),
  /** Client account / subaccount this milestone bills against. */
  accountId: uuid("account_id"),
  /** Funnel product list item this milestone optionally references. */
  opportunityProductId: uuid("opportunity_product_id").references(() => opportunityProducts.id, {
    onDelete: "set null",
  }),
  /** The quotation this milestone bills against (the project's value source). */
  quotationId: uuid("quotation_id").references(() => quotations.id, {
    onDelete: "set null",
  }),
  quotationLineItemId: uuid("quotation_line_item_id").references(() => quotationLineItems.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  /** User-facing optional notes, distinct from `title`. */
  description: text("description"),
  /** Hidden internal identifier (`{projectCode}-{slugified title}`) — never
   *  rendered in the UI; reporting/reference only. Null for milestones
   *  created before this field existed or with no resolvable project code. */
  name: text("name"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
  dueDate: date("due_date"),
  status: paymentMilestoneStatus("status").notNull().default("pending_invoicing"),
  sortOrder: integer("sort_order").notNull().default(0),
  /** Explicit billing schedule period; nullable only for historical rows. */
  expectedInvoiceMonth: text("expected_invoice_month"),
  expectedInvoiceYear: integer("expected_invoice_year"),
  // Deprecated Salesforce invoice snapshot fields. Read-only compatibility
  // columns: new application flows must not write or expose them.
  splitPercentage: numeric("split_percentage", { precision: 6, scale: 2 }),
  invoiceNumber: text("invoice_number"),
  invoiceDate: date("invoice_date"),
  soNumber: text("so_number"),
  productCategory: text("product_category"),
  productSubcategory: text("product_subcategory"),
  isDefault: boolean("is_default").notNull().default(false),
  ...timestamps,
    ...softDelete,
  },
  (t) => [
    index("payment_milestones_quotation_line_idx").on(t.quotationLineItemId),
    index("payment_milestones_project_idx").on(t.projectId),
    index("payment_milestones_funnel_idx").on(t.tenantId, t.funnelId),
    foreignKey({
      columns: [t.tenantId, t.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "payment_milestones_tenant_account_fk",
    }).onDelete("restrict"),
    index("payment_milestones_account_idx")
      .on(t.tenantId, t.accountId)
      .where(sql`${t.accountId} IS NOT NULL`),
    index("payment_milestones_opportunity_product_idx")
      .on(t.opportunityProductId)
      .where(sql`${t.opportunityProductId} IS NOT NULL`),
  ]
)
