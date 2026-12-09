import {
  bigint,
  index,
  integer,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { user } from "./auth"

export const deploymentSeatReservationStatus = pgEnum("deployment_seat_reservation_status", [
  "reserved",
  "released",
  "consumed",
  "expired",
])

/** Singleton deployment-wide access, seat limit, and enabled feature modules. */
export const deploymentSettings = pgTable("deployment_settings", {
  singleton: smallint("singleton").primaryKey().default(1),
  serviceMode: text("service_mode")
    .$type<"active" | "read_only" | "maintenance">()
    .notNull()
    .default("active"),
  maintenanceMessage: text("maintenance_message"),
  seatLimit: integer("seat_limit"),
  moduleIds: text("module_ids")
    .array()
    .notNull()
    .default(sql`ARRAY['advancedRoles', 'documentation']::text[]`),
  revision: bigint("revision", { mode: "number" }).notNull().default(1),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

/** One row per invitation; duplicate identities consume one deployment seat. */
export const deploymentSeatReservations = pgTable(
  "deployment_seat_reservations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invitationId: text("invitation_id").notNull(),
    normalizedEmail: text("normalized_email").notNull(),
    status: deploymentSeatReservationStatus("status").notNull().default("reserved"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    consumedUserId: text("consumed_user_id").references(() => user.id, { onDelete: "set null" }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("deployment_seat_reservations_invitation_uq").on(table.invitationId),
    index("deployment_seat_reservations_live_identity_idx").on(
      table.status,
      table.expiresAt,
      table.normalizedEmail,
    ),
  ],
)

/** Stable deployment-wide serialization mutex; contains no identity data. */
export const deploymentSeatState = pgTable("deployment_seat_state", {
  singleton: smallint("singleton").primaryKey().default(1),
  lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

/** Privileged migrator-owned bootstrap configuration; never readable by crm_app. */
export const deploymentBootstrapState = pgTable("deployment_bootstrap_state", {
  singleton: smallint("singleton").primaryKey().default(1),
  configuredOwnerEmail: text("configured_owner_email"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

/** Privileged migrator-published proof of the schema version actually applied. */
export const deploymentRuntimeMetadata = pgTable("deployment_runtime_metadata", {
  singleton: smallint("singleton").primaryKey().default(1),
  migrationVersion: text("migration_version").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
})
