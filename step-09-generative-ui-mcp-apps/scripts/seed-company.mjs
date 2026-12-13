import { Client } from "pg";

const enterprise = process.argv.includes("--enterprise");
const positionalArguments = process.argv.slice(2).filter((argument) => argument !== "--enterprise");
const orgId = positionalArguments[0];
if (positionalArguments.length !== 1) {
	throw new Error("Pass exactly one company UUID; add --enterprise to seed the dedicated branch.");
}
const connectionString = enterprise
	? (process.env.ENTERPRISE_DATABASE_URLS ?? "")
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean)[0]
	: process.env.DATABASE_URL;
if (!connectionString) {
	throw new Error(
		enterprise
			? "Set the dedicated Step 9 owner URL in ENTERPRISE_DATABASE_URLS before seeding."
			: "Set DATABASE_URL to the shared Step 9 Neon branch before seeding.",
	);
}
if (
	!orgId ||
	!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orgId)
) {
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
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [demoOrgId]);
		const customers = await client.query(
			"SELECT name, email, city FROM customers WHERE org_id = $1::uuid ORDER BY email",
			[demoOrgId],
		);
		const categories = await client.query(
			"SELECT name FROM categories WHERE org_id = $1::uuid ORDER BY name",
			[demoOrgId],
		);
		const products = await client.query(
			`SELECT p.name, p.sku, c.name AS category_name,
				p.current_unit_price::text AS current_unit_price, p.description
			FROM products p
			JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
			WHERE p.org_id = $1::uuid
			ORDER BY p.name`,
			[demoOrgId],
		);
		const orders = await client.query(
			`SELECT o.order_id, c.email AS customer_email, o.order_date::text AS order_date
			FROM orders o
			JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $1::uuid
			ORDER BY o.order_date, o.order_id`,
			[demoOrgId],
		);
		const items = await client.query(
			`SELECT oi.order_id, p.name AS product_name, oi.quantity,
				oi.unit_price::text AS unit_price
			FROM order_items oi
			JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			WHERE oi.org_id = $1::uuid
			ORDER BY oi.order_id, p.name`,
			[demoOrgId],
		);

		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
		for (const customer of customers.rows) {
			await client.query(
				`INSERT INTO customers (org_id, customer_id, name, email, city)
				VALUES ($1::uuid, md5('customer:' || $1::text || ':' || $3)::uuid, $2, $3, $4)
				ON CONFLICT (org_id, customer_id) DO NOTHING`,
				[orgId, customer.name, customer.email, customer.city],
			);
		}
		for (const category of categories.rows) {
			await client.query(
				`INSERT INTO categories (org_id, category_id, name)
				VALUES ($1::uuid, md5('category:' || $1::text || ':' || $2)::uuid, $2)
				ON CONFLICT (org_id, category_id) DO NOTHING`,
				[orgId, category.name],
			);
		}
		for (const product of products.rows) {
			await client.query(
				`INSERT INTO products (org_id, product_id, category_id, name, current_unit_price, description, sku)
				VALUES (
					$1::uuid,
					md5('product:' || $1::text || ':' || $2)::uuid,
					md5('category:' || $1::text || ':' || $3)::uuid,
					$2,
					$4::numeric,
					$5,
					$6
				)
				ON CONFLICT (org_id, product_id) DO NOTHING`,
				[
					orgId,
					product.name,
					product.category_name,
					product.current_unit_price,
					product.description,
					product.sku,
				],
			);
		}
		for (const order of orders.rows) {
			await client.query(
				`INSERT INTO orders (org_id, order_id, customer_id, order_date)
				VALUES (
					$1::uuid,
					$2::uuid,
					md5('customer:' || $1::text || ':' || $3)::uuid,
					$4::date
				)
				ON CONFLICT (org_id, order_id) DO NOTHING`,
				[orgId, order.order_id, order.customer_email, order.order_date],
			);
		}
		for (const item of items.rows) {
			await client.query(
				`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
				VALUES (
					$1::uuid,
					$2::uuid,
					md5('product:' || $1::text || ':' || $3)::uuid,
					$4::integer,
					$5::numeric
				)
				ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
				[orgId, item.order_id, item.product_name, item.quantity, item.unit_price],
			);
		}
		await client.query("COMMIT");
		console.log(
			`Copied demo sales into the selected ${enterprise ? "enterprise" : "shared"} company.`,
		);
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
} finally {
	await client.end();
}
