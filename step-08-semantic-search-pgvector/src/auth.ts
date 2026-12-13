import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";

export interface AuthEnvironment {
	AUTH_DB: D1Database;
	BETTER_AUTH_URL: string;
	BETTER_AUTH_SECRET: string;
	MCP_RESOURCE_URL: string;
}

export function createAuth(environment: AuthEnvironment) {
	if (environment.BETTER_AUTH_SECRET.length < 32) {
		throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters.");
	}

	return betterAuth({
		baseURL: environment.BETTER_AUTH_URL,
		secret: environment.BETTER_AUTH_SECRET,
		database: environment.AUTH_DB,
		disabledPaths: ["/token"],
		emailAndPassword: { enabled: true },
		plugins: [
			jwt({ disableSettingJwtHeader: true }),
			mcp({
				loginPage: "/sign-in",
				consentPage: "/consent",
				resource: environment.MCP_RESOURCE_URL,
				// The OAuth reference becomes this signed-in session's active company.
				// The consent page asks users with multiple companies to choose it.
				clientReference: ({ session }) =>
					typeof session?.activeOrganizationId === "string"
						? session.activeOrganizationId
						: undefined,
				scopes: ["mcp:read", "mcp:write"],
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultScopes: ["mcp:read", "mcp:write"],
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user) {
						return {};
					}

					const orgId = await resolveOrganizationId(
						environment.AUTH_DB,
						user.id,
						referenceId,
						user.name,
					);
					return { orgId };
				},
			}),
			organization({
				creatorRole: "admin",
			}),
		],
	});
}

async function resolveOrganizationId(
	database: D1Database,
	userId: string,
	referenceId: string | undefined,
	userName: string,
): Promise<string> {
	if (referenceId !== undefined && referenceId !== "") {
		const membership = await database
			.prepare("SELECT organizationId FROM member WHERE organizationId = ? AND userId = ?")
			.bind(referenceId, userId)
			.first<{ organizationId: string }>();
		if (!membership) {
			throw new Error("The selected company is not available to this user.");
		}
		return membership.organizationId;
	}

	const memberships = await database
		.prepare("SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 2")
		.bind(userId)
		.all<{ organizationId: string }>();

	if (memberships.results.length > 1) {
		throw new Error("A company must be selected before this user can receive an MCP token.");
	}
	if (memberships.results.length === 1) {
		return memberships.results[0]!.organizationId;
	}

	const organizationId = crypto.randomUUID();
	const now = new Date().toISOString();
	const slug = `personal-${crypto.randomUUID()}`;
	const organizationName = `${userName.trim().slice(0, 100) || "Personal"}'s company`;

	await database.batch([
		database
			.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
			.bind(organizationId, organizationName, slug, now),
		database
			.prepare(
				"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)",
			)
			.bind(crypto.randomUUID(), organizationId, userId, now),
	]);

	return organizationId;
}
