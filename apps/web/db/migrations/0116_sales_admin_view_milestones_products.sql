-- Sales Admin opens Funnels (to enter Project Codes and create Funnels for
-- Sales), reviews payment milestone voids and checks products on quotations.
-- Each needs read access it was missing. View only; no edit rights.
INSERT INTO role_permissions(tenant_id, role_id, permission_id)
SELECT r.tenant_id, r.id, p.id
FROM roles r JOIN permissions p ON p.key IN ('payment_milestone.view', 'product.view')
WHERE r.is_system AND lower(trim(r.name)) = 'sales admin'
ON CONFLICT(role_id, permission_id) DO NOTHING;
