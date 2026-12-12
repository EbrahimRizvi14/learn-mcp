import { Client } from "pg";
import type { TenantContext } from "./tenant.ts";

function createClient(connectionString: string): Client {
	const client = new Client({ connectionString });
	client.on("error", (error: Error) => {
		console.error("Postgres connection error", { name: error.name });
	});
	return client;
}

export async function forTenant<T>(
	connectionString: string,
	tenant: TenantContext,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	const client = createClient(connectionString);
	let connected = false;
	let transactionOpen = false;

	try {
		await client.connect();
		connected = true;
		await client.query("BEGIN");
		transactionOpen = true;
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
		const result = await run(client);
		await client.query("COMMIT");
		transactionOpen = false;
		return result;
	} catch (error) {
		if (transactionOpen) {
			await client.query("ROLLBACK");
		}
		throw error;
	} finally {
		if (connected) {
			await client.end();
		}
	}
}

export function databaseToolError(
	toolName: string,
	error: unknown,
	message = "The sales data request could not be completed. Check the filters and try again.",
) {
	console.error(`${toolName} database operation failed`, {
		name: error instanceof Error ? error.name : "UnknownError",
	});
	return {
		isError: true as const,
		content: [
			{
				type: "text" as const,
				text: message,
			},
		],
	};
}
