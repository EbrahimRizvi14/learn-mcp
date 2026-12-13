import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { mcpHandler } from "../src/index.ts";
import {
	createTenantEnvelope,
	parseTenantEnvelope,
	resolveTenant,
	tenantKey,
	tenantObjectName,
	type TenantContext,
	type TenantTierLookup,
} from "../src/tenant.ts";
import { parseTenantRow, requireHyperdrive, routeTenant } from "../src/tenant-router.ts";

const companyA = "6f3a5db6-8d3c-4c64-861a-9c76a65db808";
const companyB = "9c1e7f2a-4b6d-4e8f-9a0b-1c2d3e4f5a6b";
const userA = "e404d0ab-0cff-45ce-81ec-b971d75dc938";
const userB = "2b7c9d1e-3f5a-4b6c-8d0e-1f2a3b4c5d6e";

const adminA: TenantContext = { orgId: companyA, userId: userA, role: "admin", tier: "shared" };
const memberA: TenantContext = { orgId: companyA, userId: userA, role: "member", tier: "shared" };

const sharedTier: TenantTierLookup = async () => "shared";

async function resetMemberTable(...rows: { orgId: string; userId: string; role: string }[]) {
	await env.AUTH_DB.prepare("DROP TABLE IF EXISTS member").run();
	await env.AUTH_DB.prepare(
		"CREATE TABLE member (organizationId TEXT NOT NULL, userId TEXT NOT NULL, role TEXT NOT NULL)",
	).run();
	for (const row of rows) {
		await env.AUTH_DB.prepare("INSERT INTO member (organizationId, userId, role) VALUES (?, ?, ?)")
			.bind(row.orgId, row.userId, row.role)
			.run();
	}
}

async function setRole(userId: string, role: string) {
	await env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ?").bind(role, userId).run();
}

async function removeMember(userId: string) {
	await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(userId).run();
}

beforeEach(async () => {
	await resetMemberTable({ orgId: companyA, userId: userA, role: "admin" });
});

afterEach(() => {
	requestId = 1;
	vi.restoreAllMocks();
});

it("resolves the company, user, current role and tier once per request", async () => {
	const tenant = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, sharedTier);

	expect(tenant).toEqual({ orgId: companyA, userId: userA, role: "admin", tier: "shared" });
});

it("asks the router for the company's tier", async () => {
	const lookup = vi.fn<TenantTierLookup>(async () => "enterprise");

	const tenant = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, lookup);

	expect(tenant?.tier).toBe("enterprise");
	expect(lookup).toHaveBeenCalledTimes(1);
	expect(lookup).toHaveBeenCalledWith(companyA);
});

it("refuses a tier the server does not support", async () => {
	await expect(
		resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, async () => "free" as never),
	).rejects.toThrow("not one this server supports");
});

it("refuses a token whose company the user does not belong to", async () => {
	const tenant = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyB }, sharedTier);

	expect(tenant).toBeNull();
});

it("refuses a token for another user in the same company", async () => {
	const tenant = await resolveTenant(env.AUTH_DB, { sub: userB, orgId: companyA }, sharedTier);

	expect(tenant).toBeNull();
});

it("refuses a removed member on the next request, although the token is still valid", async () => {
	await removeMember(userA);

	const tenant = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, sharedTier);

	expect(tenant).toBeNull();
});

it("reads a demoted admin's new role from the database", async () => {
	const before = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, sharedTier);
	expect(before?.role).toBe("admin");

	await setRole(userA, "member");
	const after = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, sharedTier);
	expect(after?.role).toBe("member");
});

it("fails closed for a role the server does not understand", async () => {
	await setRole(userA, "owner");

	const tenant = await resolveTenant(env.AUTH_DB, { sub: userA, orgId: companyA }, sharedTier);

	expect(tenant).toBeNull();
});

it("refuses claims without a company or a user", async () => {
	expect(await resolveTenant(env.AUTH_DB, { sub: userA }, sharedTier)).toBeNull();
	expect(await resolveTenant(env.AUTH_DB, { orgId: companyA }, sharedTier)).toBeNull();
	expect(
		await resolveTenant(env.AUTH_DB, { sub: userA, orgId: "not-a-company" }, sharedTier),
	).toBeNull();
});

it("keeps KV keys inside the company's namespace", () => {
	expect(tenantKey(adminA, "settings")).toBe(`org:${companyA}:settings`);
	expect(tenantKey(adminA, "user", userA, "settings")).toBe(
		`org:${companyA}:user:${userA}:settings`,
	);
	expect(tenantKey(adminA, 2)).toBe(`org:${companyA}:2`);
});

it("refuses key parts that could collide with the namespace separator", () => {
	expect(() => tenantKey(adminA, "settings:another-company")).toThrow();
	expect(() => tenantKey(adminA, "")).toThrow();
	expect(() => tenantKey(adminA)).toThrow();
	expect(() => tenantKey(adminA, 1.5)).toThrow();
});

it("builds Durable Object names from verified IDs only", () => {
	expect(tenantObjectName(adminA)).toBe(`org:${companyA}:user:${userA}`);
	expect(() => tenantObjectName({ orgId: companyA, userId: "a:b" })).toThrow();
});

it("builds a tenant envelope for background work", () => {
	const envelope = createTenantEnvelope(adminA, "request-1");

	expect(envelope).toEqual({ orgId: companyA, userId: userA, requestId: "request-1" });
	expect(parseTenantEnvelope(envelope)).toEqual(envelope);
	expect(createTenantEnvelope(adminA).requestId).toMatch(/^[0-9a-f-]{36}$/);
	expect(() => parseTenantEnvelope({ orgId: companyA, userId: userA })).toThrow();
});

const responseSchema = z
	.object({
		jsonrpc: z.literal("2.0"),
		id: z.number(),
		result: z.unknown().optional(),
		error: z.object({ code: z.number(), message: z.string() }).optional(),
	})
	.passthrough();

let requestId = 1;

async function sendRequest(tenant: TenantContext, method: string, params: Record<string, unknown>) {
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
				extra: { tenant },
			},
		},
	);

	expect(response.status, await response.clone().text()).toBe(200);
	return responseSchema.parse(await response.json());
}

async function callTool(tenant: TenantContext, name: string, args: Record<string, unknown>) {
	return sendRequest(tenant, "tools/call", { name, arguments: args });
}

it("refuses an admin tool for a member on the next call", async () => {
	const response = await callTool(memberA, "list_company_members", {});

	expect(response.result).toMatchObject({
		isError: true,
		structuredContent: { code: "FORBIDDEN" },
	});
});

it("rejects a tool argument that names another company", async () => {
	const response = await callTool(adminA, "list_orders", { limit: 5, orgId: companyB });

	const rejected =
		response.error !== undefined ||
		(response.result as { isError?: boolean } | undefined)?.isError === true;
	expect(rejected).toBe(true);
});

it("gives no tool a company or user input", async () => {
	const response = await sendRequest(adminA, "tools/list", {});
	const result = z
		.object({
			tools: z.array(
				z
					.object({
						name: z.string(),
						inputSchema: z.object({ properties: z.record(z.string(), z.unknown()) }).passthrough(),
					})
					.passthrough(),
			),
		})
		.passthrough()
		.parse(response.result);

	const inputs = result.tools.flatMap((tool) =>
		Object.keys(tool.inputSchema.properties).map((property) => `${tool.name}.${property}`),
	);

	expect(inputs.filter((input) => /\.(org|user)_?id$/i.test(input))).toEqual([]);
});

function fakeHyperdrive(connectionString: string): Hyperdrive {
	// The router only reads the connection string; the runtime provides the rest.
	return { connectionString } as unknown as Hyperdrive;
}

const enterpriseA: TenantContext = { ...adminA, tier: "enterprise" };

it("sends a shared company straight to the shared database", async () => {
	const lookup = vi.fn(async () => ({ tier: "shared" as const, binding: "HYPERDRIVE" }));

	const connection = await routeTenant(
		{ HYPERDRIVE: fakeHyperdrive("postgres://shared") },
		adminA,
		lookup,
	);

	expect(connection).toBe("postgres://shared");
	expect(lookup).not.toHaveBeenCalled();
});

it("sends an enterprise company to the database its row names", async () => {
	const connection = await routeTenant(
		{
			HYPERDRIVE: fakeHyperdrive("postgres://shared"),
			HYPERDRIVE_ENTERPRISE: fakeHyperdrive("postgres://enterprise"),
		},
		enterpriseA,
		async () => ({ tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" }),
	);

	expect(connection).toBe("postgres://enterprise");
});

it("fails closed when an enterprise company's binding is missing", async () => {
	await expect(
		routeTenant({ HYPERDRIVE: fakeHyperdrive("postgres://shared") }, enterpriseA, async () => ({
			tier: "enterprise",
			binding: "HYPERDRIVE_ENTERPRISE",
		})),
	).rejects.toThrow("HYPERDRIVE_ENTERPRISE is not available");
});

it("refuses a company whose tier changed during the request", async () => {
	await expect(
		routeTenant(
			{
				HYPERDRIVE: fakeHyperdrive("postgres://shared"),
				HYPERDRIVE_ENTERPRISE: fakeHyperdrive("postgres://enterprise"),
			},
			enterpriseA,
			async () => ({ tier: "shared", binding: "HYPERDRIVE" }),
		),
	).rejects.toThrow("changed during this request");
});

it("treats a company without a tenants row as shared", () => {
	expect(parseTenantRow(undefined)).toEqual({ tier: "shared", binding: "HYPERDRIVE" });
	expect(parseTenantRow({ tier: "enterprise", database_binding: "HYPERDRIVE_ENTERPRISE" })).toEqual(
		{ tier: "enterprise", binding: "HYPERDRIVE_ENTERPRISE" },
	);
});

it("refuses a tenants row that could reach an unexpected binding", () => {
	expect(() =>
		parseTenantRow({ tier: "shared", database_binding: "HYPERDRIVE_ENTERPRISE" }),
	).toThrow();
	expect(() => parseTenantRow({ tier: "enterprise", database_binding: "D1" })).toThrow();
	expect(() => parseTenantRow({ tier: "free", database_binding: "HYPERDRIVE" })).toThrow();
	expect(() => requireHyperdrive({}, "HYPERDRIVE_ENTERPRISE")).toThrow("not available");
});
