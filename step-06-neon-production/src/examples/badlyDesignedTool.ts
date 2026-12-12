import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadlyDesignedTool(server: McpServer): void {
	server.registerTool(
		"manage",
		{
			inputSchema: z
				.object({
					action: z.string(),
					payload: z.unknown().optional(),
				})
				.strict(),
		},
		async ({ action }) => ({
			content: [{ type: "text", text: `Handled ${action}.` }],
		}),
	);
}
