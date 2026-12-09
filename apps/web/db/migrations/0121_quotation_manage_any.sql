-- JIE-114 (decisions 2, 3, 5): Sales Admin and Admin edit quotations freely,
-- skip internal approval, and may send or win a quotation past Valid Until.
INSERT INTO permissions(id,key,description)
VALUES(gen_random_uuid(),'quotation.manage_any','Edit any quotation, skip approval, and send or win it past its Valid Until date (Sales Admin)')
ON CONFLICT(key) DO UPDATE SET description=excluded.description;
--> statement-breakpoint
INSERT INTO role_permissions(tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id FROM roles r JOIN permissions p ON p.key='quotation.manage_any'
WHERE r.is_system AND r.name IN ('Owner','Admin')
ON CONFLICT(role_id,permission_id) DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions(tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id FROM roles r JOIN permissions p
  ON p.key IN ('quotation.manage_any','quotation.create','quotation.update','quotation.send','quotation.accept')
WHERE r.is_system AND lower(trim(r.name))='sales admin'
ON CONFLICT(role_id,permission_id) DO NOTHING;
