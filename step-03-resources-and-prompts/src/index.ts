import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { registerNoteTools } from "./notes.ts";
import { registerNoteResources } from "./resources.ts";
import { registerNotePrompts } from "./prompts.ts";

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-03",
		version: "1.0.0",
	});

	registerNoteTools(server, env.NOTES, () => mcpHandler.notify.resourcesChanged());
	registerNoteResources(server, env.NOTES);
	registerNotePrompts(server);
	return server;
}

export const mcpHandler = createMcpHandler(createServer, {
	route: "/mcp",
	responseMode: "json",
});

export default {
	fetch(request, env, context) {
		return mcpHandler(request, env, context);
	},
} satisfies ExportedHandler;
