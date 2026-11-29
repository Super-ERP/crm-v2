CREATE TABLE funnel_creation_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id text NOT NULL REFERENCES organization(id),
 requester text NOT NULL REFERENCES member(id), route_member text REFERENCES member(id), input jsonb NOT NULL, status approval_status NOT NULL DEFAULT 'pending',
 decided_by text REFERENCES member(id), decision_note text, funnel_id uuid REFERENCES funnels(id), requested_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
--> statement-breakpoint
CREATE INDEX funnel_creation_pending ON funnel_creation_requests(tenant_id,requester,requested_at) WHERE status='pending';
--> statement-breakpoint
ALTER TABLE funnel_creation_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE funnel_creation_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON funnel_creation_requests USING (tenant_id=current_setting('app.current_tenant',true)) WITH CHECK (tenant_id=current_setting('app.current_tenant',true));
--> statement-breakpoint
ALTER TABLE funnel_stage_history ADD COLUMN notified_manager_id text REFERENCES member(id) ON DELETE SET NULL;
