import {
  pgTable,
  pgEnum,
  uuid,
  text,
  bigint,
  jsonb,
  timestamp,
  index,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { organization, member } from "./auth"
import { funnels, pipelineStages } from "./pipeline"
import { quotations } from "./quotations"
import { timestamps } from "./_helpers"
import type { WonRequestPayload } from "../../lib/quotation-won"

export const approvalStatus = pgEnum("approval_status", [
  "pending",
  "approved",
  "rejected",
  "cancelled",
])

export const funnelCreationRequests = pgTable("funnel_creation_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id").notNull().references(() => organization.id),
  requester: text("requester").notNull().references(() => member.id),
  /** Member whose reporting manager reviews the request: the Funnel owner when Sales Admin creates it for them. Null means the requester. */
  routeMember: text("route_member").references(() => member.id),
  input: jsonb("input").notNull(),
  status: approvalStatus("status").notNull().default("pending"),
  decidedBy: text("decided_by").references(() => member.id),
  approverMemberId: text("approver_member_id").references(() => member.id, { onDelete: "set null" }),
  decisionNote: text("decision_note"),
  funnelId: uuid("funnel_id").references(() => funnels.id),
  requestedAt: timestamp("requested_at", {withTimezone: true}).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", {withTimezone: true}),
})

export const attachableType = pgEnum("attachable_type", [
  "stage_approval_request",
  "quotation",
  // Legacy name: attaches to the FUNNEL (deal) table, not the newer
  // "opportunities" container — kept as-is since it's internal plumbing
  // never rendered to users. See "opportunity_container" for the container.
  "opportunity",
  "account",
  "lead",
  "person",
  "project",
  "sales_order",
  "finance_doc",
  "opportunity_container",
])

/** A request for reporting-manager sign-off to advance a gated stage. */
export const stageApprovalRequests = pgTable("stage_approval_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  funnelId: uuid("funnel_id")
    .notNull()
    .references(() => funnels.id, { onDelete: "cascade" }),
  requesterMemberId: text("requester_member_id")
    .notNull()
    .references(() => member.id, { onDelete: "cascade" }),
  fromStageId: uuid("from_stage_id").references(() => pipelineStages.id, {
    onDelete: "set null",
  }),
  targetStageId: uuid("target_stage_id")
    .notNull()
    .references(() => pipelineStages.id, { onDelete: "restrict" }),
  reason: text("reason").notNull(),
  status: approvalStatus("status").notNull().default("pending"),
  approverMemberId: text("approver_member_id").references(() => member.id, {
    onDelete: "set null",
  }),
  decisionNote: text("decision_note"),
  requestedAt: timestamp("requested_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  /** Mark as Won (JIE-113): the quotation to turn Won when this move is approved. */
  wonQuotationId: uuid("won_quotation_id").references(() => quotations.id, {
    onDelete: "set null",
  }),
  /** Mark as Won (JIE-113): date, proof and note applied on approval. */
  wonPayload: jsonb("won_payload").$type<WonRequestPayload>(),
  ...timestamps,
}, (t) => [
  index("stage_approval_requests_won_quotation_pending_idx")
    .on(t.wonQuotationId)
    .where(sql`${t.status} = 'pending'`),
])

/** Polymorphic file metadata. Bytes live in object storage / a mounted volume. */
export const attachments = pgTable(
  "attachments",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  attachableType: attachableType("attachable_type").notNull(),
  attachableId: uuid("attachable_id").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  byteSize: bigint("byte_size", { mode: "number" }).notNull(),
  storageKey: text("storage_key").notNull(),
  checksum: text("checksum"),
  uploadedByMemberId: text("uploaded_by_member_id").references(() => member.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attachments_tenant_attachable_idx").on(
      t.tenantId,
      t.attachableType,
      t.attachableId
    ),
  ]
)
