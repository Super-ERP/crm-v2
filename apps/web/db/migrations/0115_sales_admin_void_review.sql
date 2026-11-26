-- Sales Admin reviews voids (as the permission labels state). Migrations 0102/0103
-- granted this to Sales Admin roles that existed then; tenants created later
-- were seeded from a template that omitted it. Align every system Sales Admin role.
INSERT INTO role_permissions(tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
FROM roles r JOIN permissions p ON p.key IN ('record.void.approve', 'funnel.void.approve')
WHERE r.is_system AND lower(trim(r.name)) = 'sales admin'
ON CONFLICT(role_id, permission_id) DO NOTHING;
