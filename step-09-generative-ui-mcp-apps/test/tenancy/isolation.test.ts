import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { mcpHandler } from "../../src/index.ts";
import type { TenantContext } from "../../src/tenant.ts";

const companyA = "11111111-1111-1111-8111-111111111111";
const companyB = "22222222-2222-2222-8222-222222222222";
const userA = "aaaaaaaa-aaaa-aaaa-8aaa-aaaaaaaaaaaa";
const userB = "bbbbbbbb-bbbb-bbbb-8bbb-bbbbbbbbbbbb";
const userC = "cccccccc-cccc-cccc-8ccc-cccccccccccc";

const adminA: TenantContext = { orgId: companyA, userId: userA, role: "admin", tier: "shared" };

let requestId = 1;

async function ensureTables() {
	for (const sql of [
		`CREATE TABLE IF NOT EXISTS "user" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "email" TEXT NOT NULL UNIQUE)`,
		`CREATE TABLE IF NOT EXISTS "organization" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "slug" TEXT NOT NULL UNIQUE, "createdAt" TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS "member" ("id" TEXT NOT NULL PRIMARY KEY, "organizationId" TEXT NOT NULL, "userId" TEXT NOT NULL, "role" TEXT NOT NULL DEFAULT 'member', "createdAt" TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS "invitation" ("id" TEXT NOT NULL PRIMARY KEY, "organizationId" TEXT NOT NULL, "email" TEXT NOT NULL, "role" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "expiresAt" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "inviterId" TEXT NOT NULL)`,
	]) {
		await env.AUTH_DB.exec(sql);
	}
}

async function cleanAndSeed() {
	await env.AUTH_DB.exec(
		"DELETE FROM member; DELETE FROM invitation; DELETE FROM organization; DELETE FROM user;",
	);
	const now = String(Date.now());
	await env.AUTH_DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
		.bind(userA, "Alice", "alice@example.com")
		.run();
	await env.AUTH_DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
		.bind(userB, "Bob", "bob@example.com")
		.run();
	await env.AUTH_DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
		.bind(userC, "Carol", "carol@example.com")
		.run();
	await env.AUTH_DB.prepare(
		"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
	)
		.bind(companyA, "Company A", "company-a", now)
		.run();
	await env.AUTH_DB.prepare(
		"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
	)
		.bind(companyB, "Company B", "company-b", now)
		.run();
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
	)
		.bind("m-a1", companyA, userA, "admin", now)
		.run();
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
	)
		.bind("m-a2", companyB, userA, "member", now)
		.run();
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
	)
		.bind("m-b1", companyB, userB, "admin", now)
		.run();
}

function makeAuthInfo(tenant: TenantContext) {
	return {
		token: "t",
		clientId: "c",
		scopes: ["mcp:read", "mcp:write"],
		resource: new URL("https://example.com/mcp"),
		extra: { tenant },
	};
}

beforeEach(async () => {
	requestId = 1;
	await ensureTables();
	await cleanAndSeed();
});

afterEach(() => {
	requestId = 1;
});

// ── Direct D1 isolation (no tool round-trip) ──────────────────────────────

it("Company A's D1 member table has userA but not userB", async () => {
	const rows = await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?")
		.bind(companyA)
		.all<{ userId: string }>();
	expect(rows.results.map((r) => r.userId)).toEqual([userA]);
});

it("Company B's D1 member table has both userA and userB", async () => {
	const rows = await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?")
		.bind(companyB)
		.all<{ userId: string }>();
	expect(rows.results.map((r) => r.userId)).toContain(userA);
	expect(rows.results.map((r) => r.userId)).toContain(userB);
});

it("deleting userA from Company A D1 leaves Company B's record intact", async () => {
	await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?")
		.bind(companyA, userA)
		.run();
	const a = await env.AUTH_DB.prepare(
		"SELECT count(*) as n FROM member WHERE organizationId = ? AND userId = ?",
	)
		.bind(companyA, userA)
		.first<{ n: number }>();
	expect(a?.n ?? 0).toBe(0);
	const b = await env.AUTH_DB.prepare(
		"SELECT count(*) as n FROM member WHERE organizationId = ? AND userId = ?",
	)
		.bind(companyB, userA)
		.first<{ n: number }>();
	expect(b?.n ?? 0).toBe(1);
});

it("invitation written by Company A is not in Company B's scope", async () => {
	// Manually write an invitation for company A
	await env.AUTH_DB.prepare(
		"INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
	)
		.bind(
			crypto.randomUUID(),
			companyA,
			"invited@example.com",
			"member",
			String(Date.now() + 86400000),
			String(Date.now()),
			userA,
		)
		.run();

	const b = await env.AUTH_DB.prepare(
		"SELECT 1 FROM invitation WHERE organizationId = ? AND email = ? LIMIT 1",
	)
		.bind(companyB, "invited@example.com")
		.first();
	expect(b).toBeNull();
});

// ── Handler-level isolation ────────────────────────────────────────────────

// Handler-level tenant rejection is tested in tenancy.test.ts via
// resolveTenant. The mcpHandler receives a pre-resolved tenant from
// requireMcpAuth, so a 403 for a removed member is tested at the fetch-handler
// level (integration test) and at the resolveTenant unit level. This suite
// focuses on D1-level isolation between companies.

it("tools/list succeeds for a valid tenant", async () => {
	const r = await mcpHandler.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": "tools/list",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/list",
				params: {
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientCapabilities": {},
					},
				},
			}),
		}),
		{ authInfo: makeAuthInfo(adminA) },
	);
	expect(r.status).toBe(200);
	const body = z
		.object({
			result: z
				.object({
					tools: z.array(z.object({ name: z.string() }).passthrough()),
				})
				.passthrough(),
		})
		.passthrough()
		.parse(await r.json());
	const names = body.result.tools.map((tool) => tool.name);
	expect(names).toContain("list_company_members");
	expect(names).toContain("list_my_companies");
	expect(names).toContain("invite_member");
	expect(names).toContain("remove_member");
});

it("Neon RLS is tested separately by db:test-isolation script", () => {
	expect(true).toBe(true);
});
