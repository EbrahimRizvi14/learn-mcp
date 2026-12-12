import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetingInputSchema = z
	.object({
		name: z
			.string()
			.trim()
			.min(1)
			.max(80)
			.describe("The person's name to include in the greeting."),
	})
	.strict();

const greetingOutputSchema = z
	.object({
		greeting: z.string(),
	})
	.strict();

function isSupportedTimeZone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone });
		return true;
	} catch (error) {
		if (error instanceof RangeError) {
			return false;
		}

		throw error;
	}
}

const timeInputSchema = z
	.object({
		timezone: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.optional()
			.describe("IANA time-zone identifier; defaults to UTC."),
	})
	.strict();

const timeOutputSchema = z
	.object({
		timezone: z.string(),
		localTime: z.string(),
		isoTimestamp: z.string(),
	})
	.strict();

const timeErrorSchema = z
	.object({
		code: z.literal("INVALID_TIMEZONE"),
		message: z.string(),
		suggestion: z.string(),
	})
	.strict();

const timeResultSchema = z.union([timeOutputSchema, timeErrorSchema]);

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			description:
				"Give a person a friendly greeting. Use this when the user asks to greet or welcome someone by name.",
			inputSchema: greetingInputSchema,
			outputSchema: greetingOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const result = greetingOutputSchema.parse({
				greeting: `Hello, ${name}!`,
			});

			return {
				content: [{ type: "text", text: result.greeting }],
				structuredContent: result,
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			description:
				"Get the current date and time. Use this when the user asks what time it is; provide an IANA time zone such as Asia/Karachi when they name a location.",
			inputSchema: timeInputSchema,
			outputSchema: timeResultSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const selectedTimezone = timezone ?? "UTC";
			if (!isSupportedTimeZone(selectedTimezone)) {
				const result = timeErrorSchema.parse({
					code: "INVALID_TIMEZONE",
					message: `The time-zone identifier "${selectedTimezone}" is not supported.`,
					suggestion: "Use a valid IANA time zone, such as Asia/Karachi.",
				});

				return {
					isError: true,
					content: [{ type: "text", text: result.message }],
					structuredContent: result,
				};
			}

			const now = new Date();
			const result = timeOutputSchema.parse({
				timezone: selectedTimezone,
				localTime: new Intl.DateTimeFormat("en-US", {
					timeZone: selectedTimezone,
					dateStyle: "medium",
					timeStyle: "long",
				}).format(now),
				isoTimestamp: now.toISOString(),
			});

			return {
				content: [
					{
						type: "text",
						text: `Current time in ${result.timezone}: ${result.localTime}.`,
					},
				],
				structuredContent: result,
			};
		},
	);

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
