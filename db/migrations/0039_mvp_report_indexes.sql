-- Additive indexes for bounded report periods and sale-level reconciliation.
CREATE INDEX idx_mvp_sales_report_period
  ON sales.sales(tenant_id,branch_id,(coalesce(paid_at,created_at))) WHERE mvp_checkout;
CREATE INDEX idx_mvp_report_sale_journal
  ON finance.journal_entries(tenant_id,source_id) WHERE source_type='sale.paid';
CREATE INDEX idx_mvp_report_commission_sale
  ON commission.calculations(tenant_id,sale_id);
CREATE INDEX idx_mvp_report_cash_payment
  ON sales.cash_movements(tenant_id,reference_id) WHERE reference_type='payment';
