import { z } from "zod";

const tenantContextSchema = z
	.object({
		userId: z.string().min(1),
		orgId: z.string().uuid(),
		role: z.enum(["admin", "member"]),
	})
	.strict();

export type TenantContext = z.infer<typeof tenantContextSchema>;

export function parseTenantContext(value: unknown): TenantContext {
	return tenantContextSchema.parse(value);
}

export async function resolveTenant(
	database: D1Database,
	claims: Record<string, unknown>,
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

	const membership = await database
		.prepare(
			"SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
		)
		.bind(claimsSchema.data.orgId, claimsSchema.data.sub)
		.first<{ role: string }>();

	const parsed = tenantContextSchema.safeParse({
		userId: claimsSchema.data.sub,
		orgId: claimsSchema.data.orgId,
		role: membership?.role,
	});

	return parsed.success ? parsed.data : null;
}
