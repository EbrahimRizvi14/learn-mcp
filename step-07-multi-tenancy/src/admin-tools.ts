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
const inviteInputSchema = z
	.object({
		email: z.string().email("Provide a valid email address."),
		role: z.enum(["admin", "member"]).optional().default("member"),
	})
	.strict();
const removeInputSchema = z
	.object({
		email: z.string().email("Provide the member's email address."),
	})
	.strict();
const basicResultSchema = z
	.object({
		success: z.literal(true),
		message: z.string(),
	})
	.strict();

export function registerAdminTools(
	server: McpServer,
	database: D1Database,
	tenant: TenantContext,
	baseUrl: string,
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

	server.registerTool(
		"list_my_companies",
		{
			description:
				"List the companies the signed-in user belongs to, so they can reconnect to work in a different one. A token never changes company; the user must reconnect through the OAuth flow to pick another.",
			inputSchema: z.object({}).strict(),
			outputSchema: z
				.object({
					companies: z.array(
						z
							.object({
								id: z.string(),
								name: z.string(),
								role: z.string(),
							})
							.strict(),
					),
				})
				.strict(),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			const result = await database
				.prepare(
					"SELECT organization.id, organization.name, member.role FROM member INNER JOIN organization ON organization.id = member.organizationId WHERE member.userId = ? ORDER BY organization.name LIMIT 50",
				)
				.bind(tenant.userId)
				.all<{ id: string; name: string; role: string }>();

			return {
				content: [
					{
						type: "text",
						text:
							result.results.length === 0
								? "You do not belong to any companies."
								: `You belong to ${result.results.length} compan${
										result.results.length === 1 ? "y" : "ies"
									}. To reconnect as a different company, start a new OAuth flow and select the company at connect time.`,
					},
				],
				structuredContent: { companies: result.results },
			};
		},
	);

	server.registerTool(
		"invite_member",
		{
			description:
				"Invite someone to this company by email. The invitee must sign in to the server with a verified email that matches this address and accept the invitation on the sign-in page. Company admins only; the server checks the current role on every call. The server sends no email, so the invitee must know the URL.",
			inputSchema: inviteInputSchema,
			outputSchema: z.union([basicResultSchema, forbiddenSchema]),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ email, role }) => {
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

			// Check the user hasn't already been invited or isn't already a member
			const existing = await database
				.prepare(
					"SELECT 1 FROM member WHERE organizationId = ? AND userId IN (SELECT id FROM user WHERE email = ?) LIMIT 1",
				)
				.bind(tenant.orgId, email)
				.first();

			if (existing) {
				return {
					isError: true,
					content: [{ type: "text", text: "This user is already a member of the company." }],
					structuredContent: { code: "CONFLICT", message: "Already a member." },
				};
			}

			// Check for a pending invitation from any admin
			const pending = await database
				.prepare(
					"SELECT 1 FROM invitation WHERE organizationId = ? AND email = ? AND status = 'pending' AND expiresAt > ? LIMIT 1",
				)
				.bind(tenant.orgId, email, Date.now())
				.first();

			if (pending) {
				return {
					isError: true,
					content: [{ type: "text", text: "A pending invitation already exists for this email." }],
					structuredContent: { code: "CONFLICT", message: "Already invited." },
				};
			}

			const invitationId = crypto.randomUUID();
			const now = Date.now();
			// Invitation expires in 7 days
			const expiresAt = now + 7 * 24 * 60 * 60 * 1000;

			await database
				.prepare(
					"INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
				)
				.bind(invitationId, tenant.orgId, email, role, expiresAt, now, tenant.userId)
				.run();

			const signInUrl = new URL("/sign-in", baseUrl).toString();
			const acceptanceUrl = new URL("/accept-invitation", baseUrl);
			acceptanceUrl.searchParams.set("id", invitationId);
			acceptanceUrl.searchParams.set("email", email);

			return {
				content: [
					{
						type: "text",
						text: `Invitation created for ${email} with role ${role}. The server sends no email. Ask the invitee to sign in at ${signInUrl}, then open ${acceptanceUrl.toString()}.`,
					},
				],
				structuredContent: basicResultSchema.parse({
					success: true,
					message: `Created an invitation for ${email} as ${role}.`,
				}),
			};
		},
	);

	server.registerTool(
		"remove_member",
		{
			description:
				"Remove a member from this company by their email address. Company admins only; the server checks the current role on every call. The removed member loses access on their next call.",
			inputSchema: removeInputSchema,
			outputSchema: z.union([basicResultSchema, forbiddenSchema]),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ email }) => {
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

			// Don't allow removing yourself
			const callerUser = await database
				.prepare("SELECT id FROM user WHERE email = ? LIMIT 1")
				.bind(email)
				.first<{ id: string }>();

			if (callerUser && callerUser.id === tenant.userId) {
				return {
					isError: true,
					content: [{ type: "text", text: "Admins cannot remove themselves." }],
					structuredContent: { code: "FORBIDDEN", message: "Cannot remove yourself." },
				};
			}

			// Find the member record via the user's email
			const member = await database
				.prepare(
					"SELECT member.id, member.role FROM member INNER JOIN user ON user.id = member.userId WHERE member.organizationId = ? AND user.email = ? LIMIT 1",
				)
				.bind(tenant.orgId, email)
				.first<{ id: string; role: string }>();

			if (!member) {
				return {
					isError: true,
					content: [{ type: "text", text: "No member with that email was found in this company." }],
					structuredContent: { code: "NOT_FOUND", message: "Member not found." },
				};
			}

			await database.prepare("DELETE FROM member WHERE id = ?").bind(member.id).run();

			return {
				content: [
					{
						type: "text",
						text: "Member removed from the company. They lose access on their next call.",
					},
				],
				structuredContent: basicResultSchema.parse({
					success: true,
					message: "Member removed.",
				}),
			};
		},
	);
}
