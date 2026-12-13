import { Client } from "pg";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) {
	throw new Error(
		"Set TEST_DATABASE_URL to the isolated Step 9 test branch before checking database security.",
	);
}

const connectorRole = "stockroom_step06_connector";
const expectedTables = [
	["public", "customers"],
	["public", "categories"],
	["public", "products"],
	["public", "orders"],
	["public", "order_items"],
	["public", "policy_documents"],
	["public", "policy_passages"],
	["public", "tenants"],
	["staging", "flat_sales"],
];
const failures = [];

const client = new Client({ connectionString });
client.on("error", (error) => {
	console.error("Security-check database connection error", { name: error.name });
});

await client.connect();
try {
	const roleResult = await client.query(
		`SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolcanlogin,
			(SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid)::text AS membership_count
		FROM pg_roles r
		WHERE r.rolname = $1`,
		[connectorRole],
	);
	const role = roleResult.rows[0];
	if (!role) {
		failures.push("The connector role is missing.");
	} else {
		if (role.rolsuper || role.rolbypassrls)
			failures.push("The connector role can bypass row-level security.");
		if (role.rolcreaterole || role.rolcreatedb)
			failures.push("The connector role can administer database roles or databases.");
		if (!role.rolcanlogin) failures.push("The connector role cannot log in.");
		if (role.membership_count !== "0") failures.push("The connector role belongs to another role.");
	}

	const tableResult = await client.query(
		`SELECT n.nspname AS schema_name, c.relname AS table_name,
			c.relrowsecurity AS row_security, c.relforcerowsecurity AS forced_row_security,
			(SELECT count(*) FROM pg_policies p
				WHERE p.schemaname = n.nspname AND p.tablename = c.relname)::text AS policies,
			(SELECT count(*) FROM pg_policies p
				WHERE p.schemaname = n.nspname AND p.tablename = c.relname
					AND p.qual LIKE '%app.tenant_id%'
					AND p.with_check LIKE '%app.tenant_id%')::text AS tenant_policies,
			has_table_privilege($1, c.oid, 'SELECT') AS can_select,
			has_table_privilege($1, c.oid, 'INSERT') AS can_insert,
			has_table_privilege($1, c.oid, 'UPDATE') AS can_update,
			has_table_privilege($1, c.oid, 'DELETE') AS can_delete,
			has_table_privilege($1, c.oid, 'TRUNCATE') AS can_truncate
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE (n.nspname = 'public' AND c.relname IN ('customers', 'categories', 'products', 'orders', 'order_items', 'policy_documents', 'policy_passages', 'tenants'))
			OR (n.nspname = 'staging' AND c.relname = 'flat_sales')
		ORDER BY n.nspname, c.relname`,
		[connectorRole],
	);
	const foundTables = new Set(
		tableResult.rows.map((row) => `${row.schema_name}.${row.table_name}`),
	);
	for (const [schemaName, tableName] of expectedTables) {
		const key = `${schemaName}.${tableName}`;
		const table = tableResult.rows.find((row) => `${row.schema_name}.${row.table_name}` === key);
		if (!table) {
			failures.push(`The expected business table ${key} is missing.`);
			continue;
		}
		if (!table.row_security || !table.forced_row_security) {
			failures.push(`Row-level security is not enabled and forced on ${key}.`);
		}
		if (table.policies === "0") failures.push(`No row-level security policy exists on ${key}.`);
		if (table.tenant_policies === "0") {
			failures.push(`No matching tenant USING and WITH CHECK policy exists on ${key}.`);
		}
		if (!table.can_select) failures.push(`The connector role cannot read ${key}.`);
		if (
			[
				"public.orders",
				"public.order_items",
				"public.policy_documents",
				"public.policy_passages",
			].includes(key) &&
			!table.can_insert
		) {
			failures.push(`The connector role cannot insert into ${key}.`);
		}
		const policyTable = ["public.policy_documents", "public.policy_passages"].includes(key);
		if (policyTable && !table.can_delete) {
			failures.push(
				`The connector role needs tenant-scoped delete rights on ${key} to replace a policy document.`,
			);
		}
		if (table.can_update || (!policyTable && table.can_delete)) {
			failures.push(`The connector role has unnecessary update or delete rights on ${key}.`);
		}
		if (table.can_truncate) failures.push(`The connector role can truncate ${key}.`);
	}
	if (foundTables.size !== expectedTables.length) {
		failures.push("The business-table inventory does not match the expected tables.");
	}
	const schemaRights = await client.query(
		`SELECT has_schema_privilege($1, 'public', 'CREATE') AS can_create_public,
			has_schema_privilege($1, 'staging', 'CREATE') AS can_create_staging`,
		[connectorRole],
	);
	if (schemaRights.rows[0]?.can_create_public || schemaRights.rows[0]?.can_create_staging) {
		failures.push("The connector role can create objects in an application schema.");
	}

	const views = await client.query(
		`SELECT n.nspname || '.' || c.relname AS object_name
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname IN ('public', 'staging')
			AND c.relkind IN ('v', 'm')
			AND has_table_privilege($1, c.oid, 'SELECT')`,
		[connectorRole],
	);
	if (views.rowCount !== 0)
		failures.push("The connector role can read a view or materialized view.");

	const functions = await client.query(
		`SELECT n.nspname || '.' || p.proname AS function_name
		FROM pg_proc p
		JOIN pg_namespace n ON n.oid = p.pronamespace
		WHERE n.nspname IN ('public', 'staging')
			AND p.prosecdef
			AND has_function_privilege($1, p.oid, 'EXECUTE')`,
		[connectorRole],
	);
	if (functions.rowCount !== 0)
		failures.push("The connector role can execute a SECURITY DEFINER function.");

	if (failures.length > 0) {
		throw new Error(`Database security checks failed:\n- ${failures.join("\n- ")}`);
	}
	console.log("Connector-role, forced-RLS, table grants, view and SECURITY DEFINER checks passed.");
} finally {
	await client.end();
}
