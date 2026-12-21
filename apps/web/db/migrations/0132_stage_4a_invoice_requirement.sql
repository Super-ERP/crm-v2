-- Move Expected Invoice Month/Year requirement to 4a (mandatory) and remove Project/License Year from 4a.
UPDATE pipeline_stages
SET required_fields = COALESCE(
  (SELECT jsonb_agg(elem) FROM jsonb_array_elements(required_fields) elem WHERE elem <> '"expectedInvoice"'::jsonb),
  '[]'::jsonb
)
WHERE code = '3b'
  AND required_fields @> '["expectedInvoice"]'::jsonb;
--> statement-breakpoint
UPDATE pipeline_stages
SET required_fields = (
  SELECT CASE
    WHEN filtered @> '["expectedInvoice"]'::jsonb THEN filtered
    ELSE filtered || '["expectedInvoice"]'::jsonb
  END
  FROM (
    SELECT COALESCE(
      (SELECT jsonb_agg(elem) FROM jsonb_array_elements(required_fields) elem WHERE elem <> '"projectYear"'::jsonb),
      '[]'::jsonb
    ) AS filtered
  ) s
)
WHERE code = '4a';
