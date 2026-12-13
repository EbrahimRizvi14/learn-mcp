CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE public.products
	ADD COLUMN description text NOT NULL DEFAULT '';

ALTER TABLE public.products
	ADD COLUMN description_embedding vector(1024);

ALTER TABLE public.products
	ADD COLUMN sku text NOT NULL DEFAULT '';

-- These short seed updates run through the migration owner while RLS is not
-- forced. Restore FORCE immediately after seeding; request paths stay scoped.
ALTER TABLE public.products NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.categories NO FORCE ROW LEVEL SECURITY;

-- Give every catalog row one plain sentence the embedding can represent.
UPDATE public.products p
SET description = format(
	'%s is a product in the %s category for distributors and retailers.',
	p.name,
	c.name
)
FROM public.categories c
WHERE c.org_id = p.org_id AND c.category_id = p.category_id;

UPDATE public.products
SET sku = 'SKU-' || upper(substr(replace(product_id::text, '-', ''), 1, 8))
WHERE sku = '';

-- Add one meaningful sample so the product-search exercise has a known result.
INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT
	org_id,
	md5('category:' || org_id::text || ':Cold-chain storage')::uuid,
	'Cold-chain storage'
FROM public.products
ON CONFLICT (org_id, name) DO NOTHING;

INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT
	org_id,
	md5('category:' || org_id::text || ':Packing supplies')::uuid,
	'Packing supplies'
FROM public.products
ON CONFLICT (org_id, name) DO NOTHING;

INSERT INTO public.products (
	org_id,
	product_id,
	category_id,
	name,
	current_unit_price,
	description
)
SELECT DISTINCT
	p.org_id,
	md5('product:' || p.org_id::text || ':Vaccine Transit Cooler')::uuid,
	md5('category:' || p.org_id::text || ':Cold-chain storage')::uuid,
	'Vaccine Transit Cooler',
	240.00,
	'An insulated portable cooler keeps vaccines and other temperature-sensitive medical supplies chilled during transport.'
FROM public.products p
ON CONFLICT (org_id, name) DO UPDATE
SET description = EXCLUDED.description;

INSERT INTO public.products (
	org_id, product_id, category_id, name, current_unit_price, description, sku
)
SELECT DISTINCT
	p.org_id,
	md5('product:' || p.org_id::text || ':Reusable Cold-Pack Set')::uuid,
	md5('category:' || p.org_id::text || ':Cold-chain storage')::uuid,
	'Reusable Cold-Pack Set',
	38.00,
	'Reusable gel packs keep temperature-sensitive products cool inside insulated shipping containers.',
	'SKU-2280-C'
FROM public.products p
ON CONFLICT (org_id, name) DO UPDATE
SET description = EXCLUDED.description, sku = EXCLUDED.sku;

INSERT INTO public.products (
	org_id, product_id, category_id, name, current_unit_price, description, sku
)
SELECT DISTINCT
	p.org_id,
	md5('product:' || p.org_id::text || ':Thermal Shipping Label Roll')::uuid,
	md5('category:' || p.org_id::text || ':Packing supplies')::uuid,
	'Thermal Shipping Label Roll',
	12.50,
	'Thermal barcode labels print shipping addresses and tracking codes for distributor parcels.',
	'SKU-3118-L'
FROM public.products p
ON CONFLICT (org_id, name) DO UPDATE
SET description = EXCLUDED.description, sku = EXCLUDED.sku;

UPDATE public.products
SET sku = 'SKU-4471-B'
WHERE name = 'Vaccine Transit Cooler';

ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;

CREATE TABLE public.policy_documents (
	org_id uuid NOT NULL,
	document_id uuid NOT NULL,
	title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
	created_by text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, document_id),
	UNIQUE (org_id, title)
);

CREATE TABLE public.policy_passages (
	org_id uuid NOT NULL,
	document_id uuid NOT NULL,
	line integer NOT NULL CHECK (line > 0),
	content text NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 4000),
	embedding vector(1024) NOT NULL,
	PRIMARY KEY (org_id, document_id, line),
	FOREIGN KEY (org_id, document_id)
		REFERENCES public.policy_documents (org_id, document_id) ON DELETE CASCADE
);

ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_documents
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.policy_passages
	USING (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
	WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE INDEX policy_passages_org_document_idx
	ON public.policy_passages (org_id, document_id, line);

-- HNSW becomes useful once exact scans are too slow; the small bootcamp corpus
-- may still be faster with a sequential scan, which EXPLAIN should make clear.
CREATE INDEX policy_passages_embedding_hnsw_idx
	ON public.policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw_idx
	ON public.products USING hnsw (description_embedding vector_cosine_ops)
	WHERE description_embedding IS NOT NULL;
CREATE UNIQUE INDEX products_org_sku_unique_idx
	ON public.products (org_id, sku)
	WHERE sku <> '';

GRANT SELECT, INSERT, DELETE
	ON public.policy_documents, public.policy_passages
	TO stockroom_step06_connector;
