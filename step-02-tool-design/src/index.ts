import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { registerNoteTools } from "./notes.ts";

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "1.0.0",
	});

	registerNoteTools(server, env.NOTES);
	return server;
}

const mcpHandler = createMcpHandler(createServer, {
	route: "/mcp",
	responseMode: "json",
});

export default {
	fetch(request, env, context) {
		return mcpHandler(request, env, context);
	},
} satisfies ExportedHandler;
