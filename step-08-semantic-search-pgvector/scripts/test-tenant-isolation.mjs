import { Client } from "pg";

const connectorUrl = process.env.TEST_DATABASE_URL;
const ownerUrl = process.env.TEST_OWNER_DATABASE_URL;
if (!connectorUrl || !ownerUrl) {
	throw new Error(
		"Set TEST_DATABASE_URL and TEST_OWNER_DATABASE_URL to this step's isolated test branch.",
	);
}
if (connectorUrl === ownerUrl) {
	throw new Error("Use separate connector and owner credentials for the isolation test.");
}

const tenants = [crypto.randomUUID(), crypto.randomUUID()];
const fixtures = tenants.map(() => ({
	customerId: crypto.randomUUID(),
	categoryId: crypto.randomUUID(),
	productId: crypto.randomUUID(),
	orderId: crypto.randomUUID(),
	policyDocumentId: crypto.randomUUID(),
}));
const tables = [
	["public", "customers"],
	["public", "categories"],
	["public", "products"],
	["public", "orders"],
	["public", "order_items"],
	["public", "policy_documents"],
	["public", "policy_passages"],
	["staging", "flat_sales"],
];
const failures = [];
const testVector = `[${Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0)).join(",")}]`;

function createClient(connectionString, label) {
	const client = new Client({ connectionString });
	client.on("error", (error) => {
		console.error(`${label} database connection error`, { name: error.name });
	});
	return client;
}

async function seedFixtures(client) {
	await client.query("BEGIN");
	try {
		for (let index = 0; index < tenants.length; index += 1) {
			const orgId = tenants[index];
			const fixture = fixtures[index];
			if (!orgId || !fixture) throw new Error("Tenant test fixture generation failed.");
			const suffix = index === 0 ? "a" : "b";

			await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
			await client.query(
				"INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5)",
				[
					orgId,
					fixture.customerId,
					`Isolation test ${suffix}`,
					`isolation-${suffix}@example.test`,
					"Test City",
				],
			);
			await client.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3)", [
				orgId,
				fixture.categoryId,
				`Isolation category ${suffix}`,
			]);
			await client.query(
				"INSERT INTO products (org_id, product_id, category_id, name, current_unit_price) VALUES ($1, $2, $3, $4, 1.00)",
				[orgId, fixture.productId, fixture.categoryId, `Isolation product ${suffix}`],
			);
			await client.query(
				"INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, CURRENT_DATE)",
				[orgId, fixture.orderId, fixture.customerId],
			);
			await client.query(
				"INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1.00)",
				[orgId, fixture.orderId, fixture.productId],
			);
			await client.query(
				`INSERT INTO staging.flat_sales (
					org_id, order_id, order_date, customer_name, customer_email, customer_city,
					product_name, category_name, unit_price, quantity
				) VALUES ($1, $2, CURRENT_DATE, $3, $4, 'Test City', $5, $6, 1.00, 1)`,
				[
					orgId,
					fixture.orderId,
					`Isolation test ${suffix}`,
					`isolation-${suffix}@example.test`,
					`Isolation product ${suffix}`,
					`Isolation category ${suffix}`,
				],
			);
			await client.query(
				"INSERT INTO public.policy_documents (org_id, document_id, title, created_by) VALUES ($1, $2, $3, $4)",
				[orgId, fixture.policyDocumentId, `isolation-${suffix}.md`, "tenant-isolation-test"],
			);
			await client.query(
				"INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 1, $3, $4::vector)",
				[orgId, fixture.policyDocumentId, `Isolation policy ${suffix}`, testVector],
			);
		}
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}

async function checkConnectorView(client) {
	const tenantA = tenants[0];
	const tenantB = tenants[1];
	const tenantBFixture = fixtures[1];
	if (!tenantA || !tenantB || !tenantBFixture) {
		throw new Error("Tenant test fixtures are incomplete.");
	}

	await client.query("BEGIN");
	try {
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
		for (const [schema, table] of tables) {
			const result = await client.query(
				`SELECT org_id::text AS org_id FROM "${schema}"."${table}"
				WHERE org_id = ANY($1::uuid[])`,
				[[tenantA, tenantB]],
			);
			if (result.rows.length !== 1 || result.rows[0]?.org_id !== tenantA) {
				failures.push(`${schema}.${table} did not isolate the signed-in company.`);
			}
		}

		await client.query("SELECT set_config('app.tenant_id', '', true)");
		for (const [schema, table] of tables) {
			const result = await client.query(
				`SELECT org_id::text AS org_id FROM "${schema}"."${table}"
				WHERE org_id = ANY($1::uuid[])`,
				[[tenantA, tenantB]],
			);
			if (result.rowCount !== 0)
				failures.push(`${schema}.${table} returned rows with no company set.`);
		}

		await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
		await client.query("SAVEPOINT cross_tenant_write");
		try {
			await client.query(
				"INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, CURRENT_DATE)",
				[tenantB, crypto.randomUUID(), tenantBFixture.customerId],
			);
			failures.push("The connector inserted another company's order.");
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "42501") {
				throw error;
			}
		}
		await client.query("ROLLBACK TO SAVEPOINT cross_tenant_write");

		await client.query("SAVEPOINT cross_tenant_policy_write");
		try {
			await client.query(
				"INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 2, 'Cross-company policy write', $3::vector)",
				[tenantB, tenantBFixture.policyDocumentId, testVector],
			);
			failures.push("The connector inserted another company's policy passage.");
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "42501") {
				throw error;
			}
		}
		await client.query("ROLLBACK TO SAVEPOINT cross_tenant_policy_write");
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}

async function removeFixtures(client) {
	for (const orgId of tenants) {
		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
			await client.query("DELETE FROM order_items WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM orders WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM policy_documents WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM products WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM categories WHERE org_id = $1::uuid", [orgId]);
			await client.query("DELETE FROM customers WHERE org_id = $1::uuid", [orgId]);
			await client.query("COMMIT");
		} catch (error) {
			await client.query("ROLLBACK");
			throw error;
		}
	}
}

const owner = createClient(ownerUrl, "Owner");
const connector = createClient(connectorUrl, "Connector");
let fixturesCreated = false;
let ownerConnected = false;
let connectorConnected = false;

try {
	await owner.connect();
	ownerConnected = true;
	await connector.connect();
	connectorConnected = true;
	await seedFixtures(owner);
	fixturesCreated = true;
	await checkConnectorView(connector);
} finally {
	try {
		if (fixturesCreated && ownerConnected) await removeFixtures(owner);
	} finally {
		try {
			if (connectorConnected) await connector.end();
		} finally {
			if (ownerConnected) await owner.end();
		}
	}
}

if (failures.length > 0) {
	throw new Error(`Tenant isolation checks failed:\n- ${failures.join("\n- ")}`);
}
console.log("Tenant isolation, fail-closed reads, and cross-company write checks passed.");
