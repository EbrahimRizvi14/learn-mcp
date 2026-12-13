import { z } from "zod";

// Only roles this server understands. An unknown role fails closed instead of
// being treated as a member, so a new role in Better Auth cannot silently
// grant access to a tool.
const tenantRoleSchema = z.enum(["admin", "member"]);
const tenantTierSchema = z.enum(["shared", "enterprise"]);

export type TenantRole = z.infer<typeof tenantRoleSchema>;
export type TenantTier = z.infer<typeof tenantTierSchema>;

const tenantContextSchema = z
	.object({
		orgId: z.string().uuid(),
		userId: z.string().min(1),
		role: tenantRoleSchema,
		tier: tenantTierSchema,
	})
	.strict();

export type TenantContext = z.infer<typeof tenantContextSchema>;

export function parseTenantContext(value: unknown): TenantContext {
	return tenantContextSchema.parse(value);
}

// The router owns the mapping from a company to its database. It is a function
// rather than a direct query here, so the tenant module never imports a database
// driver and a test can stand in for the router.
export type TenantTierLookup = (orgId: string) => Promise<TenantTier>;

// Resolution runs once per request, before any tool, resource or prompt handler.
// Membership and role are read fresh from the database every time: a removed
// member or a demoted admin loses access on the next call, even though the
// access token has not expired.
export async function resolveTenant(
	database: D1Database,
	claims: Record<string, unknown>,
	lookupTier: TenantTierLookup,
): Promise<TenantContext | null> {
	const claimsSchema = z
		.object({
			sub: z.string().min(1),
			orgId: z.string().uuid(),
		})
		.passthrough()
		.safeParse(claims);

	if (!claimsSchema.success) {
		return null;
	}

	const { sub: userId, orgId } = claimsSchema.data;

	const membership = await database
		.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
		.bind(orgId, userId)
		.first<{ role: string }>();

	const role = tenantRoleSchema.safeParse(membership?.role);
	if (!role.success) {
		return null;
	}

	const tier = tenantTierSchema.safeParse(await lookupTier(orgId));
	if (!tier.success) {
		throw new Error("The company's database tier is not one this server supports.");
	}

	return { orgId, userId, role: role.data, tier: tier.data };
}

const tenantKeyPartSchema = z.union([
	z
		.string()
		.min(1)
		.max(120)
		.regex(
			/^[A-Za-z0-9._@-]+$/,
			"A key part may contain only letters, digits, dot, dash, underscore and @.",
		),
	z.number().int().nonnegative(),
]);

// Every key that leaves a request starts with the company. Colons separate the
// parts, so a part cannot contain one: that would let two different calls build
// the same key.
export function tenantKey(
	tenant: Pick<TenantContext, "orgId">,
	...parts: (string | number)[]
): string {
	if (parts.length === 0) {
		throw new Error("tenantKey needs at least one part after the company.");
	}

	const orgId = tenantContextSchema.shape.orgId.parse(tenant.orgId);
	const suffix = parts.map((part) => tenantKeyPartSchema.parse(part)).join(":");
	return `org:${orgId}:${suffix}`;
}

export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
	const orgId = tenantContextSchema.shape.orgId.parse(tenant.orgId);
	const userId = z
		.string()
		.min(1)
		.max(120)
		.regex(/^[A-Za-z0-9._@-]+$/)
		.parse(tenant.userId);
	return `org:${orgId}:user:${userId}`;
}

// A message, Workflow parameter, task or event carries who it acts for. It does
// not carry the role: background work re-checks membership and role right before
// it does anything consequential.
const tenantEnvelopeSchema = z
	.object({
		orgId: z.string().uuid(),
		userId: z.string().min(1),
		requestId: z.string().min(1).max(128),
	})
	.strict();

export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function createTenantEnvelope(
	tenant: Pick<TenantContext, "orgId" | "userId">,
	requestId: string = crypto.randomUUID(),
): TenantEnvelope {
	return tenantEnvelopeSchema.parse({
		orgId: tenant.orgId,
		userId: tenant.userId,
		requestId,
	});
}

export function parseTenantEnvelope(value: unknown): TenantEnvelope {
	return tenantEnvelopeSchema.parse(value);
}
