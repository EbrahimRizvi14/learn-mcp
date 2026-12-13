import { applyMigrations } from "./migrate.mjs";

// The shared database owns the business schema and the tenants table. Every
// enterprise database has the same schema, so one run reaches every tier.
const shared = process.env.DATABASE_URL;
if (!shared) {
	throw new Error("Set DATABASE_URL to the development branch's owner connection string.");
}

const enterprise = (process.env.ENTERPRISE_DATABASE_URLS ?? "")
	.split(",")
	.map((value) => value.trim())
	.filter(Boolean);

const targets = [...new Set([shared, ...enterprise])];
for (const [index, connectionString] of targets.entries()) {
	await applyMigrations(connectionString, index === 0 ? "shared database" : "enterprise database");
}

console.log(`Migrations are up to date on ${targets.length} database(s).`);
