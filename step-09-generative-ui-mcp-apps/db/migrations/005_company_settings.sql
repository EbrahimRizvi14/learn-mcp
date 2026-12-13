-- Display settings for a company. These values shape what the model shows; they
-- never decide who may see or change something, so they are safe to cache.
CREATE TABLE public.company_settings (
	org_id uuid PRIMARY KEY,
	currency text NOT NULL DEFAULT 'USD'
		CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start_month smallint NOT NULL DEFAULT 1
		CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
	sales_threshold numeric(14, 2) NOT NULL DEFAULT 0
		CHECK (sales_threshold >= 0),
	updated_by text,
	updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_step06_connector;
