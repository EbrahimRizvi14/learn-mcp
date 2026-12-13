import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./database.ts";
import { tenantKey } from "./tenant.ts";
import type { TenantContext } from "./tenant.ts";

const settingsInputSchema = z.object({}).strict();
const settingsOutputSchema = z
	.object({
		currency: z.string().regex(/^[A-Z]{3}$/),
		fiscal_year_start_month: z.number().int().min(1).max(12),
		sales_threshold: z.number().nonnegative(),
	})
	.strict();
const updateSettingsInputSchema = z
	.object({
		currency: z
			.string()
			.regex(/^[A-Z]{3}$/)
			.optional(),
		fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
		sales_threshold: z.number().nonnegative().optional(),
	})
	.strict();
const forbiddenSchema = z
	.object({
		code: z.literal("FORBIDDEN"),
		message: z.string(),
	})
	.strict();

export function registerCompanySettingsTools(
	server: McpServer,
	getConnectionString: () => Promise<string>,
	settingsCache: KVNamespace | undefined,
	tenant: TenantContext,
): void {
	const cacheKey = settingsCache ? tenantKey(tenant, "settings") : undefined;

	async function readFromCache(): Promise<z.infer<typeof settingsOutputSchema> | null> {
		if (!settingsCache || !cacheKey) return null;
		try {
			const cached = await settingsCache.get(cacheKey);
			if (!cached) return null;
			const parsed = settingsOutputSchema.safeParse(JSON.parse(cached));
			return parsed.success ? parsed.data : null;
		} catch {
			return null;
		}
	}

	async function writeToCache(value: Record<string, unknown>, ttl = 600): Promise<void> {
		if (!settingsCache || !cacheKey) return;
		try {
			await settingsCache.put(cacheKey, JSON.stringify(value), { expirationTtl: ttl });
		} catch {
			// Cache write failure is not fatal
		}
	}

	async function clearCache(): Promise<void> {
		if (!settingsCache || !cacheKey) return;
		try {
			await settingsCache.delete(cacheKey);
		} catch {
			// Cache delete failure is not fatal
		}
	}

	server.registerTool(
		"get_company_settings",
		{
			description:
				"Read the signed-in company's display settings — currency, fiscal year start month and sales threshold. These are cached in KV for speed.",
			inputSchema: settingsInputSchema,
			outputSchema: z.union([settingsOutputSchema, forbiddenSchema]),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const fromCache = await readFromCache();
				if (fromCache) {
					return {
						content: [
							{
								type: "text",
								text: `Settings (cached): ${fromCache.currency}, FY starts month ${fromCache.fiscal_year_start_month}, threshold ${fromCache.sales_threshold}.`,
							},
						],
						structuredContent: fromCache,
					};
				}

				const settings = await forTenant(await getConnectionString(), tenant, async (client) => {
					const result = await client.query(
						`SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold
						FROM public.company_settings WHERE org_id = $1`,
						[tenant.orgId],
					);
					return result.rows[0] as Record<string, unknown> | undefined;
				});

				if (!settings) {
					const defaults = {
						currency: "USD",
						fiscal_year_start_month: 1,
						sales_threshold: 0,
					};
					await writeToCache(defaults, 300);
					return {
						content: [
							{ type: "text", text: "Using default settings (no custom configuration yet)." },
						],
						structuredContent: defaults,
					};
				}

				const parsed = settingsOutputSchema.parse(settings);
				await writeToCache(parsed, 600);
				return {
					content: [
						{
							type: "text",
							text: `Settings: ${parsed.currency}, FY starts month ${parsed.fiscal_year_start_month}, threshold ${parsed.sales_threshold}.`,
						},
					],
					structuredContent: parsed,
				};
			} catch {
				return {
					isError: true,
					content: [{ type: "text", text: "Could not read company settings." }],
				};
			}
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			description:
				"Update the signed-in company's display settings. Company admins only; the server checks the current role on every call. Pass only the fields to change; omitted fields stay as they are. The cache is cleared so the next read is fresh.",
			inputSchema: updateSettingsInputSchema,
			outputSchema: z.union([settingsOutputSchema, forbiddenSchema]),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async (input) => {
			if (tenant.role !== "admin") {
				return {
					isError: true,
					content: [{ type: "text", text: "This action requires a company admin." }],
					structuredContent: forbiddenSchema.parse({
						code: "FORBIDDEN",
						message: "This action requires a company admin.",
					}),
				};
			}

			try {
				const settings = await forTenant(await getConnectionString(), tenant, async (client) => {
					const current = await client.query(
						`SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold
						FROM public.company_settings WHERE org_id = $1`,
						[tenant.orgId],
					);
					const row = current.rows[0] as Record<string, unknown> | undefined;
					const updated = {
						currency: input.currency ?? (row?.currency as string) ?? "USD",
						fiscal_year_start_month:
							input.fiscal_year_start_month ?? (row?.fiscal_year_start_month as number) ?? 1,
						sales_threshold: input.sales_threshold ?? (row?.sales_threshold as number) ?? 0,
					};

					await client.query(
						`INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, updated_at)
						VALUES ($1, $2, $3, $4, $5, now())
						ON CONFLICT (org_id) DO UPDATE SET
							currency = COALESCE($2, company_settings.currency),
							fiscal_year_start_month = COALESCE($3, company_settings.fiscal_year_start_month),
							sales_threshold = COALESCE($4, company_settings.sales_threshold),
							updated_by = $5,
							updated_at = now()`,
						[
							tenant.orgId,
							updated.currency,
							updated.fiscal_year_start_month,
							updated.sales_threshold,
							tenant.userId,
						],
					);

					return updated;
				});

				const parsed = settingsOutputSchema.parse(settings);
				await clearCache();
				return {
					content: [
						{
							type: "text",
							text: `Settings updated: ${parsed.currency}, FY starts month ${parsed.fiscal_year_start_month}, threshold ${parsed.sales_threshold}.`,
						},
					],
					structuredContent: parsed,
				};
			} catch {
				return {
					isError: true,
					content: [{ type: "text", text: "Could not update company settings." }],
				};
			}
		},
	);
}
