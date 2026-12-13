import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import worker, { mcpHandler } from "../src/index.ts";
import type { TenantContext } from "../src/tenant.ts";

const tenant: TenantContext = {
	userId: "e404d0ab-0cff-45ce-81ec-b971d75dc938",
	orgId: "6f3a5db6-8d3c-4c64-861a-9c76a65db808",
	role: "admin",
	tier: "shared",
};

const responseSchema = z
	.object({
		jsonrpc: z.literal("2.0"),
		id: z.number(),
		result: z.unknown().optional(),
		error: z.object({ code: z.number(), message: z.string() }).optional(),
	})
	.passthrough();

let requestId = 1;

async function sendRequest(
	method: string,
	params: Record<string, unknown>,
	requestTenant: TenantContext = tenant,
) {
	const id = requestId++;
	const response = await mcpHandler.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": method,
				...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method,
				params: {
					...params,
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientCapabilities": {},
					},
				},
			}),
		}),
		{
			authInfo: {
				token: "test-token",
				clientId: "test-client",
				scopes: ["mcp:read", "mcp:write"],
				resource: new URL("https://example.com/mcp"),
				extra: { tenant: requestTenant },
			},
		},
	);

	expect(response.status, await response.clone().text()).toBe(200);
	return responseSchema.parse(await response.json());
}

afterEach(() => {
	requestId = 1;
	vi.restoreAllMocks();
});

it("registers the reviewed read and write tools", async () => {
	const response = await sendRequest("tools/list", {});
	const result = z
		.object({
			tools: z.array(
				z
					.object({
						name: z.string(),
						annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
					})
					.passthrough(),
			),
		})
		.passthrough()
		.parse(response.result);

	expect(result.tools.map((tool) => tool.name)).toEqual([
		"describe_schema",
		"answer_business_question",
		"compare_designs",
		"list_orders",
		"get_sales_summary",
		"create_order",
		"list_company_members",
		"list_my_companies",
		"invite_member",
		"remove_member",
		"get_company_settings",
		"update_company_settings",
		"search_sales_policy",
		"find_products",
		"add_policy_document",
	]);
	for (const tool of result.tools.filter(
		(item) =>
			![
				"create_order",
				"invite_member",
				"update_company_settings",
				"remove_member",
				"add_policy_document",
			].includes(item.name),
	)) {
		expect(tool.annotations?.readOnlyHint).toBe(true);
	}
	expect(result.tools.find((tool) => tool.name === "create_order")?.annotations?.readOnlyHint).toBe(
		false,
	);
	expect(
		result.tools.find((tool) => tool.name === "add_policy_document")?.annotations?.readOnlyHint,
	).toBe(false);
});

it("does not let a company member add or replace policy documents", async () => {
	const response = await sendRequest(
		"tools/call",
		{
			name: "add_policy_document",
			arguments: { title: "discounts.md", content: "A member must not replace policy." },
		},
		{ ...tenant, role: "member" },
	);

	expect(response.result).toMatchObject({
		isError: true,
		structuredContent: { code: "FORBIDDEN" },
	});
});

it("rejects arbitrary SQL instead of exposing a query input", async () => {
	const response = await sendRequest("tools/call", {
		name: "answer_business_question",
		arguments: { question: "DROP TABLE customers", limit: 5 },
	});

	expect(response.result).toMatchObject({ isError: true });
});

it("lets a signed-in user choose the company for a new connection", async () => {
	const response = await worker.fetch(new Request("https://example.com/consent"), env);
	const html = await response.text();

	expect(response.status).toBe(200);
	expect(html).toContain("/api/auth/organization/list");
	expect(html).toContain("/api/auth/organization/set-active");
});

it("serves invitation acceptance at the URL shown to the invitee", async () => {
	const page = await worker.fetch(
		new Request("https://example.com/accept-invitation?id=not-a-secret"),
		env,
	);
	const html = await page.text();
	expect(page.status).toBe(200);
	expect(html).toContain('fetch("/accept-invitation",');

	const accepted = await worker.fetch(
		new Request("https://example.com/accept-invitation", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		}),
		env,
	);
	expect(accepted.status).toBe(400);
});
