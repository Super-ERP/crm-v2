-- Allow Salespeople (Rep) to send their approved quotations to customers.
INSERT INTO role_permissions(tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id
FROM roles r
JOIN permissions p ON p.key='quotation.send'
WHERE r.is_system AND lower(trim(r.name))='rep'
ON CONFLICT(role_id,permission_id) DO NOTHING;
