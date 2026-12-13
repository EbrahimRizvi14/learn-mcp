-- Routing metadata only: which database a company's business rows live in.
-- This table never holds a connection string or a password; it names a Worker
-- binding, and the binding holds the secret.
CREATE TABLE public.tenants (
	org_id uuid PRIMARY KEY,
	tier text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
	database_binding text NOT NULL DEFAULT 'HYPERDRIVE'
		CHECK (database_binding ~ '^HYPERDRIVE(_[A-Z0-9]+)*$'),
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT shared_tier_uses_shared_binding
		CHECK (tier <> 'shared' OR database_binding = 'HYPERDRIVE')
);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenants
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- The connector reads its own routing row. Rows are written by the owner role,
-- through a migration or an operations script, never by a tool.
GRANT SELECT ON public.tenants TO stockroom_step06_connector;
