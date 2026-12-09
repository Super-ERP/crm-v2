-- Deleting a Funnel product sets payment_milestones.opportunity_product_id to NULL (ON DELETE SET NULL).
-- Let that one change through on voided milestones; every other write to a voided record stays blocked.
CREATE OR REPLACE FUNCTION public.guard_voided_record_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND TG_ARGV[0]='payment_milestone'
    AND to_jsonb(NEW)->>'opportunity_product_id' IS NULL
    AND (to_jsonb(NEW)-'opportunity_product_id')=(to_jsonb(OLD)-'opportunity_product_id') THEN
  RETURN NEW;
 END IF;
 IF EXISTS(SELECT 1 FROM record_void_requests r WHERE r.tenant_id=to_jsonb(OLD)->>'tenant_id' AND r.entity_type=TG_ARGV[0] AND r.entity_id=(to_jsonb(OLD)->>'id')::uuid AND r.status='approved') THEN
  RAISE EXCEPTION 'Voided records are read-only. Create a new record instead.';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$;
