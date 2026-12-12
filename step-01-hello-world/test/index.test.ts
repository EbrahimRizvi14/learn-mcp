import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

const protocolMeta = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
};

const greetingResponseSchema = z
	.object({
		jsonrpc: z.literal("2.0"),
		id: z.number(),
		result: z
			.object({
				structuredContent: z.object({
					greeting: z.string(),
				}),
			})
			.passthrough(),
	})
	.passthrough();

async function callTool(
	name: string,
	args: Record<string, unknown>,
	id: number,
): Promise<Response> {
	return exports.default.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": "tools/call",
				"mcp-name": name,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: {
					name,
					arguments: args,
					_meta: protocolMeta,
				},
			}),
		}),
	);
}

it("keeps concurrent greeting results isolated to their requests", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `Test User ${index + 1}`);

	const results = await Promise.all(
		names.map(async (name, index) => {
			const response = await callTool("greet", { name }, index + 1);

			expect(response.status, await response.clone().text()).toBe(200);
			const payload = greetingResponseSchema.parse(await response.json());
			expect(payload.id).toBe(index + 1);
			return payload.result.structuredContent.greeting;
		}),
	);

	expect(results).toEqual(names.map((name) => `Hello, ${name}!`));
});

it("returns time for valid time zones and a clear error for invalid ones", async () => {
	const validResponse = await callTool("get_time", { timezone: "Asia/Karachi" }, 1);
	expect(validResponse.status, await validResponse.clone().text()).toBe(200);

	const validPayload = z
		.object({
			result: z.object({
				structuredContent: z.object({
					timezone: z.string(),
					localTime: z.string().min(1),
					isoTimestamp: z.string().datetime(),
				}),
			}),
		})
		.passthrough()
		.parse(await validResponse.json());
	expect(validPayload.result.structuredContent.timezone).toBe("Asia/Karachi");

	const invalidResponse = await callTool("get_time", { timezone: "Mars/Olympus" }, 2);
	expect(invalidResponse.status, await invalidResponse.clone().text()).toBe(200);
	const invalidPayload = z
		.object({
			result: z
				.object({
					isError: z.literal(true),
					structuredContent: z.object({
						code: z.literal("INVALID_TIMEZONE"),
						message: z.string(),
						suggestion: z.string(),
					}),
				})
				.passthrough(),
		})
		.passthrough()
		.parse(await invalidResponse.json());
	expect(invalidPayload.result.structuredContent.suggestion).toContain("Asia/Karachi");
});
