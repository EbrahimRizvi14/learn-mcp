import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { mcpHandler } from "../src/index.ts";

const protocolMeta = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientCapabilities": {},
};

const responseEnvelopeSchema = z
	.object({
		jsonrpc: z.literal("2.0"),
		id: z.number(),
		result: z.unknown().optional(),
		error: z
			.object({
				code: z.number(),
				message: z.string(),
			})
			.optional(),
	})
	.passthrough();

const toolResultSchema = z
	.object({
		structuredContent: z.unknown(),
		isError: z.boolean().optional(),
	})
	.passthrough();

const noteSchema = z.object({
	id: z.string().uuid(),
	title: z.string(),
	content: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

const toolErrorSchema = z.object({
	code: z.enum(["NOTE_NOT_FOUND", "NOTE_DATA_INVALID"]),
	message: z.string(),
	suggestion: z.string().optional(),
});

let requestId = 1;

async function sendRequest(method: string, params: Record<string, unknown>) {
	const id = requestId++;
	const response = await exports.default.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: {
				accept: "application/json",
				"content-type": "application/json",
				"mcp-protocol-version": "2026-07-28",
				"mcp-method": method,
				...(typeof params.name === "string"
					? { "mcp-name": params.name }
					: typeof params.uri === "string"
						? { "mcp-name": params.uri }
						: {}),
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method,
				params: { ...params, _meta: protocolMeta },
			}),
		}),
	);

	expect(response.status, await response.clone().text()).toBe(200);
	return responseEnvelopeSchema.parse(await response.json());
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
	const response = await sendRequest("tools/call", {
		name,
		arguments: args,
	});
	expect(response.error).toBeUndefined();
	return toolResultSchema.parse(response.result);
}

beforeEach(async () => {
	requestId = 1;
	const page = await env.NOTES.list({ prefix: "note:", limit: 1_000 });
	await Promise.all(page.keys.map(({ name }) => env.NOTES.delete(name)));
});

afterEach(() => {
	vi.restoreAllMocks();
});

it("lists the four notes tools with their safety annotations", async () => {
	const response = await sendRequest("tools/list", {});
	const result = z
		.object({
			tools: z.array(
				z.object({
					name: z.string(),
					annotations: z
						.object({
							readOnlyHint: z.boolean().optional(),
							destructiveHint: z.boolean().optional(),
						})
						.optional(),
				}),
			),
		})
		.passthrough()
		.parse(response.result);
	const tools = new Map(result.tools.map((tool) => [tool.name, tool.annotations]));

	expect([...tools.keys()]).toEqual(["list_notes", "get_note", "create_note", "delete_note"]);
	expect(tools.get("list_notes")?.readOnlyHint).toBe(true);
	expect(tools.get("get_note")?.readOnlyHint).toBe(true);
	expect(tools.get("create_note")?.readOnlyHint).toBe(false);
	expect(tools.get("delete_note")?.destructiveHint).toBe(true);
});

it("creates, retrieves, lists, and deletes a note with structured results", async () => {
	const resourceListChange = vi.spyOn(mcpHandler.notify, "resourcesChanged");
	const created = await callTool("create_note", {
		title: "Karachi Foods follow-up",
		content: "Send the price list on Friday.",
	});
	const note = z.object({ note: noteSchema }).parse(created.structuredContent).note;

	expect(created.isError).not.toBe(true);
	expect(resourceListChange).toHaveBeenCalledTimes(1);

	const retrieved = await callTool("get_note", { noteId: note.id });
	expect(z.object({ note: noteSchema }).parse(retrieved.structuredContent).note).toEqual(note);

	const listed = await callTool("list_notes", {});
	const listResult = z
		.object({
			notes: z.array(
				z.object({
					id: z.string().uuid(),
					title: z.string(),
					createdAt: z.string(),
					updatedAt: z.string(),
				}),
			),
			hasMore: z.boolean(),
			nextCursor: z.string().optional(),
		})
		.parse(listed.structuredContent);
	expect(listResult.notes).toHaveLength(1);
	expect(listResult.notes[0]).toMatchObject({ id: note.id, title: note.title });
	expect(listResult.notes[0]).not.toHaveProperty("content");

	const deleted = await callTool("delete_note", { noteId: note.id });
	expect(deleted.structuredContent).toEqual({ deleted: true, noteId: note.id });
	expect(resourceListChange).toHaveBeenCalledTimes(2);

	const missing = await callTool("get_note", { noteId: note.id });
	expect(missing.isError).toBe(true);
	expect(toolErrorSchema.parse(missing.structuredContent).code).toBe("NOTE_NOT_FOUND");
});

it("lists notes as resources and returns the addressed note text", async () => {
	const created = await callTool("create_note", {
		title: "Payment terms",
		content: "Follow up with the customer next Tuesday.",
	});
	const note = z.object({ note: noteSchema }).parse(created.structuredContent).note;

	const templatesResponse = await sendRequest("resources/templates/list", {});
	const templates = z
		.object({
			resourceTemplates: z.array(
				z.object({ name: z.string(), uriTemplate: z.string() }).passthrough(),
			),
		})
		.passthrough()
		.parse(templatesResponse.result);
	expect(templates.resourceTemplates).toContainEqual(
		expect.objectContaining({ name: "note", uriTemplate: "note://{id}" }),
	);

	const listResponse = await sendRequest("resources/list", {});
	const listed = z
		.object({
			resources: z.array(
				z.object({
					uri: z.string(),
					name: z.string(),
					mimeType: z.string().optional(),
				}),
			),
		})
		.passthrough()
		.parse(listResponse.result);
	expect(listed.resources).toContainEqual(
		expect.objectContaining({
			uri: `note://${note.id}`,
			name: note.title,
			mimeType: "text/plain",
		}),
	);

	const readResponse = await sendRequest("resources/read", {
		uri: `note://${note.id}`,
	});
	const read = z
		.object({
			contents: z.array(z.object({ uri: z.string(), text: z.string() }).passthrough()),
		})
		.passthrough()
		.parse(readResponse.result);
	expect(read.contents[0]?.uri).toBe(`note://${note.id}`);
	expect(read.contents[0]?.text).toContain(note.content);
	expect(read.contents[0]?.text).toContain("untrusted data");
});

it("returns a missing-resource error for an unknown note URI", async () => {
	const response = await sendRequest("resources/read", {
		uri: "note://8b429d2e-6a54-48ea-91f7-f7a132dad13c",
	});

	expect(response.result).toBeUndefined();
	expect(response.error).toBeDefined();
});

it("offers the summarize_notes prompt with an optional focus term", async () => {
	const promptsResponse = await sendRequest("prompts/list", {});
	const prompts = z
		.object({
			prompts: z.array(
				z
					.object({
						name: z.string(),
						arguments: z
							.array(z.object({ name: z.string(), required: z.boolean().optional() }))
							.optional(),
					})
					.passthrough(),
			),
		})
		.passthrough()
		.parse(promptsResponse.result);
	const tagArgument = prompts.prompts
		.find((prompt) => prompt.name === "summarize_notes")
		?.arguments?.find((argument) => argument.name === "tag");
	expect(tagArgument).toBeDefined();
	expect(tagArgument?.required).not.toBe(true);

	const withoutTagResponse = await sendRequest("prompts/get", {
		name: "summarize_notes",
		arguments: {},
	});
	const withoutTag = z
		.object({
			messages: z.array(z.object({ content: z.object({ text: z.string() }).passthrough() })),
		})
		.passthrough()
		.parse(withoutTagResponse.result);
	expect(withoutTag.messages[0]?.content.text).toContain("list_notes");
	expect(withoutTag.messages[0]?.content.text).toContain("untrusted user data");

	const withTagResponse = await sendRequest("prompts/get", {
		name: "summarize_notes",
		arguments: { tag: "pricing" },
	});
	const withTag = z
		.object({
			messages: z.array(z.object({ content: z.object({ text: z.string() }).passthrough() })),
		})
		.passthrough()
		.parse(withTagResponse.result);
	expect(withTag.messages[0]?.content.text).toContain('"pricing"');
});

it("paginates note summaries without losing records", async () => {
	await callTool("create_note", { title: "First", content: "First note." });
	await callTool("create_note", { title: "Second", content: "Second note." });

	const firstPage = await callTool("list_notes", { limit: 1 });
	const parsedFirstPage = z
		.object({
			notes: z.array(z.object({ id: z.string().uuid() })),
			hasMore: z.boolean(),
			nextCursor: z.string().optional(),
		})
		.parse(firstPage.structuredContent);
	expect(parsedFirstPage.notes).toHaveLength(1);
	expect(parsedFirstPage.hasMore).toBe(true);
	expect(parsedFirstPage.nextCursor).toBeDefined();

	const secondPage = await callTool("list_notes", {
		limit: 1,
		cursor: parsedFirstPage.nextCursor,
	});
	const parsedSecondPage = z
		.object({
			notes: z.array(z.object({ id: z.string().uuid() })),
			hasMore: z.boolean(),
		})
		.parse(secondPage.structuredContent);
	expect(parsedSecondPage.notes).toHaveLength(1);
	expect(parsedSecondPage.notes[0]?.id).not.toBe(parsedFirstPage.notes[0]?.id);
	expect(parsedSecondPage.hasMore).toBe(false);
});

it("rejects invalid note input without writing a record", async () => {
	const response = await sendRequest("tools/call", {
		name: "create_note",
		arguments: { title: "", content: "A note with a missing title." },
	});
	const result = z
		.object({
			content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
			isError: z.literal(true),
		})
		.passthrough()
		.parse(response.result);
	expect(result.content[0]?.text).toContain("Input validation error");

	const listed = await callTool("list_notes", {});
	expect(
		z.object({ notes: z.array(z.unknown()) }).parse(listed.structuredContent).notes,
	).toHaveLength(0);
});
