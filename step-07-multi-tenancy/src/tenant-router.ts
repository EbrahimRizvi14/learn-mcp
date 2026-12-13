import { z } from "zod";
import { forTenantOrg } from "./database.ts";
import type { TenantContext, TenantTier } from "./tenant.ts";

// Bindings that hold a business database. An enterprise company names one of
// these on its tenants row; a tool never sees the choice.
export interface TenantDatabaseEnvironment {
	HYPERDRIVE?: Hyperdrive;
	HYPERDRIVE_ENTERPRISE?: Hyperdrive;
}

const bindingNameSchema = z
	.string()
	.regex(
		/^HYPERDRIVE(?:_[A-Z0-9]+)*$/,
		"A database binding name must start with HYPERDRIVE and use capital letters, digits and underscores.",
	);

const tenantRowSchema = z
	.object({
		tier: z.enum(["shared", "enterprise"]),
		database_binding: bindingNameSchema,
	})
	.strict();

export type TenantRoute = {
	tier: TenantTier;
	binding: string;
};

const sharedRoute: TenantRoute = { tier: "shared", binding: "HYPERDRIVE" };

export function requireHyperdrive(
	environment: TenantDatabaseEnvironment,
	binding: string,
): Hyperdrive {
	const hyperdrive = (environment as Record<string, Hyperdrive | undefined>)[binding];
	if (!hyperdrive) {
		// Fail closed. A company whose binding is missing must never be answered
		// from the shared tables, even if those tables happen to contain its rows.
		throw new Error(
			`The database binding ${binding} is not available, so this company's data cannot be reached.`,
		);
	}
	return hyperdrive;
}

// A row is optional: companies created by signing in start on the shared plan
// and are never given a row unless they move to the dedicated tier.
export function parseTenantRow(row: unknown): TenantRoute {
	if (row === undefined) {
		return sharedRoute;
	}

	const parsed = tenantRowSchema.parse(row);
	if (parsed.tier === "shared" && parsed.database_binding !== sharedRoute.binding) {
		throw new Error("A shared-tier company names a dedicated database binding.");
	}
	return { tier: parsed.tier, binding: parsed.database_binding };
}

export async function lookupTenantRoute(
	environment: TenantDatabaseEnvironment,
	orgId: string,
): Promise<TenantRoute> {
	const shared = requireHyperdrive(environment, sharedRoute.binding);
	const row = await forTenantOrg(shared.connectionString, orgId, async (client) => {
		const result = await client.query(
			"SELECT tier, database_binding FROM public.tenants WHERE org_id = $1",
			[orgId],
		);
		return result.rows[0];
	});

	return parseTenantRow(row);
}

export async function lookupTenantTier(
	environment: TenantDatabaseEnvironment,
	orgId: string,
): Promise<TenantTier> {
	return (await lookupTenantRoute(environment, orgId)).tier;
}

// The only place that turns a tenant into a connection string. A shared company
// goes straight to the shared binding; an enterprise company's row names its
// own. Tools receive the result and never branch on the tier.
export async function routeTenant(
	environment: TenantDatabaseEnvironment,
	tenant: Pick<TenantContext, "orgId" | "tier">,
	lookupRoute: typeof lookupTenantRoute = lookupTenantRoute,
): Promise<string> {
	const route =
		tenant.tier === sharedRoute.tier ? sharedRoute : await lookupRoute(environment, tenant.orgId);

	if (route.tier !== tenant.tier) {
		throw new Error(
			"The company's database tier changed during this request. Reconnect the client and try again.",
		);
	}

	return requireHyperdrive(environment, route.binding).connectionString;
}
