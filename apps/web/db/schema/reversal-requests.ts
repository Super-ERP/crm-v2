import { pgTable, uuid, text, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { organization, member } from "./auth"
import { funnels } from "./pipeline"

export const REVERSAL_KINDS = ["undo_won", "revert_invoiced"] as const
export type ReversalKind = (typeof REVERSAL_KINDS)[number]

export const REVERSAL_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const
export type ReversalStatus = (typeof REVERSAL_STATUSES)[number]

export const reversalRequests = pgTable(
  "reversal_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<ReversalKind>(),
    entityId: uuid("entity_id").notNull(),
    funnelId: uuid("funnel_id").references(() => funnels.id, { onDelete: "set null" }),
    requesterMemberId: text("requester_member_id")
      .notNull()
      .references(() => member.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("pending").$type<ReversalStatus>(),
    reason: text("reason").notNull(),
    decisionNote: text("decision_note"),
    decidedByMemberId: text("decided_by_member_id").references(() => member.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("reversal_requests_pending_uq")
      .on(t.tenantId, t.kind, t.entityId)
      .where(sql`${t.status} = 'pending'`),
    index("reversal_requests_tenant_status_created_idx").on(
      t.tenantId,
      t.status,
      t.createdAt
    ),
  ]
)
