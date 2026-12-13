CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
	source_row_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	org_id uuid NOT NULL,
	order_id uuid NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	product_name text NOT NULL,
	category_name text NOT NULL,
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	quantity integer NOT NULL CHECK (quantity > 0),
	legacy_product_list text
);

INSERT INTO staging.flat_sales (
	org_id, order_id, order_date, customer_name, customer_email, customer_city,
	product_name, category_name, unit_price, quantity, legacy_product_list
) VALUES
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '2025-01-08', 'Harbour Wholesale', 'orders@harbour.example', 'Karachi', 'Thermal labels', 'Packaging', 18.50, 20, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '2025-01-24', 'Harbour Wholesale', 'orders@harbour.example', 'Karachi', 'Shipping cartons', 'Packaging', 2.40, 100, 'Shipping cartons, Thermal labels'),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', '2025-02-11', 'Northstar Traders', 'buying@northstar.example', 'Lahore', 'Nitrile gloves', 'Safety', 7.25, 30, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000004', '2025-03-03', 'Crescent Supplies', 'sales@crescent.example', 'Islamabad', 'Thermal labels', 'Packaging', 18.50, 12, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000005', '2025-03-19', 'Northstar Traders', 'buying@northstar.example', 'Lahore', 'Safety glasses', 'Safety', 4.80, 40, 'Safety glasses, Nitrile gloves'),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000006', '2025-04-14', 'Harbour Wholesale', 'orders@harbour.example', 'Karachi', 'Packing tape', 'Packaging', 1.90, 150, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000007', '2025-05-09', 'Crescent Supplies', 'sales@crescent.example', 'Rawalpindi', 'Nitrile gloves', 'Safety', 7.25, 25, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000008', '2025-06-21', 'Lakeside Retail', 'accounts@lakeside.example', 'Multan', 'Shipping cartons', 'Packaging', 2.40, 80, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000009', '2025-07-12', 'Northstar Traders', 'buying@northstar.example', 'Lahore', 'Thermal labels', 'Packaging', 18.50, 16, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000010', '2025-08-05', 'Lakeside Retail', 'accounts@lakeside.example', 'Multan', 'Safety glasses', 'Safety', 4.80, 35, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000011', '2025-09-17', 'Harbour Wholesale', 'orders@harbour.example', 'Karachi', 'Nitrile gloves', 'Safety', 7.25, 50, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000012', '2025-10-28', 'Crescent Supplies', 'sales@crescent.example', 'Rawalpindi', 'Packing tape', 'Packaging', 1.90, 200, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000013', '2025-11-06', 'Northstar Traders', 'buying@northstar.example', 'Lahore', 'Shipping cartons', 'Packaging', 2.40, 120, NULL),
('00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000014', '2025-12-15', 'Lakeside Retail', 'accounts@lakeside.example', 'Multan', 'Thermal labels', 'Packaging', 18.50, 24, NULL);
