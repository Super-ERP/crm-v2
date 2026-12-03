ALTER TYPE "public"."quotation_status" RENAME VALUE 'accepted' TO 'won';--> statement-breakpoint
ALTER INDEX "quotations_accepted_uq" RENAME TO "quotations_won_uq";--> statement-breakpoint
ALTER TYPE "public"."stage_change_source" RENAME VALUE 'quote_accept' TO 'quote_won';--> statement-breakpoint
UPDATE saved_views SET filters = replace(filters::text, '"accepted"', '"won"')::jsonb, table_state = replace(table_state::text, '"accepted"', '"won"')::jsonb WHERE list_key NOT LIKE '%intercompany%' AND (filters::text LIKE '%"accepted"%' OR table_state::text LIKE '%"accepted"%');--> statement-breakpoint
DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = 'quotation.record_acceptance');--> statement-breakpoint
DELETE FROM permissions WHERE key = 'quotation.record_acceptance';
