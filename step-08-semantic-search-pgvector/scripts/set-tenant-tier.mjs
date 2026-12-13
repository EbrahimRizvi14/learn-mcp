import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
const [orgId, tier] = process.argv.slice(2);
if (!connectionString) {
	throw new Error("Set DATABASE_URL to the Step 8 shared Neon branch owner URL.");
}
if (
	!orgId ||
	!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orgId)
) {
	throw new Error("Pass a valid company UUID from list_my_companies.");
}
if (tier !== "shared" && tier !== "enterprise") {
	throw new Error("Pass shared or enterprise as the tenant tier.");
}
if (tier === "enterprise" && !(process.env.ENTERPRISE_DATABASE_URLS ?? "").trim()) {
	throw new Error("Set the dedicated Step 8 owner URL in ENTERPRISE_DATABASE_URLS first.");
}

const client = new Client({ connectionString });
client.on("error", (error) => {
	console.error("Tenant-tier database connection error", { name: error.name });
});

await client.connect();
try {
	await client.query("BEGIN");
	try {
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
		await client.query(
			`INSERT INTO public.tenants (org_id, tier, database_binding)
			VALUES ($1::uuid, $2, $3)
			ON CONFLICT (org_id) DO UPDATE
			SET tier = EXCLUDED.tier,
				database_binding = EXCLUDED.database_binding,
				updated_at = now()`,
			[orgId, tier, tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE"],
		);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
} finally {
	await client.end();
}

console.log(`Configured company ${orgId} for the ${tier} database tier on the Step 8 branch.`);
