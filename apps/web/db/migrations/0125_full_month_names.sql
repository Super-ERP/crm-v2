-- Imported Salesforce milestones store "Mar"; the payment plan editor only knows "March".
UPDATE "payment_milestones" m
SET "expected_invoice_month" = CASE m."expected_invoice_month"
  WHEN 'Jan' THEN 'January' WHEN 'Feb' THEN 'February' WHEN 'Mar' THEN 'March'
  WHEN 'Apr' THEN 'April' WHEN 'Jun' THEN 'June' WHEN 'Jul' THEN 'July'
  WHEN 'Aug' THEN 'August' WHEN 'Sep' THEN 'September' WHEN 'Oct' THEN 'October'
  WHEN 'Nov' THEN 'November' WHEN 'Dec' THEN 'December'
END
WHERE m."expected_invoice_month" IN ('Jan','Feb','Mar','Apr','Jun','Jul','Aug','Sep','Oct','Nov','Dec')
  AND NOT EXISTS (
    SELECT 1 FROM "record_void_requests" r
    WHERE r."tenant_id" = m."tenant_id"
      AND r."entity_type" = 'payment_milestone'
      AND r."entity_id" = m."id"
      AND r."status" = 'approved'
  );
