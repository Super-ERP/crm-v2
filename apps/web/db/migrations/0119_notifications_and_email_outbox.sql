CREATE TABLE IF NOT EXISTS "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
  "recipient_member_id" text NOT NULL REFERENCES "member"("id") ON DELETE cascade,
  "actor_member_id" text REFERENCES "member"("id") ON DELETE set null,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "href" text NOT NULL,
  "entity_type" text,
  "entity_id" text,
  "read_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_recipient_created_idx"
  ON "notifications" ("tenant_id", "recipient_member_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_recipient_unread_idx"
  ON "notifications" ("tenant_id", "recipient_member_id", "read_at")
  WHERE "read_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "notifications";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notifications"
  USING ("tenant_id" = current_setting('app.current_tenant', true))
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant', true));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_outbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "organization"("id") ON DELETE cascade,
  "notification_id" uuid REFERENCES "notifications"("id") ON DELETE set null,
  "recipient_member_id" text REFERENCES "member"("id") ON DELETE set null,
  "recipient_email" text NOT NULL,
  "subject" text NOT NULL,
  "html_body" text NOT NULL,
  "text_body" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL CHECK ("status" IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 5 NOT NULL,
  "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sent_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_outbox_pending_idx"
  ON "email_outbox" ("tenant_id", "status", "next_attempt_at");
--> statement-breakpoint
ALTER TABLE "email_outbox" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "email_outbox" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "email_outbox";
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "email_outbox"
  USING ("tenant_id" = current_setting('app.current_tenant', true))
  WITH CHECK ("tenant_id" = current_setting('app.current_tenant', true));
--> statement-breakpoint
ALTER TABLE "funnel_creation_requests"
  ADD COLUMN IF NOT EXISTS "approver_member_id" text REFERENCES "member"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "funnel_stage_history_manager_idx"
  ON "funnel_stage_history" ("tenant_id", "notified_manager_id", "changed_at" DESC)
  WHERE "notified_manager_id" IS NOT NULL;
