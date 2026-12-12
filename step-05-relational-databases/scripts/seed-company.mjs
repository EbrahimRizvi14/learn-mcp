import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
const orgId = process.argv[2];
if (!connectionString) {
	throw new Error("Set DATABASE_URL to the development Neon branch before seeding.");
}
if (!orgId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orgId)) {
	throw new Error("Pass the signed-in company's UUID as the only argument.");
}

const demoOrgId = "00000000-0000-4000-8000-000000000001";
if (orgId === demoOrgId) {
	throw new Error("The demo company's records cannot be copied back into the demo company.");
}

const client = new Client({ connectionString });
client.on("error", (error) => {
	console.error("Seed database connection error", { name: error.name });
});

await client.connect();
try {
	await client.query("BEGIN");
	try {
		await client.query(
			`INSERT INTO customers (org_id, customer_id, name, email, city)
			SELECT $1::uuid, md5('customer:' || $1::text || ':' || email)::uuid, name, email, city
			FROM customers WHERE org_id = $2::uuid
			ON CONFLICT (org_id, customer_id) DO NOTHING`,
			[orgId, demoOrgId],
		);
		await client.query(
			`INSERT INTO categories (org_id, category_id, name)
			SELECT $1::uuid, md5('category:' || $1::text || ':' || name)::uuid, name
			FROM categories WHERE org_id = $2::uuid
			ON CONFLICT (org_id, category_id) DO NOTHING`,
			[orgId, demoOrgId],
		);
		await client.query(
			`INSERT INTO products (org_id, product_id, category_id, name, current_unit_price)
			SELECT $1::uuid,
				md5('product:' || $1::text || ':' || p.name)::uuid,
				md5('category:' || $1::text || ':' || c.name)::uuid,
				p.name, p.current_unit_price
			FROM products p
			JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
			WHERE p.org_id = $2::uuid
			ON CONFLICT (org_id, product_id) DO NOTHING`,
			[orgId, demoOrgId],
		);
		await client.query(
			`INSERT INTO orders (org_id, order_id, customer_id, order_date)
			SELECT $1::uuid, o.order_id,
				md5('customer:' || $1::text || ':' || c.email)::uuid,
				o.order_date
			FROM orders o
			JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $2::uuid
			ON CONFLICT (org_id, order_id) DO NOTHING`,
			[orgId, demoOrgId],
		);
		await client.query(
			`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
			SELECT $1::uuid, oi.order_id,
				md5('product:' || $1::text || ':' || p.name)::uuid,
				oi.quantity, oi.unit_price
			FROM order_items oi
			JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			WHERE oi.org_id = $2::uuid
			ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
			[orgId, demoOrgId],
		);
		await client.query("COMMIT");
		console.log("Copied demo sales into the selected company.");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
} finally {
	await client.end();
}
