-- Allow Salespeople (Rep and Senior Rep) to Mark as Won on Sent, non-lapsed quotations
-- (direct from 4a with Proof of Purchase; routed for manager approval if below 4a).
INSERT INTO role_permissions(tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id
FROM roles r
JOIN permissions p ON p.key='quotation.accept'
WHERE r.is_system AND lower(trim(r.name)) IN ('rep','senior rep')
ON CONFLICT(role_id,permission_id) DO NOTHING;
