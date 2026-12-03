-- JIE-113 (ruling R16): Sales Admin can Undo Won, as the spec says
-- (Owner / Admin / Sales Admin). Permission labels follow the Won rename.
INSERT INTO permissions(id,key,description)
VALUES(gen_random_uuid(),'quotation.accept','Mark quotations as Won'),
      (gen_random_uuid(),'quotation.acceptance_undo','Undo Won on a quotation')
ON CONFLICT(key) DO UPDATE SET description=excluded.description;
--> statement-breakpoint
INSERT INTO role_permissions(tenant_id,role_id,permission_id)
SELECT r.tenant_id,r.id,p.id FROM roles r JOIN permissions p ON p.key='quotation.acceptance_undo'
WHERE r.is_system AND lower(trim(r.name))='sales admin'
ON CONFLICT(role_id,permission_id) DO NOTHING;
