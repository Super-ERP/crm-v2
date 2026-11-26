ALTER TABLE lead_conversion_approval_requests
  ADD COLUMN account_confirmed_by text,
  ADD COLUMN account_confirmed_at timestamptz,
  ADD COLUMN reviewed_account_code text;
--> statement-breakpoint
INSERT INTO permissions (key,description) VALUES ('lead.convert.manager_approve','Give final sales manager approval for lead conversions') ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.is_system AND r.name IN ('Owner','Admin','Manager') AND p.key='lead.convert.manager_approve'
ON CONFLICT (role_id,permission_id) DO NOTHING;
