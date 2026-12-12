import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant.ts";

const memberSchema = z
	.object({
		id: z.string().min(1),
		name: z.string(),
		email: z.email(),
		role: z.enum(["admin", "member"]),
	})
	.strict();

const memberListSchema = z.object({ members: z.array(memberSchema) }).strict();
const forbiddenSchema = z
	.object({
		code: z.literal("FORBIDDEN"),
		message: z.string(),
	})
	.strict();

export function registerAdminTools(
	server: McpServer,
	database: D1Database,
	tenant: TenantContext,
): void {
	server.registerTool(
		"list_company_members",
		{
			description:
				"List the signed-in user's company members. This is available only to company admins; the server checks the current role on every call.",
			inputSchema: z.object({}).strict(),
			outputSchema: z.union([memberListSchema, forbiddenSchema]),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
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

			const result = await database
				.prepare(
					"SELECT user.id, user.name, user.email, member.role FROM member INNER JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY user.name, user.id LIMIT 100",
				)
				.bind(tenant.orgId)
				.all<z.infer<typeof memberSchema>>();

			const members = result.results.map((member) => memberSchema.parse(member));
			return {
				content: [{ type: "text", text: `Found ${members.length} company members.` }],
				structuredContent: memberListSchema.parse({ members }),
			};
		},
	);
}
