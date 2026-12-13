import { Client } from "pg";
import type { TenantContext } from "./tenant.ts";

// Log enough to diagnose a failure without ever writing the connection string
// (which holds the password) to the logs.
function describeError(error: unknown) {
	if (!(error instanceof Error)) {
		return { name: "UnknownError", message: String(error) };
	}
	const code = (error as Error & { code?: unknown }).code;
	return {
		name: error.name,
		message: error.message,
		...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}),
	};
}

function createClient(connectionString: string): Client {
	const client = new Client({ connectionString });
	client.on("error", (error: Error) => {
		console.error("Postgres connection error", describeError(error));
	});
	return client;
}

export async function forTenant<T>(
	connectionString: string,
	tenant: TenantContext,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	return forTenantOrg(connectionString, tenant.orgId, run);
}

// The router uses this before it knows the tier, so it takes the company on its
// own. Every way into a business database goes through here, or through
// forTenant, which calls it.
export async function forTenantOrg<T>(
	connectionString: string,
	orgId: string,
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
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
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
	console.error(`${toolName} database operation failed`, describeError(error));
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
