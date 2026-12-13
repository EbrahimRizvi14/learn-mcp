import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

const migrationsDirectory = new URL("../db/migrations/", import.meta.url);

export async function applyMigrations(connectionString, label = "database") {
	const migrationFiles = (await readdir(migrationsDirectory))
		.filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
		.sort();

	if (migrationFiles.length === 0) {
		throw new Error("No numbered SQL migrations were found in db/migrations.");
	}

	const client = new Client({ connectionString });
	client.on("error", (error) => {
		console.error("Migration database connection error", { name: error.name });
	});

	await client.connect();
	try {
		await client.query(`
			CREATE TABLE IF NOT EXISTS public.schema_migrations (
				name text PRIMARY KEY,
				applied_at timestamptz NOT NULL DEFAULT now()
			)
		`);

		for (const name of migrationFiles) {
			const alreadyApplied = await client.query(
				"SELECT 1 FROM public.schema_migrations WHERE name = $1",
				[name],
			);
			if (alreadyApplied.rowCount !== 0) {
				continue;
			}

			const sql = await readFile(new URL(name, migrationsDirectory), "utf8");
			await client.query("BEGIN");
			try {
				await client.query(sql);
				await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [name]);
				await client.query("COMMIT");
				console.log(`Applied ${name} to the ${label}`);
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			}
		}
	} finally {
		await client.end();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const connectionString = process.env.DATABASE_URL;
	if (!connectionString) {
		throw new Error("Set DATABASE_URL to the development Neon branch before running migrations.");
	}
	await applyMigrations(connectionString);
	console.log("Migrations are up to date.");
}
