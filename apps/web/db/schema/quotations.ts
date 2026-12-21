import {
  pgTable,
  jsonb,
  pgEnum,
  uuid,
  text,
  integer,
  boolean,
  numeric,
  char,
  date,
  AnyPgColumn,
  timestamp,
  unique,
  uniqueIndex,
  index,
  foreignKey,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { organization, member } from "./auth"
import { funnels } from "./pipeline"
import { products } from "./products"
import { persons, accounts } from "./crm"
import type { QuotationBillingSnapshot } from "../../lib/quotation-billing"
import { timestamps, softDelete } from "./_helpers"

export const quotationStatus = pgEnum("quotation_status", [
  "draft",
  "pending_approval",
  "approved",
  "sent",
  "won",
  "rejected",
  "expired",
  "void",
])

/** Tenant-scoped tax rates applied to quotations (services — no inventory). */
export const taxSettings = pgTable(
  "tax_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ratePercent: numeric("rate_percent", { precision: 6, scale: 3 }).notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("tax_settings_default_uq")
      .on(t.tenantId)
      .where(sql`${t.isDefault}`),
  ]
)

export type RealisationKind = "full" | "partial" | "addendum"

/** A priced proposal under an opportunity. One opportunity → many quotations. */
export const quotations = pgTable(
  "quotations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    funnelId: uuid("funnel_id")
      .notNull()
      .references(() => funnels.id, { onDelete: "cascade" }),
    revisionOfId: uuid("revision_of_id").references((): AnyPgColumn => quotations.id, {
      onDelete: "set null",
    }),
    quoteNumber: text("quote_number").notNull(),
    /** Independent numbering family; immutable across revisions. */
    seriesKey: text("series_key").notNull().default(""),
    version: integer("version").notNull().default(1),
    status: quotationStatus("status").notNull().default("draft"),
    /** Snapshot of `funnels.bom_version` when this quotation's items were pulled from BOM. */
    bomVersion: integer("bom_version"),
    /** Set when a later BOM edit affected this approved quotation and triggered a new draft revision. */
    bomSupersededAt: timestamp("bom_superseded_at", { withTimezone: true }),
    /** The newer quotation revision automatically created when BOM changed. */
    bomSupersededById: uuid("bom_superseded_by_id").references((): AnyPgColumn => quotations.id, {
      onDelete: "set null",
    }),
    /** How a Realised (`won`) quotation interacts with the Funnel's BOM. */
    realisationKind: text("realisation_kind"),
    approverMemberId: text("approver_member_id").references(() => member.id, {
      onDelete: "set null",
    }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    currency: char("currency", { length: 3 }).notNull().default("MYR"),
    /**
     * Project nature for this quote (code from tenant_settings.product_types).
     * Inherited from the funnel on create, editable thereafter, and later
     * snapshotted onto the project. Nullable until set.
     */
    projectNatureCode: text("product_type_code"),
    taxSettingId: uuid("tax_setting_id").references(() => taxSettings.id, {
      onDelete: "set null",
    }),
    taxRateSnapshot: numeric("tax_rate_snapshot", { precision: 6, scale: 3 }),
    /**
     * The tenant's tax-inclusive flag frozen onto the quote (stored totals are
     * already computed with it). Lets a non-draft quote render the correct
     * "Tax (incl./excl.)" label from its own snapshot instead of the live
     * tenant setting.
     */
    taxInclusive: boolean("tax_inclusive").notNull().default(false),
    subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull().default("0"),
    /** Whole-quote discount applied on top of line discounts; folded into total. */
    headerDiscount: numeric("header_discount", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    discountTotal: numeric("discount_total", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    taxTotal: numeric("tax_total", { precision: 14, scale: 2 }).notNull().default("0"),
    total: numeric("total", { precision: 14, scale: 2 }).notNull().default("0"),
    /** Quote issue date (Salesforce "Quote Date"). */
    quoteDate: date("quote_date"),
    validUntil: date("valid_until"),
    notes: text("notes"),
    /** Quote-specific billing party; null retains legacy funnel-account behavior. */
    billToAccountId: uuid("bill_to_account_id"),
    billingSnapshot: jsonb("billing_snapshot").$type<QuotationBillingSnapshot>(),
    /** Attention contact belongs to the quote bill-to account. */
    attentionContactId: uuid("attention_contact_id").references(() => persons.id, {
      onDelete: "set null",
    }),
    /** Editable delivery and payment-term snapshots copied from tenant settings. */
    delivery: text("delivery"),
    paymentTerm: text("payment_term"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("quotations_number_uq").on(t.tenantId, t.quoteNumber),
    foreignKey({
      columns: [t.tenantId, t.billToAccountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "quotations_tenant_bill_to_account_fk",
    }).onDelete("restrict"),
    index("quotations_bill_to_account_idx").on(t.tenantId, t.billToAccountId),
    index("quotations_revision_of_idx").on(t.revisionOfId),
    index("quotations_bom_superseded_by_idx")
      .on(t.bomSupersededById)
      .where(sql`${t.bomSupersededById} IS NOT NULL`),
    uniqueIndex("quotations_series_version_uq").on(t.tenantId, t.seriesKey, t.version),
  ]
)

/** A single billable service line. Pure description + price — no SKU/product link. */
export const quotationLineItems = pgTable(
  "quotation_line_items",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  quotationId: uuid("quotation_id")
    .notNull()
    .references(() => quotations.id, { onDelete: "cascade" }),
  /** Optional subaccount/client account this specific line item belongs to. */
  accountId: uuid("account_id"),
  /** Optional link to the standardised product this line was created from. */
  productId: uuid("product_id").references(() => products.id, {
    onDelete: "set null",
  }),
  /** Source Funnel BOM row (`opportunity_products.id`); FK enforced in SQL migration to avoid schema cycle. */
  opportunityProductId: uuid("opportunity_product_id"),
  /**
   * Project-nature code this line bills under (tenant picklist). A multi-nature
   * deal (License + PS + AMS…) tags each line so revenue can be split per
   * nature — the enabler for per-category invoicing. Nullable: an untagged
   * line falls under the quote's overall nature.
   */
  projectNatureCode: text("project_nature_code"),
  description: text("description").notNull(),
  /** Unit of measure snapshot (from the product, or free-text). */
  uom: text("uom"),
  quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull().default("1"),
  unitPrice: numeric("unit_price", { precision: 14, scale: 2 }).notNull().default("0"),
  /**
   * Absolute per-line discount (money), subtracted from qty × unit price.
   * Physical column is the legacy name `discount_percent` (kept to avoid a
   * destructive rename) but now holds an absolute amount, widened to (14,2).
   */
  discountAmount: numeric("discount_percent", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  taxSettingId: uuid("tax_setting_id").references(() => taxSettings.id, {
    onDelete: "set null",
  }),
  lineSubtotal: numeric("line_subtotal", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  lineTax: numeric("line_tax", { precision: 14, scale: 2 }).notNull().default("0"),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull().default("0"),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
  },
  (t) => [
    index("quotation_line_items_quotation_idx").on(t.quotationId),
    foreignKey({
      columns: [t.tenantId, t.accountId],
      foreignColumns: [accounts.tenantId, accounts.id],
      name: "quotation_line_items_tenant_account_fk",
    }).onDelete("restrict"),
    index("quotation_line_items_account_idx")
      .on(t.tenantId, t.accountId)
      .where(sql`${t.accountId} IS NOT NULL`),
  ]
)
