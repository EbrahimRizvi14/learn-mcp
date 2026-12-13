DO $$
BEGIN
	CREATE ROLE stockroom_step06_connector
		WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
EXCEPTION
	WHEN duplicate_object THEN
		ALTER ROLE stockroom_step06_connector
			WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
END
$$;

REVOKE ALL ON SCHEMA public, staging FROM PUBLIC, stockroom_step06_connector;
GRANT USAGE ON SCHEMA public, staging TO stockroom_step06_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, stockroom_step06_connector;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, staging FROM PUBLIC, stockroom_step06_connector;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM PUBLIC, stockroom_step06_connector;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
	REVOKE ALL ON TABLES FROM PUBLIC, stockroom_step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
	REVOKE ALL ON TABLES FROM PUBLIC, stockroom_step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
	REVOKE ALL ON SEQUENCES FROM PUBLIC, stockroom_step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
	REVOKE ALL ON SEQUENCES FROM PUBLIC, stockroom_step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
	REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, stockroom_step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging
	REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, stockroom_step06_connector;

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.customers
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.categories
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.products
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.orders
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_items
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT ON public.customers, public.categories, public.products,
	public.orders, public.order_items, staging.flat_sales
	TO stockroom_step06_connector;
GRANT INSERT ON public.orders, public.order_items TO stockroom_step06_connector;
