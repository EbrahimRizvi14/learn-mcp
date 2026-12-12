CREATE TABLE customers (
	org_id uuid NOT NULL,
	customer_id uuid NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
	email text NOT NULL CHECK (position('@' IN email) > 1),
	city text NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 120),
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE categories (
	org_id uuid NOT NULL,
	category_id uuid NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE products (
	org_id uuid NOT NULL,
	product_id uuid NOT NULL,
	category_id uuid NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
	current_unit_price numeric(12, 2) NOT NULL CHECK (current_unit_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
	org_id uuid NOT NULL,
	order_id uuid NOT NULL,
	customer_id uuid NOT NULL,
	order_date date NOT NULL,
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
	org_id uuid NOT NULL,
	order_id uuid NOT NULL,
	product_id uuid NOT NULL,
	quantity integer NOT NULL CHECK (quantity > 0),
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email)
	org_id,
	md5('customer:' || org_id::text || ':' || customer_email)::uuid,
	customer_name,
	customer_email,
	customer_city
FROM staging.flat_sales
ORDER BY org_id, customer_email, order_date DESC, source_row_id DESC;

INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT org_id, md5('category:' || org_id::text || ':' || category_name)::uuid, category_name
FROM staging.flat_sales;

INSERT INTO products (org_id, product_id, category_id, name, current_unit_price)
SELECT DISTINCT
	s.org_id,
	md5('product:' || s.org_id::text || ':' || s.product_name)::uuid,
	md5('category:' || s.org_id::text || ':' || s.category_name)::uuid,
	s.product_name,
	s.unit_price
FROM staging.flat_sales s;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT DISTINCT
	org_id,
	order_id,
	md5('customer:' || org_id::text || ':' || customer_email)::uuid,
	order_date
FROM staging.flat_sales;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
	org_id,
	order_id,
	md5('product:' || org_id::text || ':' || product_name)::uuid,
	quantity,
	unit_price
FROM staging.flat_sales;

CREATE INDEX orders_org_date_idx ON orders (org_id, order_date DESC, order_id);
CREATE INDEX order_items_org_product_idx ON order_items (org_id, product_id);
